import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const CONFIG = window.ICETEX_PORTAL_CONFIG || {};
const FILE_LIMIT = 50 * 1024 * 1024;
const THEME_IMAGE_LIMIT = 10 * 1024 * 1024;
const THEME_IMAGE_BUCKET = "portal-themes";
const AUTH_EMAIL_DOMAIN = "portal.invalid";
const ROLE_LABELS = { admin: "Administrador", gestor: "Gestor de contenidos", usuario: "Usuario" };
const DEFAULT_PORTAL_THEME = {
  themeName: "Navidad",
  pageColor: "#f4f7fa",
  primaryColor: "#123f67",
  accentColor: "#d7a23b",
  backgroundImageUrl: "assets/seasonal-christmas.png"
};
const VIEW_LABELS = {
  dashboard: ["Inicio", "Un espacio para compartir conocimiento y avanzar en equipo."],
  catalog: ["Cursos", "Explora rutas de aprendizaje y continúa donde te quedaste."],
  library: ["Biblioteca", "Recursos prácticos para apoyar la gestión diaria."],
  announcements: ["Novedades", "Actualizaciones y anuncios del equipo."],
  certificates: ["Certificados", "Reconocimientos de tus cursos completados."],
  manage: ["Gestionar contenidos", "Crea cursos, módulos, recursos y evaluaciones."],
  appearance: ["Apariencia mensual", "Actualiza el estilo y la imagen del portal."],
  users: ["Usuarios", "Administra las cuentas y los permisos del portal."]
};

let supabase;
let currentUser;
let currentProfile;
let activeView = "dashboard";
let currentCourseId;
let currentQuiz;
let cachedCourses = [];
let cachedModules = [];
let activePortalTheme = { ...DEFAULT_PORTAL_THEME };
let themePreviewObjectUrl;
let themePreviewFile;
const state = { certificates: [], announcements: [] };
let toastTimer;

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  })[character]);
}

function formatDate(value, options = {}) {
  return new Intl.DateTimeFormat("es-CO", {
    dateStyle: "medium",
    ...(options.time ? { timeStyle: "short" } : {}),
    timeZone: "America/Bogota"
  }).format(new Date(value));
}

function safeHttpUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : "";
  } catch {
    return "";
  }
}

function showToast(message, type = "success") {
  const toast = $("#toast");
  toast.textContent = message;
  toast.className = `toast show${type === "error" ? " error" : ""}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.className = "toast"; }, 5000);
}

function showNotice(selector, message, type = "info") {
  const notice = $(selector);
  notice.textContent = message;
  notice.className = `notice notice-${type}`;
  notice.hidden = false;
}

function hideNotice(selector) {
  const notice = $(selector);
  notice.hidden = true;
  notice.textContent = "";
}

function setBusy(button, busy, label = "Procesando…") {
  if (busy) {
    button.dataset.originalText = button.textContent;
    button.disabled = true;
    button.textContent = label;
    return;
  }
  button.disabled = false;
  button.textContent = button.dataset.originalText || button.textContent;
  delete button.dataset.originalText;
}

function errorMessage(error) {
  return error?.message || "Ocurrió un error inesperado. Intenta nuevamente.";
}

function normalizePortalTheme(row) {
  const theme = {
    themeName: String(row?.theme_name || DEFAULT_PORTAL_THEME.themeName).trim(),
    pageColor: String(row?.page_color || DEFAULT_PORTAL_THEME.pageColor),
    primaryColor: String(row?.primary_color || DEFAULT_PORTAL_THEME.primaryColor),
    accentColor: String(row?.accent_color || DEFAULT_PORTAL_THEME.accentColor),
    backgroundImageUrl: String(row?.background_image_url ?? DEFAULT_PORTAL_THEME.backgroundImageUrl).trim()
  };
  if (!theme.themeName || theme.themeName.length > 60) throw new Error("El nombre del estilo debe tener entre 1 y 60 caracteres.");
  if (![theme.pageColor, theme.primaryColor, theme.accentColor].every((color) => /^#[0-9a-f]{6}$/i.test(color))) {
    throw new Error("La configuración del estilo contiene un color inválido.");
  }
  getThemeImageUrl(theme.backgroundImageUrl);
  return theme;
}

function getThemeImageUrl(value) {
  const image = String(value || "").trim();
  if (!image) return "";
  if (image === DEFAULT_PORTAL_THEME.backgroundImageUrl) return new URL(image, document.baseURI).href;
  const url = new URL(image);
  const supabaseOrigin = new URL(CONFIG.url).origin;
  const bucketPath = `/storage/v1/object/public/${THEME_IMAGE_BUCKET}/`;
  if (url.protocol !== "https:" || url.origin !== supabaseOrigin || !url.pathname.startsWith(bucketPath)) {
    throw new Error("La imagen del estilo debe ser la imagen navideña del portal o un archivo del bucket de temas.");
  }
  return url.href;
}

function cssImageValue(imageUrl) {
  const escapedImageUrl = imageUrl.replace(/["\\\n\r]/g, "\\$&");
  return imageUrl ? `url("${escapedImageUrl}")` : "none";
}

function applyPortalTheme(theme) {
  activePortalTheme = { ...theme };
  const root = document.documentElement;
  const rgb = theme.pageColor.slice(1).match(/.{2}/g).map((value) => parseInt(value, 16)).join(", ");
  const imageUrl = getThemeImageUrl(theme.backgroundImageUrl);
  root.style.setProperty("--page", theme.pageColor);
  root.style.setProperty("--page-rgb", rgb);
  root.style.setProperty("--navy", theme.primaryColor);
  root.style.setProperty("--blue", theme.primaryColor);
  root.style.setProperty("--gold", theme.accentColor);
  root.style.setProperty("--portal-background-image", cssImageValue(imageUrl));
  const themeColor = document.querySelector('meta[name="theme-color"]');
  if (themeColor) themeColor.content = theme.primaryColor;
}

async function loadActivePortalTheme() {
  const { data, error } = await supabase
    .from("portal_theme_settings")
    .select("theme_name,page_color,primary_color,accent_color,background_image_url")
    .eq("id", 1)
    .maybeSingle();
  if (error) throw error;
  applyPortalTheme(normalizePortalTheme(data));
}

function isManager() {
  return currentProfile?.role === "admin" || currentProfile?.role === "gestor";
}

function setScreens(screen) {
  $("#login-screen").hidden = screen !== "login";
  $("#bootstrap-screen").hidden = screen !== "bootstrap";
  $("#password-screen").hidden = screen !== "password";
  $("#portal-app").hidden = screen !== "app";
  $("#account-bar").hidden = screen !== "app";
}

async function invokePortalApi(body) {
  const { data, error } = await supabase.functions.invoke("portal-api", { body });
  if (error) {
    let detail = data?.error;
    if (!detail && error.context instanceof Response) {
      try {
        const responseBody = await error.context.clone().json();
        detail = responseBody?.error;
      } catch {
        detail = "";
      }
    }
    throw new Error(detail || error.message || "No se pudo completar la operación.");
  }
  if (data?.error) throw new Error(data.error);
  return data;
}

function setCurrentIdentity() {
  $("#user-name").textContent = currentProfile.full_name;
  $("#user-role").textContent = ROLE_LABELS[currentProfile.role] || "Usuario";
  $("#user-avatar").textContent = currentProfile.full_name.trim().charAt(0).toUpperCase();
  $$(".admin-only").forEach((element) => { element.hidden = currentProfile.role !== "admin"; });
  $$(".manager-only").forEach((element) => { element.hidden = !isManager(); });
}

function resetToLogin() {
  currentUser = undefined;
  currentProfile = undefined;
  currentCourseId = undefined;
  currentQuiz = undefined;
  $("#account-bar").hidden = true;
  setScreens("login");
}

async function loadProfile(authUser) {
  const { data: profile, error } = await supabase
    .from("profiles")
    .select("id, username, full_name, role, active, must_change_password")
    .eq("id", authUser.id)
    .maybeSingle();
  if (error) throw error;
  if (!profile || !profile.active) {
    await supabase.auth.signOut();
    throw new Error("La cuenta no está activa o no tiene un perfil. Contacta al administrador.");
  }
  currentUser = authUser;
  currentProfile = profile;
  setCurrentIdentity();
  if (profile.must_change_password) {
    setScreens("password");
    return;
  }
  setScreens("app");
  await loadView("dashboard");
}

async function checkBootstrapAvailability() {
  try {
    const data = await invokePortalApi({ action: "bootstrap_status" });
    $("#show-bootstrap").hidden = !data.available;
  } catch (error) {
    $("#show-bootstrap").hidden = true;
    showNotice("#connection-notice", `No se pudo revisar la configuración inicial: ${errorMessage(error)}`, "error");
  }
}

function pageHeading(title, description, actions = "") {
  return `<div class="page-heading"><div><span class="eyebrow">PORTAL ICETEX</span><h1>${escapeHtml(title)}</h1><p>${escapeHtml(description)}</p></div>${actions}</div>`;
}

function renderCourseCard(course, progressText = "") {
  const visibility = course.visibility === "assigned" ? "Asignado" : "Catálogo general";
  return `<article class="course-card">
    <span class="card-kicker">${escapeHtml(course.category || "Aprendizaje")}</span>
    <h3>${escapeHtml(course.title)}</h3>
    <p>${escapeHtml(course.description || "Contenido práctico para fortalecer la gestión del equipo.")}</p>
    <div class="button-row"><span class="tag">${visibility}</span>${progressText ? `<span class="inline-note">${escapeHtml(progressText)}</span>` : ""}</div>
    <div class="button-row"><button class="button button-outline" type="button" data-course-open="${escapeHtml(course.id)}">Ver curso <span aria-hidden="true">→</span></button></div>
  </article>`;
}

function renderAnnouncementCard(announcement) {
  return `<article class="announcement-card">
    <span class="card-kicker">${formatDate(announcement.created_at)}</span>
    <h3>${escapeHtml(announcement.title)}</h3>
    <p>${escapeHtml(announcement.body)}</p>
  </article>`;
}

async function loadDashboard() {
  const content = $("#page-content");
  content.innerHTML = `${pageHeading(`Hola, ${currentProfile.full_name.split(" ")[0]}`, VIEW_LABELS.dashboard[1])}<div class="empty-state">Cargando tu espacio de aprendizaje…</div>`;
  const [coursesResult, announcementsResult, progressResult, certificatesResult] = await Promise.all([
    supabase.from("courses").select("id,title,description,category,visibility,status,created_at")
      .eq("status", "published").order("created_at", { ascending: false }).limit(4),
    supabase.from("announcements").select("id,title,body,created_at")
      .eq("is_published", true).order("created_at", { ascending: false }).limit(3),
    supabase.from("module_progress").select("module_id").eq("user_id", currentProfile.id),
    supabase.from("course_certificates").select("id").eq("user_id", currentProfile.id)
  ]);
  for (const result of [coursesResult, announcementsResult, progressResult, certificatesResult]) {
    if (result.error) throw result.error;
  }
  const courses = coursesResult.data || [];
  const announcements = announcementsResult.data || [];
  const progress = progressResult.data || [];
  const certificates = certificatesResult.data || [];
  content.innerHTML = `${pageHeading(`Hola, ${currentProfile.full_name.split(" ")[0]}`, VIEW_LABELS.dashboard[1])}
    <div class="stats-grid">
      <article class="stat-card"><small>Cursos disponibles</small><strong>${courses.length}</strong><small>Rutas para seguir aprendiendo</small></article>
      <article class="stat-card"><small>Módulos completados</small><strong>${progress.length}</strong><small>Tu avance en el portal</small></article>
      <article class="stat-card"><small>Certificados</small><strong>${certificates.length}</strong><small>Logros obtenidos</small></article>
      <article class="stat-card"><small>Novedades</small><strong>${announcements.length}</strong><small>Actualizaciones recientes</small></article>
    </div>
    <div class="toolbar"><h2 class="section-title">Continúa aprendiendo</h2><button class="text-button" type="button" data-go="catalog">Ver todos los cursos →</button></div>
    <div class="content-grid">${courses.length ? courses.map((course) => renderCourseCard(course)).join("") : `<div class="empty-state">Aún no hay cursos publicados. Vuelve pronto para encontrar nuevo contenido.</div>`}</div>
    <h2 class="section-title">Novedades del equipo</h2>
    <div class="content-grid">${announcements.length ? announcements.map(renderAnnouncementCard).join("") : `<div class="empty-state">No hay novedades nuevas.</div>`}</div>`;
}

async function loadCatalog() {
  const content = $("#page-content");
  content.innerHTML = `${pageHeading(...VIEW_LABELS.catalog)}<div class="empty-state">Cargando cursos…</div>`;
  const { data, error } = await supabase
    .from("courses")
    .select("id,title,description,category,visibility,status,created_at")
    .eq("status", "published")
    .order("category")
    .order("title");
  if (error) throw error;
  cachedCourses = data || [];
  renderCatalog(cachedCourses);
}

function renderCatalog(courses) {
  $("#page-content").innerHTML = `${pageHeading(...VIEW_LABELS.catalog)}
    <div class="toolbar"><input id="catalog-search" class="search-input" type="search" placeholder="Buscar cursos o categorías" aria-label="Buscar cursos"></div>
    <div id="catalog-cards" class="content-grid">${courses.length ? courses.map((course) => renderCourseCard(course)).join("") : `<div class="empty-state">Todavía no hay cursos publicados para tu perfil.</div>`}</div>`;
}

async function signedResourceUrl(resource) {
  if (resource.external_url) {
    const url = safeHttpUrl(resource.external_url);
    if (!url) throw new Error(`El enlace del recurso “${resource.title}” no es válido.`);
    return url;
  }
  if (!resource.storage_path) return "";
  const { data, error } = await supabase.storage
    .from("portal-content")
    .createSignedUrl(resource.storage_path, 600);
  if (error) throw error;
  return data.signedUrl;
}

async function renderResourceCard(resource) {
  let action = "";
  if (resource.resource_type === "text") {
    action = `<details><summary>Leer recurso</summary><p>${escapeHtml(resource.body || "")}</p></details>`;
  } else {
    const url = await signedResourceUrl(resource);
    if (url) {
      action = resource.resource_type === "video"
        ? `<video class="resource-video" controls preload="metadata" src="${escapeHtml(url)}">Tu navegador no puede reproducir este video.</video>`
        : `<a class="button button-outline" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">Abrir recurso ↗</a>`;
    } else {
      action = `<span class="inline-note">Recurso sin archivo ni enlace.</span>`;
    }
  }
  return `<article class="resource-card">
    <span class="card-kicker">${escapeHtml(resource.resource_type)}</span>
    <h3>${escapeHtml(resource.title)}</h3>
    <p>${escapeHtml(resource.description || "Recurso del equipo ICETEX.")}</p>
    ${action}
  </article>`;
}

