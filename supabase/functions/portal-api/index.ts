import { createClient } from "npm:@supabase/supabase-js@2";

class PortalError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
const bootstrapToken = Deno.env.get("PORTAL_BOOTSTRAP_TOKEN") ?? "";
const usernamePattern = /^[a-z0-9._-]{3,30}$/;
const authEmailDomain = "portal.invalid";

function readKey(names: string[]): string {
  for (const name of names) {
    const raw = Deno.env.get(name);
    if (!raw) continue;
    try {
      const value: unknown = JSON.parse(raw);
      if (typeof value === "object" && value !== null && !Array.isArray(value)) {
        const key = Reflect.get(value, "default");
        if (typeof key === "string" && key) return key;
      }
    } catch {
      return raw;
    }
    if (!raw.startsWith("{")) return raw;
  }
  return "";
}

const publishableKey = readKey(["SUPABASE_PUBLISHABLE_KEY", "SUPABASE_ANON_KEY", "SUPABASE_PUBLISHABLE_KEYS"]);
const secretKey = readKey(["SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_SECRET_KEY", "SUPABASE_SECRET_KEYS"]);
const adminClient = createClient(supabaseUrl, secretKey, {
  auth: { autoRefreshToken: false, persistSession: false },
});

function allowedOrigins(): string[] {
  return (Deno.env.get("APP_ALLOWED_ORIGINS") ?? "http://localhost:5500,http://127.0.0.1:5500")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);
}

function responseHeaders(request: Request): Headers {
  const headers = new Headers({
    "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Content-Type": "application/json",
    "Vary": "Origin",
  });
  const origin = request.headers.get("Origin");
  if (origin && allowedOrigins().includes(origin)) headers.set("Access-Control-Allow-Origin", origin);
  return headers;
}

function reply(request: Request, status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), { status, headers: responseHeaders(request) });
}

function requireText(value: unknown, label: string, min: number, max: number): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (text.length < min || text.length > max) {
    throw new PortalError(`${label} debe tener entre ${min} y ${max} caracteres.`);
  }
  return text;
}

function cleanUser(body: Record<string, unknown>, forceAdmin = false) {
  const username = requireText(body.username, "El usuario", 3, 30).toLowerCase();
  const fullName = requireText(body.fullName, "El nombre", 2, 100);
  const password = typeof body.password === "string" ? body.password : "";
  const role = forceAdmin ? "admin" : String(body.role ?? "");

  if (!usernamePattern.test(username)) {
    throw new PortalError("El usuario solo admite letras minúsculas, números, punto, guion o guion bajo.");
  }
  if (password.length < 8 || password.length > 128) {
    throw new PortalError("La contraseña temporal debe tener entre 8 y 128 caracteres.");
  }
  if (!["admin", "gestor", "usuario"].includes(role)) {
    throw new PortalError("Selecciona un rol válido.");
  }
  return { username, fullName, password, role };
}

async function createAuthProfile(
  username: string,
  fullName: string,
  role: string,
  password: string,
  mustChangePassword: boolean,
) {
  const { data: created, error: createError } = await adminClient.auth.admin.createUser({
    email: `${username}@${authEmailDomain}`,
    password,
    email_confirm: true,
    user_metadata: { username },
  });
  if (createError) throw createError;
  if (!created.user) throw new PortalError("Supabase no devolvió la cuenta creada.", 500);

  const { error: profileError } = await adminClient.from("profiles").insert({
    id: created.user.id,
    username,
    full_name: fullName,
    role,
    active: true,
    must_change_password: mustChangePassword,
  });
  if (profileError) {
    const { error: rollbackError } = await adminClient.auth.admin.deleteUser(created.user.id);
    if (rollbackError) console.error("Could not roll back orphaned auth user", rollbackError.message);
    throw profileError;
  }
  return { id: created.user.id, username, full_name: fullName, role, active: true };
}