async function loadLibrary() {
  const content = $("#page-content");
  content.innerHTML = `${pageHeading(...VIEW_LABELS.library)}<div class="empty-state">Cargando biblioteca…</div>`;
  const { data, error } = await supabase
    .from("course_resources")
    .select("id,title,description,resource_type,storage_path,external_url,body,created_at")
    .is("course_id", null)
    .eq("is_published", true)
    .order("created_at", { ascending: false });
  if (error) throw error;
  const resources = await Promise.all((data || []).map(renderResourceCard));
  content.innerHTML = `${pageHeading(...VIEW_LABELS.library)}
    <div class="content-grid">${resources.length ? resources.join("") : `<div class="empty-state">La biblioteca aún está vacía.</div>`}</div>`;
}

async function loadAnnouncements() {
  const content = $("#page-content");
  content.innerHTML = `${pageHeading(...VIEW_LABELS.announcements)}<div class="empty-state">Cargando novedades…</div>`;
  const { data, error } = await supabase
    .from("announcements")
    .select("id,title,body,created_at,is_published")
    .eq("is_published", true)
    .order("created_at", { ascending: false });
  if (error) throw error;
  const cards = (data || []).map(renderAnnouncementCard).join("");
  const composer = isManager() ? `<article class="panel form-panel">
    <h2>Publicar una novedad</h2>
    <form id="announcement-form" class="form-grid">
      <label class="field-label full">Título<input class="field-control" name="title" minlength="3" maxlength="180" required></label>
      <label class="field-label full">Mensaje<textarea class="field-control" name="body" maxlength="5000" required></textarea></label>
      <div class="form-actions full"><button class="button button-primary" type="submit">Publicar</button></div>
    </form>
  </article>` : "";
  content.innerHTML = `${pageHeading(...VIEW_LABELS.announcements)}${composer}
    <div class="content-grid">${cards || `<div class="empty-state">No hay novedades publicadas.</div>`}</div>`;
}

async function loadCertificates() {
  const content = $("#page-content");
  content.innerHTML = `${pageHeading(...VIEW_LABELS.certificates)}<div class="empty-state">Cargando certificados…</div>`;
  const { data, error } = await supabase
    .from("course_certificates")
    .select("id,course_id,course_title,issued_at")
    .eq("user_id", currentProfile.id)
    .order("issued_at", { ascending: false });
  if (error) throw error;
  const cards = (data || []).map((certificate) => `<article class="certificate-card">
    <span class="card-kicker">CERTIFICADO DE FINALIZACIÓN</span>
    <h3>${escapeHtml(certificate.course_title)}</h3>
    <p>Emitido el ${formatDate(certificate.issued_at)} · Código ${escapeHtml(certificate.id.slice(0, 8).toUpperCase())}</p>
    <button class="button button-outline" type="button" data-print-certificate="${escapeHtml(certificate.id)}">Ver e imprimir diploma</button>
  </article>`).join("");
  content.innerHTML = `${pageHeading(...VIEW_LABELS.certificates)}
    <div class="content-grid">${cards || `<div class="empty-state">Cuando completes todos los módulos y apruebes la evaluación con al menos 90%, tu certificado aparecerá aquí.</div>`}</div>`;
  state.certificates = data || [];
}

async function printCertificate(certificateId) {
  const certificate = state.certificates.find((item) => item.id === certificateId);
  if (!certificate) throw new Error("No se encontró el certificado.");
  const printWindow = window.open("", "_blank");
  if (!printWindow) throw new Error("El navegador bloqueó la ventana de impresión. Permite ventanas emergentes para este sitio.");
  printWindow.opener = null;
  const bpmLogo = escapeHtml(new URL("assets/logo-bpm.png", document.baseURI).href);
  const icetexLogo = escapeHtml(new URL("assets/logo-icetex.png", document.baseURI).href);
  printWindow.document.write(`<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Certificado ICETEX</title>
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <style>
      @page { size: A4 landscape; margin: 0; }
      * { box-sizing: border-box; }
      body { margin: 0; padding: 10mm; background: #e8eef2; color: #173b5b; font-family: Georgia, serif; }
      .diploma { position: relative; width: 277mm; min-height: 190mm; margin: auto; padding: 8mm; background: white; border: 2px solid #c5a15b; outline: 1px solid #d8c28e; outline-offset: -6px; text-align: center; }
      .diploma-inner { min-height: 172mm; padding: 6mm 14mm; border: 1px solid #d8c28e; display: flex; flex-direction: column; align-items: center; justify-content: space-between; gap: 3mm; }
      .brands { display: flex; align-items: center; justify-content: center; gap: 12mm; }
      .brands img { display: block; width: auto; max-width: 46mm; height: 15mm; object-fit: contain; }
      .eyebrow, .description, .details, .code { font-family: Arial, sans-serif; }
      .eyebrow { color: #427782; font-size: 10px; font-weight: bold; letter-spacing: 2px; text-transform: uppercase; }
      h1 { margin: 1mm 0 0; color: #123f67; font-size: 37px; font-weight: normal; }
      .ornament { color: #b89344; font-size: 18px; line-height: 1; }
      .description { margin: 0; color: #566b79; font-size: 14px; line-height: 1.4; }
      .recipient { max-width: 100%; margin: 0; color: #123f67; font-size: 30px; font-weight: normal; overflow-wrap: anywhere; }
      .course { max-width: 100%; margin: 0; color: #173b5b; font-size: 21px; overflow-wrap: anywhere; }
      .footer { width: 100%; display: flex; align-items: center; justify-content: space-between; gap: 8mm; }
      .details { flex: 1; color: #566b79; font-size: 11px; line-height: 1.5; text-align: left; }
      .seal { display: grid; width: 19mm; height: 19mm; flex: none; place-items: center; border: 3px double #b89344; border-radius: 50%; color: #b89344; font: bold 21px Georgia, serif; }
      .code { flex: 1; color: #566b79; font-size: 10px; line-height: 1.5; text-align: right; overflow-wrap: anywhere; }
      @media print { body { padding: 10mm; background: white; } }
      @media screen and (max-width: 800px) { body { overflow-x: auto; } }
    </style>
    </head><body><main class="diploma"><div class="diploma-inner">
      <header class="brands"><img src="${bpmLogo}" alt="BPM Consulting"><img src="${icetexLogo}" alt="ICETEX"></header>
      <div class="eyebrow">Portal de gestión y aprendizaje · ICETEX</div>
      <h1>Certificado de finalización</h1>
      <div class="ornament" aria-hidden="true">✦ ───── ✦</div>
      <p class="description">Se certifica que</p>
      <p class="recipient">${escapeHtml(currentProfile.full_name)}</p>
      <p class="description">completó y aprobó el curso</p>
      <p class="course">${escapeHtml(certificate.course_title)}</p>
      <footer class="footer">
        <div class="details">Fecha de emisión<br><strong>${formatDate(certificate.issued_at)}</strong></div>
        <div class="seal" aria-hidden="true">✦</div>
        <div class="code">Código de verificación<br>${escapeHtml(certificate.id)}</div>
      </footer>
    </div></main></body></html>`);
  printWindow.document.close();
  try {
    await Promise.all([...printWindow.document.images].map((image) => image.decode()));
  } catch {
    throw new Error("No se pudieron cargar los logos del certificado. Revisa tu conexión e inténtalo nuevamente.");
  }
  printWindow.focus();
  printWindow.print();
}

async function loadView(viewName) {
  if (!VIEW_LABELS[viewName]) return;
  if (viewName === "users" && currentProfile?.role !== "admin") {
    showToast("No tienes permiso para abrir esta sección.", "error");
    return;
  }
  if (viewName === "appearance" && currentProfile?.role !== "admin") {
    showToast("Solo un administrador puede cambiar la apariencia del portal.", "error");
    return;
  }
  if (viewName === "manage" && !isManager()) {
    showToast("No tienes permiso para gestionar contenidos.", "error");
    return;
  }
  activeView = viewName;
  $$(".nav-item").forEach((button) => button.classList.toggle("active", button.dataset.view === viewName));
  try {
    if (viewName === "dashboard") await loadDashboard();
    if (viewName === "catalog") await loadCatalog();
    if (viewName === "library") await loadLibrary();
    if (viewName === "announcements") await loadAnnouncements();
    if (viewName === "certificates") await loadCertificates();
    if (viewName === "manage") await loadManage();
    if (viewName === "appearance") await loadAppearance();
    if (viewName === "users") await loadUsers();
  } catch (error) {
    $("#page-content").innerHTML = `${pageHeading(...VIEW_LABELS[viewName])}<div class="empty-state">No se pudo cargar esta sección: ${escapeHtml(errorMessage(error))}</div>`;
  }
}

async function resourceMarkup(resource) {
  if (resource.resource_type === "text") {
    return `<details><summary>Leer recurso</summary><p>${escapeHtml(resource.body || "")}</p></details>`;
  }
  const url = await signedResourceUrl(resource);
  if (!url) return `<span class="inline-note">Recurso sin archivo ni enlace.</span>`;
  if (resource.resource_type === "video" && resource.storage_path) {
    return `<video class="resource-video" controls preload="metadata" src="${escapeHtml(url)}">Tu navegador no puede reproducir este video.</video>`;
  }
  if (resource.resource_type === "image" && resource.storage_path) {
    return `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer"><img class="resource-image" src="${escapeHtml(url)}" alt="${escapeHtml(resource.title)}"></a>`;
  }
  return `<a class="button button-outline" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">Abrir ${escapeHtml(resource.resource_type)} ↗</a>`;
}