async function getActor(request: Request) {
  const authorization = request.headers.get("Authorization") ?? "";
  const accessToken = authorization.replace(/^Bearer\s+/i, "");
  if (!accessToken) throw new PortalError("Inicia sesión para continuar.", 401);

  const authClient = createClient(supabaseUrl, publishableKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { data: authData, error: authError } = await authClient.auth.getUser(accessToken);
  if (authError || !authData.user) throw new PortalError("La sesión venció. Inicia sesión nuevamente.", 401);

  const { data: profile, error } = await adminClient
    .from("profiles")
    .select("id, username, full_name, role, active, must_change_password")
    .eq("id", authData.user.id)
    .maybeSingle();
  if (error) throw error;
  if (!profile?.active) throw new PortalError("La cuenta está inactiva.", 403);
  return profile;
}

function requireRole(actor: { role: string; must_change_password: boolean }, roles: string[]) {
  if (actor.must_change_password) {
    throw new PortalError("Debes cambiar tu contraseña antes de continuar.", 403);
  }
  if (!roles.includes(actor.role)) throw new PortalError("No tienes permiso para esta acción.", 403);
}

function equalSecret(actual: string, expected: string): boolean {
  if (!actual || actual.length !== expected.length) return false;
  let difference = 0;
  for (let index = 0; index < actual.length; index++) {
    difference |= actual.charCodeAt(index) ^ expected.charCodeAt(index);
  }
  return difference === 0;
}

async function userCanAccessCourse(userId: string, role: string, courseId: string): Promise<boolean> {
  const { data: course, error } = await adminClient
    .from("courses")
    .select("id, status, visibility")
    .eq("id", courseId)
    .maybeSingle();
  if (error) throw error;
  if (!course) return false;
  if (role === "admin" || role === "gestor") return true;
  if (course.status !== "published") return false;
  if (course.visibility === "all") return true;
  const { data: assignment, error: assignmentError } = await adminClient
    .from("course_assignments")
    .select("course_id")
    .eq("course_id", courseId)
    .eq("user_id", userId)
    .maybeSingle();
  if (assignmentError) throw assignmentError;
  return Boolean(assignment);
}

async function issueCertificateIfReady(userId: string, courseId: string) {
  const { data: modules, error: moduleError } = await adminClient
    .from("course_modules")
    .select("id")
    .eq("course_id", courseId);
  if (moduleError) throw moduleError;
  if (!modules?.length) return null;

  const moduleIds = modules.map((module) => module.id);
  const { data: progress, error: progressError } = await adminClient
    .from("module_progress")
    .select("module_id")
    .eq("user_id", userId)
    .in("module_id", moduleIds);
  if (progressError) throw progressError;
  if (new Set((progress ?? []).map((item) => item.module_id)).size !== moduleIds.length) return null;

  const { data: quiz, error: quizError } = await adminClient
    .from("course_quizzes")
    .select("id")
    .eq("course_id", courseId)
    .maybeSingle();
  if (quizError) throw quizError;
  if (!quiz) return null;
  const { data: course, error: courseError } = await adminClient
    .from("courses")
    .select("title")
    .eq("id", courseId)
    .single();
  if (courseError) throw courseError;

  const { data: passingAttempt, error: attemptError } = await adminClient
    .from("quiz_attempts")
    .select("id")
    .eq("quiz_id", quiz.id)
    .eq("user_id", userId)
    .eq("passed", true)
    .limit(1)
    .maybeSingle();
  if (attemptError) throw attemptError;
  if (!passingAttempt) return null;

  const { error: insertError } = await adminClient
    .from("course_certificates")
    .upsert(
      { user_id: userId, course_id: courseId, course_title: course.title },
      { onConflict: "user_id,course_id", ignoreDuplicates: true },
    );
  if (insertError) throw insertError;

  const { data: certificate, error: certificateError } = await adminClient
    .from("course_certificates")
    .select("id, issued_at, course_id, course_title")
    .eq("user_id", userId)
    .eq("course_id", courseId)
    .single();
  if (certificateError) throw certificateError;
  return certificate;
}

async function createQuizQuestion(actorId: string, body: Record<string, unknown>) {
  const courseId = requireText(body.courseId, "El curso", 36, 36);
  const title = requireText(body.title, "El título de la evaluación", 3, 180);
  const prompt = requireText(body.prompt, "La pregunta", 5, 2000);
  if (!Array.isArray(body.options)) throw new PortalError("Agrega entre 2 y 6 opciones.");
  const options = body.options.map((option) => requireText(option, "Cada opción", 1, 300));
  if (options.length < 2 || options.length > 6) throw new PortalError("Agrega entre 2 y 6 opciones.");
  const correctOption = Number(body.correctOption);
  if (!Number.isInteger(correctOption) || correctOption < 0 || correctOption >= options.length) {
    throw new PortalError("Selecciona cuál opción es la correcta.");
  }
  const explanation = typeof body.explanation === "string"
    ? body.explanation.trim().slice(0, 1500)
    : "";
  const { data: course, error: courseError } = await adminClient
    .from("courses")
    .select("id")
    .eq("id", courseId)
    .maybeSingle();
  if (courseError) throw courseError;
  if (!course) throw new PortalError("No se encontró el curso.", 404);

  const { data: existingQuiz, error: quizLookupError } = await adminClient
    .from("course_quizzes")
    .select("id")
    .eq("course_id", courseId)
    .maybeSingle();
  if (quizLookupError) throw quizLookupError;

  let quizId = existingQuiz?.id;
  if (quizId) {
    const { error } = await adminClient
      .from("course_quizzes")
      .update({ title, updated_at: new Date().toISOString() })
      .eq("id", quizId);
    if (error) throw error;
  } else {
    const { data: createdQuiz, error } = await adminClient
      .from("course_quizzes")
      .insert({ course_id: courseId, title, passing_score: 90, created_by: actorId })
      .select("id")
      .single();
    if (error) throw error;
    quizId = createdQuiz.id;
  }

  const { count, error: countError } = await adminClient
    .from("quiz_questions")
    .select("id", { count: "exact", head: true })
    .eq("quiz_id", quizId);
  if (countError) throw countError;
  const { data: question, error: questionError } = await adminClient
    .from("quiz_questions")
    .insert({ quiz_id: quizId, prompt, options, sort_order: count ?? 0 })
    .select("id")
    .single();
  if (questionError) throw questionError;
  const { error: keyError } = await adminClient.from("quiz_answer_keys").insert({
    question_id: question.id,
    correct_option: correctOption,
    explanation,
  });
  if (keyError) {
    const { error: rollbackError } = await adminClient.from("quiz_questions").delete().eq("id", question.id);
    if (rollbackError) console.error("Could not roll back quiz question", rollbackError.message);
    throw keyError;
  }
  return { quizId, questionId: question.id };
}

async function listQuizAttempts() {
  const attempts = [];
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await adminClient
      .from("quiz_attempts")
      .select("id,quiz_id,user_id,score,passed,submitted_at,graded_at")
      .order("submitted_at", { ascending: false })
      .range(offset, offset + 999);
    if (error) throw error;
    attempts.push(...(data ?? []));
    if (!data || data.length < 1000) break;
  }
  if (!attempts.length) return [];

  const quizIds = [...new Set(attempts.map((attempt) => attempt.quiz_id))];
  const userIds = [...new Set(attempts.map((attempt) => attempt.user_id))];
  const [quizzesResult, profilesResult] = await Promise.all([
    adminClient.from("course_quizzes").select("id,title,course_id,passing_score").in("id", quizIds),
    adminClient.from("profiles").select("id,username,full_name").in("id", userIds),
  ]);
  if (quizzesResult.error) throw quizzesResult.error;
  if (profilesResult.error) throw profilesResult.error;

  const quizzes = quizzesResult.data ?? [];
  const courseIds = [...new Set(quizzes.map((quiz) => quiz.course_id))];
  const { data: courses, error: coursesError } = await adminClient
    .from("courses")
    .select("id,title")
    .in("id", courseIds);
  if (coursesError) throw coursesError;

  const quizById = new Map(quizzes.map((quiz) => [quiz.id, quiz]));
  const profileById = new Map((profilesResult.data ?? []).map((profile) => [profile.id, profile]));
  const courseById = new Map((courses ?? []).map((course) => [course.id, course]));
  return attempts.map((attempt) => {
    const quiz = quizById.get(attempt.quiz_id);
    const profile = profileById.get(attempt.user_id);
    const course = quiz ? courseById.get(quiz.course_id) : null;
    return {
      ...attempt,
      full_name: profile?.full_name ?? "Usuario",
      username: profile?.username ?? "",
      quiz_title: quiz?.title ?? "Evaluación",
      course_title: course?.title ?? "Curso",
      passing_score: quiz?.passing_score ?? 90,
    };
  });
}