async function openCourse(courseId) {
  currentCourseId = courseId;
  activeView = "catalog";
  $$(".nav-item").forEach((button) => button.classList.toggle("active", button.dataset.view === "catalog"));
  const content = $("#page-content");
  content.innerHTML = `${pageHeading(...VIEW_LABELS.catalog)}<div class="empty-state">Cargando curso…</div>`;
  const { data: course, error: courseError } = await supabase
    .from("courses")
    .select("id,title,description,category,visibility,status")
    .eq("id", courseId)
    .single();
  if (courseError) throw courseError;
  const [modulesResult, resourcesResult, progressResult, quizResult, commentsResult] = await Promise.all([
    supabase.from("course_modules").select("id,title,description,sort_order").eq("course_id", courseId).order("sort_order"),
    supabase.from("course_resources").select("id,module_id,title,description,resource_type,storage_path,external_url,body,is_published")
      .eq("course_id", courseId).eq("is_published", true).order("created_at"),
    supabase.from("module_progress").select("module_id").eq("user_id", currentProfile.id),
    supabase.from("course_quizzes").select("id,title,passing_score").eq("course_id", courseId).maybeSingle(),
    supabase.from("course_comments").select("id,author_name,body,is_hidden,created_at")
      .eq("course_id", courseId).order("created_at", { ascending: false }).limit(50)
  ]);
  for (const result of [modulesResult, resourcesResult, progressResult, quizResult, commentsResult]) {
    if (result.error) throw result.error;
  }
  const modules = modulesResult.data || [];
  const resources = resourcesResult.data || [];
  const completed = new Set((progressResult.data || []).map((item) => item.module_id));
  const quiz = quizResult.data;
  let latestAttempt;
  if (quiz) {
    const attemptResult = await supabase
      .from("quiz_attempts")
      .select("score,passed,graded_at,submitted_at")
      .eq("user_id", currentProfile.id)
      .eq("quiz_id", quiz.id)
      .order("submitted_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (attemptResult.error) throw attemptResult.error;
    latestAttempt = attemptResult.data;
  }
  const moduleCards = await Promise.all(modules.map(async (module, index) => {
    const moduleResources = resources.filter((resource) => resource.module_id === module.id);
    const resourceItems = await Promise.all(moduleResources.map(async (resource) => `<div class="resource-row">
      <div><strong>${escapeHtml(resource.title)}</strong><div class="inline-note">${escapeHtml(resource.description || resource.resource_type)}</div></div>
      <div>${await resourceMarkup(resource)}</div>
    </div>`));
    const isComplete = completed.has(module.id);
    return `<article class="module-card">
      <div class="module-head">
        <div><span class="card-kicker">MÓDULO ${index + 1}</span><h3>${escapeHtml(module.title)}</h3><p>${escapeHtml(module.description || "Contenido del curso.")}</p></div>
        <button class="button ${isComplete ? "button-outline" : "button-primary"} button-small" type="button" data-complete-module="${escapeHtml(module.id)}" ${isComplete ? "disabled" : ""}>${isComplete ? "Completado ✓" : "Marcar completo"}</button>
      </div>
      <div class="resource-list">${resourceItems.length ? resourceItems.join("") : `<span class="inline-note">Aún no hay recursos en este módulo.</span>`}</div>
    </article>`;
  }));
  const comments = commentsResult.data || [];
  const progressPercent = modules.length ? Math.round((completed.size / modules.length) * 100) : 0;
  content.innerHTML = `<button class="text-button" type="button" data-go="catalog">← Volver a cursos</button>
    <article class="course-banner"><span class="eyebrow">${escapeHtml(course.category)}</span><h1>${escapeHtml(course.title)}</h1>
      <p>${escapeHtml(course.description || "Una ruta de aprendizaje para el equipo ICETEX.")}</p></article>
    <section class="panel">
      <div class="toolbar"><div><h2 class="section-title">Tu avance</h2><p class="inline-note">${completed.size} de ${modules.length} módulos completados</p></div><span class="tag green">${progressPercent}%</span></div>
      <div class="progress-track" aria-label="Avance del curso"><span style="width:${progressPercent}%"></span></div>
    </section>
    <h2 class="section-title">Contenido del curso</h2>
    <div class="module-list">${moduleCards.length ? moduleCards.join("") : `<div class="empty-state">Este curso aún no tiene módulos.</div>`}</div>
    <section class="panel" style="margin-top:16px">
      <div class="toolbar"><div><h2 class="section-title">Evaluación final</h2><p class="inline-note">${quiz ? `Aprueba con ${quiz.passing_score}% o más.` : "La evaluación estará disponible cuando el gestor la publique."}</p></div>
        ${quiz ? `<button class="button button-primary" type="button" data-start-quiz="${escapeHtml(course.id)}">Iniciar evaluación</button>` : ""}
      </div>
      ${quiz ? `<strong>${escapeHtml(quiz.title)}</strong>` : ""}
      ${latestAttempt ? `<p class="inline-note">Tu último resultado: <strong>${latestAttempt.score}% · ${latestAttempt.passed ? "Aprobada" : "No aprobada"}</strong>${latestAttempt.graded_at ? " · Nota revisada por el gestor" : " · Calificación automática"}</p>` : ""}
    </section>
    <h2 class="section-title">Conversación del curso</h2>
    <section class="panel">
      <form id="comment-form" class="form-grid">
        <label class="field-label full">Comparte una pregunta o aporte<textarea class="field-control" name="body" maxlength="3000" required></textarea></label>
        <div class="form-actions full"><button class="button button-primary" type="submit">Publicar comentario</button></div>
      </form>
      <div class="divider"></div>
      <div class="discussion-list">${comments.length ? comments.map((comment) => `<article class="comment">
        <div class="comment-head"><strong>${escapeHtml(comment.author_name)}</strong><span>${formatDate(comment.created_at, { time: true })}</span></div>
        <p>${escapeHtml(comment.body)}</p>
        ${isManager() ? `<button class="text-button" type="button" data-hide-comment="${escapeHtml(comment.id)}" data-hidden="${comment.is_hidden}">${comment.is_hidden ? "Mostrar comentario" : "Ocultar comentario"}</button>` : ""}
      </article>`).join("") : `<div class="empty-state">Sé la primera persona en iniciar la conversación.</div>`}</div>
    </section>`;
}

async function markModuleComplete(moduleId, button) {
  setBusy(button, true, "Guardando…");
  try {
    const result = await invokePortalApi({ action: "complete_module", moduleId });
    showToast(result.certificate ? "¡Curso completado! Tu certificado ya está disponible." : "Módulo marcado como completado.");
  } catch (error) {
    showToast(`No se pudo guardar el avance: ${errorMessage(error)}`, "error");
    setBusy(button, false);
    return;
  }
  await openCourse(currentCourseId);
}

async function startQuiz(courseId) {
  const data = await invokePortalApi({ action: "get_quiz", courseId });
  if (!data.questions?.length) throw new Error("La evaluación aún no tiene preguntas.");
  currentQuiz = data;
  const content = $("#page-content");
  content.innerHTML = `<button class="text-button" type="button" data-back-course="${escapeHtml(courseId)}">← Volver al curso</button>
    ${pageHeading(data.quiz.title, `Selecciona una respuesta por pregunta. Se aprueba con ${data.quiz.passing_score}% o más.`)}
    <form id="quiz-form" class="panel">
      ${data.questions.map((question, index) => `<fieldset class="quiz-question">
        <legend>${index + 1}. ${escapeHtml(question.prompt)}</legend>
        ${question.options.map((option, optionIndex) => `<label class="quiz-option"><input type="radio" name="${escapeHtml(question.id)}" value="${optionIndex}" ${optionIndex === 0 ? "required" : ""}><span>${escapeHtml(option)}</span></label>`).join("")}
      </fieldset>`).join("")}
      <div id="quiz-result"></div>
      <div class="form-actions"><button class="button button-primary" type="submit">Enviar evaluación</button></div>
    </form>`;
}

async function submitQuiz(form) {
  if (!currentQuiz || !currentCourseId) throw new Error("No hay una evaluación activa.");
  const formData = new FormData(form);
  const answers = currentQuiz.questions.map((question) => ({
    questionId: question.id,
    selectedOption: Number(formData.get(question.id))
  }));
  const button = form.querySelector('button[type="submit"]');
  setBusy(button, true, "Calificando…");
  try {
    const result = await invokePortalApi({ action: "submit_quiz", courseId: currentCourseId, answers });
    const resultPanel = $("#quiz-result", form);
    resultPanel.className = result.passed ? "result-pass" : "result-fail";
    resultPanel.innerHTML = result.passed
      ? `<p>Resultado: <strong>${result.score}%</strong>. ¡Evaluación aprobada!</p>${result.certificate ? `<p>Completaste los módulos y ya puedes descargar tu certificado.</p><button class="button button-outline" type="button" data-go="certificates">Ver certificados</button>` : `<p>Para obtener el certificado, completa todos los módulos del curso.</p>`}`
      : `<p>Resultado: <strong>${result.score}%</strong>. Necesitas al menos ${result.passingScore}% para aprobar. Puedes intentarlo de nuevo.</p>`;
    button.textContent = "Enviar otro intento";
    button.disabled = false;
    button.dataset.originalText = "Enviar evaluación";
  } catch (error) {
    setBusy(button, false);
    showToast(`No se pudo calificar la evaluación: ${errorMessage(error)}`, "error");
  }
}

function courseOptions(courses, includeBlank = false) {
  const blank = includeBlank ? `<option value="">Biblioteca general</option>` : "";
  return blank + courses.map((course) => `<option value="${escapeHtml(course.id)}">${escapeHtml(course.title)}</option>`).join("");
}

function userOptions(users) {
  return users.map((user) => `<option value="${escapeHtml(user.id)}">${escapeHtml(user.full_name)} · ${escapeHtml(user.username)}</option>`).join("");
}

function renderManagePage(courses, users, modules, attempts, attemptsError = "") {
  const assignmentOptions = userOptions(users);
  const attemptRows = attempts.map((attempt) => `<tr>
    <td><strong>${escapeHtml(attempt.full_name)}</strong><div class="inline-note">${escapeHtml(attempt.username)}</div></td>
    <td>${escapeHtml(attempt.course_title)}<div class="inline-note">${escapeHtml(attempt.quiz_title)}</div></td>
    <td>${formatDate(attempt.submitted_at, { time: true })}</td>
    <td><strong data-grade-score>${attempt.score}%</strong><div class="inline-note" data-grade-source>${attempt.graded_at ? "Gestor" : "Automática"}</div></td>
    <td><span class="tag ${attempt.passed ? "green" : "gold"}" data-grade-status>${attempt.passed ? "Aprobada" : "No aprobada"}</span></td>
    <td><form class="grade-attempt-form" data-attempt-id="${escapeHtml(attempt.id)}">
      <input class="field-control grade-input" name="score" type="number" min="0" max="100" step="1" value="${attempt.score}" aria-label="Nota para ${escapeHtml(attempt.full_name)}" required>
      <button class="button button-outline button-small" type="submit">Guardar nota</button>
    </form></td>
  </tr>`).join("");
  const courseList = courses.length ? `<div class="table-wrap"><table><thead><tr><th>Curso</th><th>Acceso</th><th>Estado</th><th>Acción</th></tr></thead><tbody>
    ${courses.map((course) => `<tr><td>${escapeHtml(course.title)}</td><td>${course.visibility === "assigned" ? "Asignado" : "Catálogo general"}</td><td><span class="tag ${course.status === "published" ? "green" : "gold"}">${course.status === "published" ? "Publicado" : "Borrador"}</span></td>
    <td><button class="button button-outline button-small" type="button" data-course-status="${escapeHtml(course.id)}" data-status="${course.status}">${course.status === "published" ? "Pasar a borrador" : "Publicar"}</button></td></tr>`).join("")}
    </tbody></table></div>` : `<div class="empty-state">Todavía no has creado cursos.</div>`;
  const moduleChoices = modules.map((module) => `<option value="${escapeHtml(module.id)}" data-course-id="${escapeHtml(module.course_id)}">${escapeHtml(module.title)}</option>`).join("");

  $("#page-content").innerHTML = `${pageHeading(...VIEW_LABELS.manage)}
    <article class="panel form-panel">
      <h2>Crear curso</h2>
      <form id="create-course-form" class="form-grid">
        <label class="field-label">Nombre del curso<input class="field-control" name="title" minlength="3" maxlength="150" required></label>
        <label class="field-label">Categoría<input class="field-control" name="category" maxlength="80" value="General" required></label>
        <label class="field-label full">Descripción<textarea class="field-control" name="description" maxlength="3000"></textarea></label>
        <label class="field-label">Acceso<select class="field-control" name="visibility"><option value="all">Catálogo general</option><option value="assigned">Solo asignados</option></select></label>
        <label class="field-label">Estado inicial<select class="field-control" name="status"><option value="draft">Borrador</option><option value="published">Publicado</option></select></label>
        <label id="new-course-assignee-wrap" class="field-label full" hidden>Asignar a usuarios
          <select class="field-control" name="assignees" multiple size="5">${assignmentOptions}</select>
        </label>
        <p class="inline-note full">Puedes asignar un curso específico; los cursos de catálogo aparecen para todos los usuarios activos.</p>
        <div class="form-actions full"><button class="button button-primary" type="submit">Crear curso</button></div>
      </form>
    </article>
    <div class="content-grid">
      <article class="panel form-panel">
        <h2>Agregar módulo</h2>
        <form id="create-module-form" class="stack-form">
          <label>Curso<select class="field-control" name="courseId" required>${courseOptions(courses)}</select></label>
          <label>Nombre del módulo<input class="field-control" name="title" minlength="2" maxlength="150" required></label>
          <label>Descripción<textarea class="field-control" name="description" maxlength="2000"></textarea></label>
          <button class="button button-primary" type="submit">Agregar módulo</button>
        </form>
      </article>
      <article class="panel form-panel">
        <h2>Agregar recurso</h2>
        <form id="create-resource-form" class="stack-form">
          <label>Curso<select id="resource-course" class="field-control" name="courseId">${courseOptions(courses, true)}</select></label>
          <label>Módulo (opcional)<select id="resource-module" class="field-control" name="moduleId" disabled><option value="">Recurso general</option>${moduleChoices}</select></label>
          <label>Título<input class="field-control" name="title" minlength="2" maxlength="180" required></label>
          <label>Descripción<textarea class="field-control" name="description" maxlength="1500"></textarea></label>
          <label>Tipo<select class="field-control" name="resourceType"><option value="document">Documento</option><option value="video">Video</option><option value="image">Imagen</option><option value="link">Enlace</option><option value="text">Texto</option></select></label>
          <label>Archivo (máximo 50 MB)<input class="field-control" name="file" type="file" accept=".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.jpg,.jpeg,.png,.webp,.mp4,.webm"></label>
          <label>Enlace externo<input class="field-control" name="externalUrl" type="url" placeholder="https://…"></label>
          <label>Contenido de texto<textarea class="field-control" name="body" maxlength="12000"></textarea></label>
          <label class="quiz-option"><input name="isPublished" type="checkbox" checked><span>Publicar inmediatamente</span></label>
          <p class="inline-note">La biblioteca y los recursos de cursos usan un bucket privado.</p>
          <button class="button button-primary" type="submit">Guardar recurso</button>
        </form>
      </article>
      <article class="panel form-panel">
        <h2>Agregar pregunta a una evaluación</h2>
        <form id="create-question-form" class="stack-form">
          <label>Curso<select class="field-control" name="courseId" required>${courseOptions(courses)}</select></label>
          <label>Título de la evaluación<input class="field-control" name="quizTitle" minlength="3" maxlength="180" required></label>
          <label>Pregunta<textarea class="field-control" name="prompt" minlength="5" maxlength="2000" required></textarea></label>
          <label>Opción A<input class="field-control" name="optionA" maxlength="300" required></label>
          <label>Opción B<input class="field-control" name="optionB" maxlength="300" required></label>
          <label>Opción C<input class="field-control" name="optionC" maxlength="300" required></label>
          <label>Opción D<input class="field-control" name="optionD" maxlength="300" required></label>
          <label>Respuesta correcta<select class="field-control" name="correctOption"><option value="0">Opción A</option><option value="1">Opción B</option><option value="2">Opción C</option><option value="3">Opción D</option></select></label>
          <label>Explicación (opcional)<textarea class="field-control" name="explanation" maxlength="1500"></textarea></label>
          <p class="inline-note">La aprobación requiere 90%. Las respuestas correctas no se envían al navegador del usuario.</p>
          <button class="button button-primary" type="submit">Guardar pregunta</button>
        </form>
      </article>
      <article class="panel form-panel">
        <h2>Asignar curso existente</h2>
        <form id="assign-course-form" class="stack-form">
          <label>Curso<select class="field-control" name="courseId" required>${courseOptions(courses)}</select></label>
          <label>Usuarios<select class="field-control" name="assignees" multiple size="6" required>${assignmentOptions}</select></label>
          <button class="button button-primary" type="submit">Guardar asignaciones</button>
        </form>
      </article>
    </div>
    <h2 class="section-title">Notas de evaluaciones presentadas</h2>
    <p class="inline-note">El gestor puede corregir la nota de cada intento. Se aprueba con el porcentaje definido para el curso y la aprobación se considera para emitir el certificado.</p>
    ${attemptsError ? `<div class="notice notice-error" role="status">No se pudieron cargar las evaluaciones: ${escapeHtml(attemptsError)}</div>` : ""}
    ${attemptRows ? `<div class="table-wrap"><table><thead><tr><th>Usuario</th><th>Curso / evaluación</th><th>Presentada</th><th>Nota</th><th>Estado</th><th>Registrar nota (0-100)</th></tr></thead><tbody>${attemptRows}</tbody></table></div>` : `<div class="empty-state">Todavía no hay evaluaciones presentadas para calificar.</div>`}
    <h2 class="section-title">Cursos gestionados</h2>${courseList}`;
  cachedCourses = courses;
  cachedModules = modules;
}

async function loadManage() {
  const content = $("#page-content");
  content.innerHTML = `${pageHeading(...VIEW_LABELS.manage)}<div class="empty-state">Cargando herramientas de gestión…</div>`;
  const [coursesResult, usersResult, modulesResult] = await Promise.all([
    supabase.from("courses").select("id,title,description,category,visibility,status,created_at").order("created_at", { ascending: false }),
    supabase.from("profiles").select("id,username,full_name,role,active").eq("active", true).order("full_name"),
    supabase.from("course_modules").select("id,course_id,title,sort_order").order("sort_order")
  ]);
  for (const result of [coursesResult, usersResult, modulesResult]) {
    if (result.error) throw result.error;
  }
  let attempts = [];
  let attemptsError = "";
  try {
    const attemptsResult = await invokePortalApi({ action: "list_quiz_attempts" });
    attempts = attemptsResult.attempts || [];
  } catch (error) {
    attemptsError = errorMessage(error);
  }
  renderManagePage(coursesResult.data || [], usersResult.data || [], modulesResult.data || [], attempts, attemptsError);
}

function updatePortalThemePreview(form) {
  const preview = $("#portal-theme-preview");
  if (!preview) return;
  const file = form.elements.backgroundImage.files[0] || null;
  if (file !== themePreviewFile) {
    if (themePreviewObjectUrl) URL.revokeObjectURL(themePreviewObjectUrl);
    themePreviewObjectUrl = file ? URL.createObjectURL(file) : "";
    themePreviewFile = file;
  }
  const imageUrl = themePreviewObjectUrl || (form.elements.removeBackground.checked
    ? ""
    : getThemeImageUrl(activePortalTheme.backgroundImageUrl));
  preview.style.backgroundColor = form.elements.pageColor.value;
  preview.style.backgroundImage = cssImageValue(imageUrl);
  preview.style.setProperty("--theme-preview-primary", form.elements.primaryColor.value);
  preview.style.setProperty("--theme-preview-accent", form.elements.accentColor.value);
  $("#portal-theme-preview-name").textContent = form.elements.themeName.value || "Estilo del portal";
}

function renderAppearancePage(theme) {
  $("#page-content").innerHTML = `${pageHeading(...VIEW_LABELS.appearance)}
    <div class="content-grid theme-editor-grid">
      <article class="panel form-panel">
        <h2>Estilo activo</h2>
        <p class="inline-note">Al guardar, el estilo se activa aquí; las demás personas lo verán al recargar el portal.</p>
        <form id="portal-theme-form" class="stack-form">
          <label>Nombre del estilo<input class="field-control" name="themeName" maxlength="60" value="${escapeHtml(theme.themeName)}" required></label>
          <div class="theme-color-grid">
            <label>Fondo<input class="theme-color-input" name="pageColor" type="color" value="${escapeHtml(theme.pageColor)}"></label>
            <label>Color principal<input class="theme-color-input" name="primaryColor" type="color" value="${escapeHtml(theme.primaryColor)}"></label>
            <label>Color de acento<input class="theme-color-input" name="accentColor" type="color" value="${escapeHtml(theme.accentColor)}"></label>
          </div>
          <label>Imagen temática (PNG, JPG o WebP; máximo 10 MB)
            <input class="field-control" name="backgroundImage" type="file" accept="image/png,image/jpeg,image/webp">
          </label>
          <label class="quiz-option"><input name="removeBackground" type="checkbox"><span>Quitar la imagen de fondo</span></label>
          <p class="inline-note">Las imágenes cargadas se guardan en un bucket público para que puedan verse en el portal.</p>
          <button class="button button-primary" type="submit">Activar estilo en el portal</button>
        </form>
      </article>
      <article class="panel form-panel">
        <h2>Vista previa</h2>
        <div id="portal-theme-preview" class="portal-theme-preview">
          <div class="portal-theme-preview-card">
            <span>PORTAL ICETEX</span>
            <strong id="portal-theme-preview-name">${escapeHtml(theme.themeName)}</strong>
            <small>Aprender juntos. Gestionar mejor.</small>
          </div>
        </div>
        <p class="inline-note">La imagen de Navidad está configurada como estilo inicial. Puedes reemplazarla cuando cambie la temporada.</p>
      </article>
    </div>`;
  const form = $("#portal-theme-form");
  form.addEventListener("input", () => updatePortalThemePreview(form));
  form.addEventListener("change", () => updatePortalThemePreview(form));
  updatePortalThemePreview(form);
}

async function loadAppearance() {
  const { data, error } = await supabase
    .from("portal_theme_settings")
    .select("theme_name,page_color,primary_color,accent_color,background_image_url")
    .eq("id", 1)
    .maybeSingle();
  if (error) throw error;
  const theme = normalizePortalTheme(data);
  applyPortalTheme(theme);
  renderAppearancePage(theme);
}

async function savePortalTheme(form) {
  const values = new FormData(form);
  const themeName = String(values.get("themeName") || "").trim();
  const file = form.elements.backgroundImage.files[0] || null;
  if (!themeName) throw new Error("Escribe un nombre para el estilo.");
  if (file && file.size > THEME_IMAGE_LIMIT) throw new Error("La imagen del estilo supera el límite de 10 MB.");
  const fileType = file ? detectedFileType(file) : "";
  if (file && !["image/jpeg", "image/png", "image/webp"].includes(fileType)) {
    throw new Error("La imagen debe ser PNG, JPG o WebP.");
  }
  let theme = normalizePortalTheme({
    theme_name: themeName,
    page_color: values.get("pageColor"),
    primary_color: values.get("primaryColor"),
    accent_color: values.get("accentColor"),
    background_image_url: form.elements.removeBackground.checked ? "" : activePortalTheme.backgroundImageUrl
  });
  const submit = form.querySelector('button[type="submit"]');
  setBusy(submit, true, file ? "Subiendo imagen…" : "Activando estilo…");
  let uploadedPath;
  let settingsSaved = false;
  try {
    if (file) {
      const fileName = file.name.replace(/[^A-Za-z0-9._-]/g, "_").slice(-120);
      const storagePath = `themes/${crypto.randomUUID()}-${fileName}`;
      const { error: uploadError } = await supabase.storage
        .from(THEME_IMAGE_BUCKET)
        .upload(storagePath, file, { contentType: fileType, cacheControl: "3600", upsert: false });
      if (uploadError) throw uploadError;
      uploadedPath = storagePath;
      const { data: publicUrl } = supabase.storage.from(THEME_IMAGE_BUCKET).getPublicUrl(storagePath);
      if (!publicUrl?.publicUrl) throw new Error("Supabase no devolvió la URL pública de la imagen.");
      theme = normalizePortalTheme({
        theme_name: theme.themeName,
        page_color: theme.pageColor,
        primary_color: theme.primaryColor,
        accent_color: theme.accentColor,
        background_image_url: publicUrl.publicUrl
      });
    }
    const { error } = await supabase.from("portal_theme_settings").upsert({
      id: 1,
      theme_name: theme.themeName,
      page_color: theme.pageColor,
      primary_color: theme.primaryColor,
      accent_color: theme.accentColor,
      background_image_url: theme.backgroundImageUrl,
      updated_at: new Date().toISOString()
    }, { onConflict: "id" });
    if (error) throw error;
    settingsSaved = true;
    applyPortalTheme(theme);
    showToast("Estilo actualizado para todas las personas.");
    renderAppearancePage(theme);
  } catch (error) {
    if (uploadedPath && !settingsSaved) {
      const { error: cleanupError } = await supabase.storage.from(THEME_IMAGE_BUCKET).remove([uploadedPath]);
      if (cleanupError) {
        throw new Error(`${errorMessage(error)} No se pudo limpiar la imagen subida: ${errorMessage(cleanupError)}`);
      }
    }
    throw error;
  } finally {
    setBusy(submit, false);
  }
}

function renderUsersPage(users) {
  const rows = users.map((user) => `<tr>
    <td><strong>${escapeHtml(user.full_name)}</strong><div class="inline-note">${escapeHtml(user.username)}</div></td>
    <td>${escapeHtml(ROLE_LABELS[user.role] || user.role)}</td>
    <td><span class="tag ${user.active ? "green" : "gold"}">${user.active ? "Activo" : "Inactivo"}</span>${user.must_change_password ? `<div class="inline-note">Debe cambiar contraseña</div>` : ""}</td>
    <td><button class="button ${user.active ? "button-danger" : "button-outline"} button-small" type="button" data-user-active="${escapeHtml(user.username)}" data-active="${user.active}">${user.active ? "Desactivar" : "Activar"}</button></td>
  </tr>`).join("");
  $("#page-content").innerHTML = `${pageHeading(...VIEW_LABELS.users)}
    <div class="content-grid">
      <article class="panel form-panel">
        <h2>Crear usuario</h2>
        <form id="create-user-form" class="stack-form">
          <label>Nombre completo<input class="field-control" name="fullName" minlength="2" maxlength="100" required></label>
          <label>Usuario<input class="field-control" name="username" minlength="3" maxlength="30" autocomplete="off" required></label>
          <label>Rol<select class="field-control" name="role"><option value="usuario">Usuario</option><option value="gestor">Gestor de contenidos</option><option value="admin">Administrador</option></select></label>
          <label>Contraseña temporal<input class="field-control" name="password" type="password" minlength="8" maxlength="128" autocomplete="new-password" required></label>
          <button class="button button-outline button-small" id="generate-password" type="button">Generar contraseña segura</button>
          <button class="button button-primary" type="submit">Crear cuenta</button>
        </form>
      </article>
      <article class="panel form-panel">
        <h2>Restablecer contraseña</h2>
        <p class="inline-note">La persona deberá cambiar la contraseña temporal en su siguiente ingreso.</p>
        <form id="reset-password-form" class="stack-form">
          <label>Usuario<select class="field-control" name="username" required>${users.filter((user) => user.active).map((user) => `<option value="${escapeHtml(user.username)}">${escapeHtml(user.full_name)} · ${escapeHtml(user.username)}</option>`).join("")}</select></label>
          <label>Nueva contraseña temporal<input class="field-control" name="password" type="password" minlength="8" maxlength="128" autocomplete="new-password" required></label>
          <button class="button button-outline button-small" id="generate-reset-password" type="button">Generar contraseña segura</button>
          <button class="button button-primary" type="submit">Restablecer</button>
        </form>
      </article>
    </div>
    <h2 class="section-title">Cuentas del portal</h2>
    <div class="table-wrap"><table><thead><tr><th>Persona</th><th>Rol</th><th>Estado</th><th>Acciones</th></tr></thead><tbody>${rows || `<tr><td colspan="4">No hay usuarios registrados.</td></tr>`}</tbody></table></div>`;
}

async function loadUsers() {
  const content = $("#page-content");
  content.innerHTML = `${pageHeading(...VIEW_LABELS.users)}<div class="empty-state">Cargando usuarios…</div>`;
  const { data, error } = await supabase
    .from("profiles")
    .select("id,username,full_name,role,active,must_change_password,created_at")
    .order("full_name");
  if (error) throw error;
  state.users = data || [];
  renderUsersPage(state.users);
}

function generateTemporaryPassword() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%";
  const randomValues = crypto.getRandomValues(new Uint8Array(20));
  return [...randomValues].map((value) => alphabet[value % alphabet.length]).join("");
}

async function createUser(form) {
  const values = Object.fromEntries(new FormData(form));
  const submit = form.querySelector('button[type="submit"]');
  setBusy(submit, true, "Creando cuenta…");
  try {
    await invokePortalApi({
      action: "create_user",
      username: values.username,
      fullName: values.fullName,
      role: values.role,
      password: values.password
    });
    form.reset();
    showToast("La cuenta fue creada.");
  } catch (error) {
    showToast(`No se pudo crear el usuario: ${errorMessage(error)}`, "error");
  } finally {
    setBusy(submit, false);
  }
  await loadUsers();
}

async function resetUserPassword(form) {
  const values = Object.fromEntries(new FormData(form));
  const submit = form.querySelector('button[type="submit"]');
  setBusy(submit, true, "Restableciendo…");
  try {
    await invokePortalApi({ action: "reset_password", username: values.username, password: values.password });
    form.reset();
    showToast("Contraseña restablecida. La persona deberá cambiarla al ingresar.");
    await loadUsers();
  } catch (error) {
    showToast(`No se pudo restablecer la contraseña: ${errorMessage(error)}`, "error");
  } finally {
    setBusy(submit, false);
  }
  showToast("Curso creado.");
  await loadManage();
}

async function setUserActive(username, active, button) {
  setBusy(button, true, "Actualizando…");
  try {
    await invokePortalApi({ action: "set_active", username, active });
    showToast(active ? "Cuenta activada." : "Cuenta desactivada.");
    await loadUsers();
  } catch (error) {
    showToast(`No se pudo actualizar la cuenta: ${errorMessage(error)}`, "error");
    setBusy(button, false);
  }
}