async function handleAction(request: Request, body: Record<string, unknown>) {
  const action = String(body.action ?? "");
  if (action === "bootstrap_status") {
    const { count, error } = await adminClient
      .from("profiles")
      .select("id", { count: "exact", head: true })
      .eq("role", "admin");
    if (error) throw error;
    return { status: 200, body: { available: (count ?? 0) === 0 && Boolean(bootstrapToken) } };
  }

  if (action === "bootstrap_admin") {
    const suppliedToken = typeof body.bootstrapToken === "string" ? body.bootstrapToken : "";
    if (!bootstrapToken || !equalSecret(suppliedToken, bootstrapToken)) {
      throw new PortalError("El token de activación no es válido.", 401);
    }
    const { count, error } = await adminClient
      .from("profiles")
      .select("id", { count: "exact", head: true })
      .eq("role", "admin");
    if (error) throw error;
    if ((count ?? 0) > 0) throw new PortalError("El administrador inicial ya fue creado.", 409);
    const user = cleanUser(body, true);
    const created = await createAuthProfile(user.username, user.fullName, "admin", user.password, false);
    return { status: 201, body: { user: created } };
  }

  const actor = await getActor(request);
  if (action === "change_own_password") {
    const password = typeof body.password === "string" ? body.password : "";
    if (password.length < 8 || password.length > 128) {
      throw new PortalError("La contraseña debe tener entre 8 y 128 caracteres.");
    }
    const { error: passwordError } = await adminClient.auth.admin.updateUserById(actor.id, { password });
    if (passwordError) throw passwordError;
    const { error: profileError } = await adminClient
      .from("profiles")
      .update({ must_change_password: false })
      .eq("id", actor.id);
    if (profileError) throw profileError;
    return { status: 200, body: { updated: true } };
  }

  requireRole(actor, ["admin", "gestor", "usuario"]);

  if (action === "create_user") {
    requireRole(actor, ["admin"]);
    const user = cleanUser(body);
    const created = await createAuthProfile(user.username, user.fullName, user.role, user.password, true);
    return { status: 201, body: { user: created } };
  }

  if (action === "set_active") {
    requireRole(actor, ["admin"]);
    const username = requireText(body.username, "El usuario", 3, 30).toLowerCase();
    if (!usernamePattern.test(username) || typeof body.active !== "boolean") {
      throw new PortalError("El usuario o el estado no son válidos.");
    }
    const { data: target, error: targetError } = await adminClient
      .from("profiles")
      .select("id, role")
      .eq("username", username)
      .maybeSingle();
    if (targetError) throw targetError;
    if (!target) throw new PortalError("No se encontró el usuario.", 404);
    if (!body.active && target.id === actor.id) throw new PortalError("No puedes desactivar tu propia cuenta.");
    if (!body.active && target.role === "admin") {
      const { count, error } = await adminClient
        .from("profiles")
        .select("id", { count: "exact", head: true })
        .eq("role", "admin")
        .eq("active", true);
      if (error) throw error;
      if ((count ?? 0) <= 1) throw new PortalError("No puedes desactivar el último administrador activo.");
    }
    const { error } = await adminClient.from("profiles").update({ active: body.active }).eq("id", target.id);
    if (error) throw error;
    return { status: 200, body: { username, active: body.active } };
  }

  if (action === "reset_password") {
    requireRole(actor, ["admin"]);
    const username = requireText(body.username, "El usuario", 3, 30).toLowerCase();
    const password = typeof body.password === "string" ? body.password : "";
    if (!usernamePattern.test(username) || password.length < 8 || password.length > 128) {
      throw new PortalError("El usuario no es válido o la contraseña no cumple el mínimo de 8 caracteres.");
    }
    const { data: target, error: targetError } = await adminClient
      .from("profiles")
      .select("id")
      .eq("username", username)
      .maybeSingle();
    if (targetError) throw targetError;
    if (!target) throw new PortalError("No se encontró el usuario.", 404);
    const { error: passwordError } = await adminClient.auth.admin.updateUserById(target.id, { password });
    if (passwordError) throw passwordError;
    const { error: profileError } = await adminClient
      .from("profiles")
      .update({ must_change_password: true })
      .eq("id", target.id);
    if (profileError) throw profileError;
    return { status: 200, body: { username, reset: true } };
  }

  if (action === "create_quiz_question") {
    requireRole(actor, ["admin", "gestor"]);
    const result = await createQuizQuestion(actor.id, body);
    return { status: 201, body: result };
  }

  if (action === "list_quiz_attempts") {
    requireRole(actor, ["admin", "gestor"]);
    return { status: 200, body: { attempts: await listQuizAttempts() } };
  }

  if (action === "grade_quiz_attempt") {
    requireRole(actor, ["admin", "gestor"]);
    const attemptId = requireText(body.attemptId, "El intento", 36, 36);
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(attemptId)) {
      throw new PortalError("El intento no es válido.");
    }
    if (typeof body.score !== "number" || !Number.isInteger(body.score) || body.score < 0 || body.score > 100) {
      throw new PortalError("La nota debe ser un número entero entre 0 y 100.");
    }

    const { data: attempt, error: attemptError } = await adminClient
      .from("quiz_attempts")
      .select("quiz_id,user_id")
      .eq("id", attemptId)
      .maybeSingle();
    if (attemptError) throw attemptError;
    if (!attempt) throw new PortalError("No se encontró el intento de evaluación.", 404);

    const { data: quiz, error: quizError } = await adminClient
      .from("course_quizzes")
      .select("course_id,passing_score")
      .eq("id", attempt.quiz_id)
      .single();
    if (quizError) throw quizError;

    const passed = body.score >= quiz.passing_score;
    const gradedAt = new Date().toISOString();
    const { error: updateError } = await adminClient
      .from("quiz_attempts")
      .update({ score: body.score, passed, graded_by: actor.id, graded_at: gradedAt })
      .eq("id", attemptId);
    if (updateError) throw updateError;

    const { data: passingAttempt, error: passingAttemptError } = await adminClient
      .from("quiz_attempts")
      .select("id")
      .eq("quiz_id", attempt.quiz_id)
      .eq("user_id", attempt.user_id)
      .eq("passed", true)
      .limit(1)
      .maybeSingle();
    if (passingAttemptError) throw passingAttemptError;

    let certificate = null;
    if (passingAttempt) {
      certificate = await issueCertificateIfReady(attempt.user_id, quiz.course_id);
    } else {
      const { error: deleteCertificateError } = await adminClient
        .from("course_certificates")
        .delete()
        .eq("user_id", attempt.user_id)
        .eq("course_id", quiz.course_id);
      if (deleteCertificateError) throw deleteCertificateError;
    }

    return {
      status: 200,
      body: { attemptId, score: body.score, passed, passingScore: quiz.passing_score, gradedAt, certificate },
    };
  }

  if (action === "get_quiz") {
    const courseId = requireText(body.courseId, "El curso", 36, 36);
    if (!await userCanAccessCourse(actor.id, actor.role, courseId)) {
      throw new PortalError("No tienes acceso a esta evaluación.", 403);
    }
    const { data: quiz, error: quizError } = await adminClient
      .from("course_quizzes")
      .select("id, course_id, title, passing_score")
      .eq("course_id", courseId)
      .maybeSingle();
    if (quizError) throw quizError;
    if (!quiz) throw new PortalError("Este curso aún no tiene evaluación.", 404);
    const { data: questions, error: questionsError } = await adminClient
      .from("quiz_questions")
      .select("id, prompt, options, sort_order")
      .eq("quiz_id", quiz.id)
      .order("sort_order");
    if (questionsError) throw questionsError;
    return { status: 200, body: { quiz, questions: questions ?? [] } };
  }

  if (action === "submit_quiz") {
    const courseId = requireText(body.courseId, "El curso", 36, 36);
    if (!await userCanAccessCourse(actor.id, actor.role, courseId)) {
      throw new PortalError("No tienes acceso a esta evaluación.", 403);
    }
    const { data: quiz, error: quizError } = await adminClient
      .from("course_quizzes")
      .select("id, course_id, passing_score")
      .eq("course_id", courseId)
      .maybeSingle();
    if (quizError) throw quizError;
    if (!quiz) throw new PortalError("Este curso aún no tiene evaluación.", 404);
    if (!Array.isArray(body.answers) || body.answers.length > 100) {
      throw new PortalError("Las respuestas no tienen un formato válido.");
    }
    const { data: questions, error: questionsError } = await adminClient
      .from("quiz_questions")
      .select("id")
      .eq("quiz_id", quiz.id);
    if (questionsError) throw questionsError;
    if (!questions?.length) throw new PortalError("La evaluación aún no tiene preguntas.", 409);
    const submitted = new Map<string, number>();
    for (const item of body.answers) {
      if (typeof item !== "object" || item === null) throw new PortalError("Una respuesta no es válida.");
      const questionId = Reflect.get(item, "questionId");
      const selectedOption = Reflect.get(item, "selectedOption");
      if (
        typeof questionId !== "string" ||
        !Number.isInteger(selectedOption) ||
        submitted.has(questionId)
      ) {
        throw new PortalError("Las respuestas no tienen un formato válido.");
      }
      submitted.set(questionId, selectedOption);
    }
    if (submitted.size !== questions.length || questions.some((question) => !submitted.has(question.id))) {
      throw new PortalError("Responde todas las preguntas antes de enviar la evaluación.");
    }
    const { data: keys, error: keysError } = await adminClient
      .from("quiz_answer_keys")
      .select("question_id, correct_option")
      .in("question_id", questions.map((question) => question.id));
    if (keysError) throw keysError;
    if (!keys || keys.length !== questions.length) throw new PortalError("La evaluación está incompleta.", 409);
    const correctByQuestion = new Map(keys.map((key) => [key.question_id, key.correct_option]));
    const correctCount = questions.filter((question) => submitted.get(question.id) === correctByQuestion.get(question.id)).length;
    const score = Math.round((correctCount / questions.length) * 100);
    const passed = score >= quiz.passing_score;
    const { error: attemptError } = await adminClient.from("quiz_attempts").insert({
      quiz_id: quiz.id,
      user_id: actor.id,
      score,
      passed,
    });
    if (attemptError) throw attemptError;
    const certificate = passed ? await issueCertificateIfReady(actor.id, courseId) : null;
    return { status: 200, body: { score, passed, passingScore: quiz.passing_score, certificate } };
  }

  if (action === "complete_module") {
    const moduleId = requireText(body.moduleId, "El módulo", 36, 36);
    const { data: courseModule, error: moduleError } = await adminClient
      .from("course_modules")
      .select("id, course_id")
      .eq("id", moduleId)
      .maybeSingle();
    if (moduleError) throw moduleError;
    if (!courseModule) throw new PortalError("No se encontró el módulo.", 404);
    if (!await userCanAccessCourse(actor.id, actor.role, courseModule.course_id)) {
      throw new PortalError("No tienes acceso a este módulo.", 403);
    }
    const { error: progressError } = await adminClient.from("module_progress").upsert(
      { user_id: actor.id, module_id: moduleId, completed_at: new Date().toISOString() },
      { onConflict: "user_id,module_id" },
    );
    if (progressError) throw progressError;
    const certificate = await issueCertificateIfReady(actor.id, courseModule.course_id);
    return { status: 200, body: { completed: true, certificate } };
  }

  throw new PortalError("La acción solicitada no existe.", 400);
}

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: responseHeaders(request) });
  if (request.method !== "POST") return reply(request, 405, { error: "Método no permitido." });
  if (!supabaseUrl || !publishableKey || !secretKey) {
    return reply(request, 500, { error: "La función no está configurada." });
  }

  let body: Record<string, unknown>;
  try {
    const parsed: unknown = await request.json();
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new PortalError("La solicitud no tiene un formato válido.", 400);
    }
    body = parsed as Record<string, unknown>;
  } catch (error) {
    if (error instanceof PortalError) return reply(request, error.status, { error: error.message });
    return reply(request, 400, { error: "La solicitud no tiene un formato válido." });
  }

  try {
    const result = await handleAction(request, body);
    return reply(request, result.status, result.body);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Ocurrió un error inesperado.";
    const status = error instanceof PortalError ? error.status : 500;
    console.error("portal-api error", message);
    return reply(request, status, { error: message });
  }
});