async function createCourse(form) {
  const formData = new FormData(form);
  const title = String(formData.get("title") || "").trim();
  const category = String(formData.get("category") || "General").trim();
  const description = String(formData.get("description") || "").trim();
  const visibility = String(formData.get("visibility") || "all");
  const desiredStatus = String(formData.get("status") || "draft");
  const assigneeSelect = form.querySelector('[name="assignees"]');
  const assigneeIds = [...(assigneeSelect?.selectedOptions || [])].map((option) => option.value);
  if (visibility === "assigned" && !assigneeIds.length) {
    throw new Error("Selecciona al menos una persona para el curso asignado.");
  }
  const submit = form.querySelector('button[type="submit"]');
  setBusy(submit, true, "Creando curso…");
  let createdCourse;
  try {
    const creatorId = currentUser?.id;
    if (!creatorId || currentProfile?.id !== creatorId) {
      throw new Error("La sesión de usuario y el perfil no coinciden. Cierra sesión y vuelve a ingresar.");
    }
    const { data: course, error } = await supabase
      .from("courses")
      .insert({
        title,
        category,
        description,
        visibility,
        status: "draft"
      })
      .select("id")
      .single();
    if (error) {
      if (error.code === "42501" && /row-level security/i.test(error.message || "")) {
        const projectRef = new URL(CONFIG.url).hostname.split(".")[0];
        const { data: canManage, error: authorizationError } = await supabase.rpc("is_content_manager");
        if (authorizationError) {
          throw new Error(`No se pudo validar el permiso en el proyecto ${projectRef}: ${errorMessage(authorizationError)}`);
        }
        if (canManage !== true) {
          throw new Error(`La sesión no pasa la validación de administrador o gestor en el proyecto ${projectRef}. Cierra sesión y vuelve a ingresar; si persiste, revisa el rol y estado del perfil.`);
        }
        throw new Error(`El proyecto ${projectRef} reconoce tu rol, pero sigue rechazando la inserción. Confirma que el script actualizado de creación de cursos se ejecutó en ese proyecto.`);
      }
      throw error;
    }
    createdCourse = course;
    if (visibility === "assigned") {
      const { error: assignmentError } = await supabase.from("course_assignments").insert(
        assigneeIds.map((userId) => ({ course_id: course.id, user_id: userId, assigned_by: creatorId }))
      );
      if (assignmentError) throw assignmentError;
    }
    if (desiredStatus === "published") {
      const { error: publishError } = await supabase.from("courses").update({ status: "published" }).eq("id", course.id);
      if (publishError) throw publishError;
    }
  } catch (error) {
    if (createdCourse) {
      const { error: rollbackError } = await supabase.from("courses").delete().eq("id", createdCourse.id);
      if (rollbackError) {
        throw new Error(`${errorMessage(error)} Además, no se pudo revertir el borrador creado: ${errorMessage(rollbackError)}`);
      }
    }
    throw error;
  } finally {
    setBusy(submit, false);
  }
}

async function createModule(form) {
  const values = Object.fromEntries(new FormData(form));
  const submit = form.querySelector('button[type="submit"]');
  setBusy(submit, true, "Guardando módulo…");
  try {
    const { count, error: countError } = await supabase
      .from("course_modules")
      .select("id", { count: "exact", head: true })
      .eq("course_id", values.courseId);
    if (countError) throw countError;
    const { error } = await supabase.from("course_modules").insert({
      course_id: values.courseId,
      title: values.title,
      description: values.description || "",
      sort_order: count ?? 0
    });
    if (error) throw error;
    form.reset();
    showToast("Módulo agregado.");
    await loadManage();
  } finally {
    setBusy(submit, false);
  }
}

const MIME_BY_EXTENSION = {
  pdf: "application/pdf",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  mp4: "video/mp4",
  webm: "video/webm"
};
const ALLOWED_MIME_TYPES = new Set(Object.values(MIME_BY_EXTENSION));

function detectedFileType(file) {
  if (ALLOWED_MIME_TYPES.has(file.type)) return file.type;
  const extension = file.name.split(".").pop()?.toLowerCase();
  return MIME_BY_EXTENSION[extension] || "";
}

async function createResource(form) {
  const values = new FormData(form);
  const file = form.elements.file.files[0] || null;
  const externalUrl = String(values.get("externalUrl") || "").trim();
  const body = String(values.get("body") || "").trim();
  const resourceType = String(values.get("resourceType") || "");
  const courseId = String(values.get("courseId") || "") || null;
  const moduleId = String(values.get("moduleId") || "") || null;
  if (file && file.size > FILE_LIMIT) throw new Error("El archivo supera el límite de 50 MB.");
  if (file && externalUrl) throw new Error("Usa un archivo o un enlace externo, no ambos.");
  if (file && !detectedFileType(file)) throw new Error("El tipo de archivo no está permitido.");
  const fileType = file ? detectedFileType(file) : "";
  if (["document", "image"].includes(resourceType) && (!file || externalUrl)) {
    throw new Error("Selecciona un archivo para este tipo de recurso, sin agregar un enlace.");
  }
  if (resourceType === "image" && !fileType.startsWith("image/")) throw new Error("El archivo seleccionado no es una imagen.");
  if (resourceType === "document" && !fileType.startsWith("application/")) throw new Error("El archivo seleccionado no es un documento.");
  if (resourceType === "video" && !file && !externalUrl) throw new Error("Selecciona un video o agrega un enlace.");
  if (resourceType === "video" && file && !fileType.startsWith("video/")) throw new Error("El archivo seleccionado no es un video.");
  if (resourceType === "link" && (file || !safeHttpUrl(externalUrl))) throw new Error("Ingresa un enlace HTTP o HTTPS válido, sin cargar un archivo.");
  if (externalUrl && !safeHttpUrl(externalUrl)) throw new Error("Ingresa un enlace HTTP o HTTPS válido.");
  if (resourceType === "text" && (file || externalUrl || !body)) throw new Error("Escribe el texto sin adjuntar archivos ni enlaces.");
  const selectedModule = cachedModules.find((module) => module.id === moduleId);
  if (selectedModule && selectedModule.course_id !== courseId) throw new Error("El módulo no pertenece al curso seleccionado.");

  const submit = form.querySelector('button[type="submit"]');
  setBusy(submit, true, file ? "Subiendo archivo…" : "Guardando recurso…");
  let storagePath;
  try {
    if (file) {
      const contentType = detectedFileType(file);
      const fileName = file.name.replace(/[^A-Za-z0-9._-]/g, "_").slice(-120);
      storagePath = `${courseId || "biblioteca"}/${crypto.randomUUID()}-${fileName}`;
      const { error: uploadError } = await supabase.storage
        .from("portal-content")
        .upload(storagePath, file, { contentType, cacheControl: "3600", upsert: false });
      if (uploadError) throw uploadError;
    }
    const { error } = await supabase.from("course_resources").insert({
      course_id: courseId,
      module_id: moduleId,
      title: values.get("title"),
      description: values.get("description") || "",
      resource_type: resourceType,
      storage_path: storagePath || null,
      external_url: externalUrl || null,
      body: resourceType === "text" ? body : null,
      is_published: form.elements.isPublished.checked,
      created_by: currentProfile.id
    });
    if (error) {
      if (storagePath) {
        const { error: cleanupError } = await supabase.storage.from("portal-content").remove([storagePath]);
        if (cleanupError) {
          throw new Error(`${errorMessage(error)} No se pudo limpiar el archivo subido: ${errorMessage(cleanupError)}`);
        }
      }
      throw error;
    }
    form.reset();
    $("#resource-course").value = "";
    updateResourceModuleOptions("");
    showToast("Recurso guardado.");
    await loadManage();
  } finally {
    setBusy(submit, false);
  }
}

function updateResourceModuleOptions(courseId) {
  const select = $("#resource-module");
  if (!select) return;
  const matchingModules = cachedModules.filter((module) => module.course_id === courseId);
  select.innerHTML = `<option value="">${courseId ? "Sin módulo" : "Recurso general"}</option>${matchingModules.map((module) => `<option value="${escapeHtml(module.id)}">${escapeHtml(module.title)}</option>`).join("")}`;
  select.disabled = !courseId || !matchingModules.length;
}

async function addQuizQuestion(form) {
  const values = new FormData(form);
  const options = ["optionA", "optionB", "optionC", "optionD"].map((name) => String(values.get(name) || "").trim());
  const submit = form.querySelector('button[type="submit"]');
  setBusy(submit, true, "Guardando pregunta…");
  try {
    await invokePortalApi({
      action: "create_quiz_question",
      courseId: values.get("courseId"),
      title: values.get("quizTitle"),
      prompt: values.get("prompt"),
      options,
      correctOption: Number(values.get("correctOption")),
      explanation: values.get("explanation")
    });
    form.elements.prompt.value = "";
    ["optionA", "optionB", "optionC", "optionD", "explanation"].forEach((name) => { form.elements[name].value = ""; });
    showToast("Pregunta agregada a la evaluación.");
  } finally {
    setBusy(submit, false);
  }
}

async function gradeQuizAttempt(form) {
  const attemptId = form.dataset.attemptId;
  const score = Number(new FormData(form).get("score"));
  if (!Number.isInteger(score) || score < 0 || score > 100) {
    throw new Error("La nota debe ser un número entero entre 0 y 100.");
  }
  const submit = form.querySelector('button[type="submit"]');
  setBusy(submit, true, "Guardando nota…");
  try {
    const result = await invokePortalApi({ action: "grade_quiz_attempt", attemptId, score });
    const row = form.closest("tr");
    row.querySelector("[data-grade-score]").textContent = `${result.score}%`;
    row.querySelector("[data-grade-source]").textContent = "Gestor";
    const status = row.querySelector("[data-grade-status]");
    status.className = `tag ${result.passed ? "green" : "gold"}`;
    status.textContent = result.passed ? "Aprobada" : "No aprobada";
    showToast(result.certificate
      ? "Nota guardada. La evaluación está aprobada y el certificado está disponible."
      : `Nota guardada. Evaluación ${result.passed ? "aprobada" : "no aprobada"}.`);
  } finally {
    setBusy(submit, false);
  }
}

async function assignCourseUsers(form) {
  const courseId = form.elements.courseId.value;
  const userIds = [...form.elements.assignees.selectedOptions].map((option) => option.value);
  if (!userIds.length) throw new Error("Selecciona al menos un usuario.");
  const submit = form.querySelector('button[type="submit"]');
  setBusy(submit, true, "Guardando asignaciones…");
  try {
    const { data: existing, error: lookupError } = await supabase
      .from("course_assignments")
      .select("user_id")
      .eq("course_id", courseId);
    if (lookupError) throw lookupError;
    const alreadyAssigned = new Set((existing || []).map((item) => item.user_id));
    const additions = userIds
      .filter((userId) => !alreadyAssigned.has(userId))
      .map((userId) => ({ course_id: courseId, user_id: userId, assigned_by: currentProfile.id }));
    if (additions.length) {
      const { error } = await supabase.from("course_assignments").insert(additions);
      if (error) throw error;
    }
    form.reset();
    showToast(additions.length ? "Asignaciones guardadas." : "Las personas seleccionadas ya tenían el curso.");
  } finally {
    setBusy(submit, false);
  }
}

async function setCourseStatus(courseId, currentStatus, button) {
  const status = currentStatus === "published" ? "draft" : "published";
  setBusy(button, true, "Actualizando…");
  try {
    const { error } = await supabase.from("courses").update({ status }).eq("id", courseId);
    if (error) throw error;
    showToast(status === "published" ? "Curso publicado." : "Curso guardado como borrador.");
    await loadManage();
  } catch (error) {
    showToast(`No se pudo actualizar el curso: ${errorMessage(error)}`, "error");
    setBusy(button, false);
  }
}

async function createAnnouncement(form) {
  const values = Object.fromEntries(new FormData(form));
  const submit = form.querySelector('button[type="submit"]');
  setBusy(submit, true, "Publicando…");
  try {
    const { error } = await supabase.from("announcements").insert({
      title: values.title,
      body: values.body,
      is_published: true,
      created_by: currentProfile.id
    });
    if (error) throw error;
    showToast("Novedad publicada.");
    await loadAnnouncements();
  } finally {
    setBusy(submit, false);
  }
}

async function createComment(form) {
  const body = String(new FormData(form).get("body") || "").trim();
  const submit = form.querySelector('button[type="submit"]');
  setBusy(submit, true, "Publicando…");
  try {
    const { error } = await supabase.from("course_comments").insert({
      course_id: currentCourseId,
      user_id: currentProfile.id,
      body
    });
    if (error) throw error;
    showToast("Comentario publicado.");
    await openCourse(currentCourseId);
  } finally {
    setBusy(submit, false);
  }
}

async function hideComment(commentId, isHidden, button) {
  setBusy(button, true, "Guardando…");
  try {
    const { error } = await supabase.from("course_comments").update({ is_hidden: !isHidden }).eq("id", commentId);
    if (error) throw error;
    await openCourse(currentCourseId);
  } catch (error) {
    showToast(`No se pudo moderar el comentario: ${errorMessage(error)}`, "error");
    setBusy(button, false);
  }
}

async function handleSubmit(event) {
  const form = event.target;
  if (!(form instanceof HTMLFormElement)) return;
  const handlers = {
    "login-form": handleLogin,
    "bootstrap-form": handleBootstrap,
    "change-password-form": handleChangePassword,
    "quiz-form": submitQuiz,
    "comment-form": createComment,
    "announcement-form": createAnnouncement,
    "create-course-form": createCourse,
    "portal-theme-form": savePortalTheme,
    "create-module-form": createModule,
    "create-resource-form": createResource,
    "create-question-form": addQuizQuestion,
    "assign-course-form": assignCourseUsers,
    "create-user-form": createUser,
    "reset-password-form": resetUserPassword
  };
  const handler = form.matches(".grade-attempt-form") ? gradeQuizAttempt : handlers[form.id];
  if (!handler) return;
  event.preventDefault();
  try {
    await handler(form);
  } catch (error) {
    showToast(errorMessage(error), "error");
  }
}

async function handleLogin(form) {
  if (!supabase) throw new Error("Configura la conexión a Supabase antes de ingresar.");
  const values = Object.fromEntries(new FormData(form));
  const username = String(values.username || "").trim().toLowerCase();
  const submit = form.querySelector('button[type="submit"]');
  setBusy(submit, true, "Ingresando…");
  hideNotice("#connection-notice");
  try {
    const { data, error } = await supabase.auth.signInWithPassword({
      email: `${username}@${AUTH_EMAIL_DOMAIN}`,
      password: values.password
    });
    if (error) throw error;
    await loadProfile(data.user);
    form.reset();
  } catch (error) {
    showNotice("#connection-notice", `No se pudo iniciar sesión: ${errorMessage(error)}`, "error");
  } finally {
    setBusy(submit, false);
  }
}

async function handleBootstrap(form) {
  const values = Object.fromEntries(new FormData(form));
  const username = String(values.username || "").trim().toLowerCase();
  const submit = form.querySelector('button[type="submit"]');
  setBusy(submit, true, "Creando administrador…");
  try {
    await invokePortalApi({
      action: "bootstrap_admin",
      bootstrapToken: values.bootstrapToken,
      username,
      fullName: values.fullName,
      password: values.password
    });
    const { data, error } = await supabase.auth.signInWithPassword({
      email: `${username}@${AUTH_EMAIL_DOMAIN}`,
      password: values.password
    });
    if (error) throw error;
    showToast("Administrador creado. Bienvenido al portal.");
    await loadProfile(data.user);
  } finally {
    setBusy(submit, false);
  }
}

async function handleChangePassword(form) {
  const values = Object.fromEntries(new FormData(form));
  if (values.password !== values.confirmPassword) throw new Error("Las contraseñas no coinciden.");
  const submit = form.querySelector('button[type="submit"]');
  setBusy(submit, true, "Actualizando contraseña…");
  try {
    await invokePortalApi({ action: "change_own_password", password: values.password });
    currentProfile.must_change_password = false;
    form.reset();
    setScreens("app");
    await loadView("dashboard");
    showToast("Contraseña actualizada.");
  } finally {
    setBusy(submit, false);
  }
}

function attachEvents() {
  document.addEventListener("submit", handleSubmit);
  $("#show-bootstrap").addEventListener("click", () => setScreens("bootstrap"));
  $("#back-to-login").addEventListener("click", () => setScreens("login"));
  $("#logout-button").addEventListener("click", async () => {
    const { error } = await supabase.auth.signOut();
    if (error) showToast(`No se pudo cerrar sesión: ${errorMessage(error)}`, "error");
  });
  $("#main-nav").addEventListener("click", (event) => {
    const button = event.target.closest("[data-view]");
    if (button) loadView(button.dataset.view);
  });
  $("#page-content").addEventListener("click", async (event) => {
    const target = event.target.closest("button");
    if (!target) return;
    try {
      if (target.dataset.go) await loadView(target.dataset.go);
      if (target.dataset.courseOpen) await openCourse(target.dataset.courseOpen);
      if (target.dataset.startQuiz) {
        currentCourseId = target.dataset.startQuiz;
        await startQuiz(currentCourseId);
      }
      if (target.dataset.backCourse) await openCourse(target.dataset.backCourse);
      if (target.dataset.completeModule) await markModuleComplete(target.dataset.completeModule, target);
      if (target.dataset.userActive) await setUserActive(target.dataset.userActive, target.dataset.active !== "true", target);
      if (target.dataset.courseStatus) await setCourseStatus(target.dataset.courseStatus, target.dataset.status, target);
      if (target.dataset.hideComment) await hideComment(target.dataset.hideComment, target.dataset.hidden === "true", target);
      if (target.dataset.printCertificate) await printCertificate(target.dataset.printCertificate);
      if (target.id === "generate-password") $("#create-user-form").elements.password.value = generateTemporaryPassword();
      if (target.id === "generate-reset-password") $("#reset-password-form").elements.password.value = generateTemporaryPassword();
    } catch (error) {
      showToast(errorMessage(error), "error");
    }
  });
  $("#page-content").addEventListener("input", (event) => {
    if (event.target.id !== "catalog-search") return;
    const search = event.target.value.trim().toLocaleLowerCase("es-CO");
    const filtered = cachedCourses.filter((course) =>
      `${course.title} ${course.category} ${course.description}`.toLocaleLowerCase("es-CO").includes(search)
    );
    $("#catalog-cards").innerHTML = filtered.length
      ? filtered.map((course) => renderCourseCard(course)).join("")
      : `<div class="empty-state">No encontramos cursos con ese nombre.</div>`;
  });
  $("#page-content").addEventListener("change", (event) => {
    if (event.target.name === "visibility") {
      $("#new-course-assignee-wrap").hidden = event.target.value !== "assigned";
    }
    if (event.target.id === "resource-course") updateResourceModuleOptions(event.target.value);
  });
}

async function initialize() {
  attachEvents();
  if (!CONFIG.url || !CONFIG.publishableKey) {
    showNotice("#connection-notice", "El portal aún no está conectado a Supabase. Configura la URL y la clave pública en supabase-config.js.", "error");
    $("#login-submit").disabled = true;
    return;
  }
  try {
    supabase = createClient(CONFIG.url, CONFIG.publishableKey);
    applyPortalTheme(DEFAULT_PORTAL_THEME);
    try {
      await loadActivePortalTheme();
    } catch (error) {
      showNotice("#connection-notice", `No se pudo cargar el estilo del portal: ${errorMessage(error)}`, "error");
    }
    supabase.auth.onAuthStateChange((event) => {
      if (event === "SIGNED_OUT") resetToLogin();
    });
    await checkBootstrapAvailability();
    const { data, error } = await supabase.auth.getSession();
    if (error) throw error;
    if (data.session?.user) await loadProfile(data.session.user);
  } catch (error) {
    showNotice("#connection-notice", `No se pudo conectar con Supabase: ${errorMessage(error)}`, "error");
  }
}

initialize();
