# Portal de Gestión y Aprendizaje ICETEX

Aplicación web independiente para compartir recursos de gestión y ofrecer cursos interactivos al equipo.

## Alcance inicial

- Roles: administrador, gestor de contenidos y usuario.
- El administrador crea las cuentas con usuario y contraseña temporal de mínimo 8 caracteres; en el primer ingreso se exige cambiar la contraseña.
- Catálogo de cursos de acceso general o asignados por un administrador o gestor.
- Biblioteca de documentos, módulos, enlaces y videos cargados.
- Evaluación final por curso; el gestor puede ajustar la nota de cada intento presentado. La nota oficial cuenta para aprobar y emitir el certificado al completar los módulos y alcanzar el porcentaje mínimo del curso (90% por defecto).
- Anuncios, comentarios por curso y seguimiento de avance.
- Archivos privados en Supabase Storage. Límite por archivo: 50 MB, compatible con el plan Free de Supabase.

## Configuración

1. Crear un proyecto Supabase **separado** del sistema de logueo.
2. En SQL Editor, ejecutar `supabase/schema.sql`.
3. En `supabase-config.js`, configurar la URL del proyecto y su clave pública publishable. No colocar aquí claves `service_role` ni secret keys.
4. Instalar Supabase CLI, iniciar sesión y vincular el proyecto:

   ```powershell
   supabase login
   supabase link --project-ref TU_PROJECT_REF
   ```

5. Configurar el token de activación inicial y los orígenes permitidos, luego desplegar la función:

   ```powershell
   supabase secrets set PORTAL_BOOTSTRAP_TOKEN=UN_TOKEN_ALEATORIO_LARGO APP_ALLOWED_ORIGINS=http://localhost:5500
   supabase functions deploy portal-api
   ```

   Al publicar, agregar el origen HTTPS de GitHub Pages a `APP_ALLOWED_ORIGINS`. La función usa las claves de Supabase disponibles en su entorno; ninguna clave privilegiada debe exponerse al navegador.
6. Servir esta carpeta desde un servidor HTTP local o publicar sus archivos estáticos en un hosting HTTPS. Abrir **Crear administrador inicial** e ingresar el token configurado.

## Solución de problemas

Si al crear un curso aparece `new row violates row-level security policy for table "courses"`, ejecuta `supabase/fix-course-creation-rls.sql` en el SQL Editor del proyecto Supabase. El script sincroniza la función y la política de inserción sin desactivar Row Level Security, y asigna `created_by` desde el usuario autenticado en la base de datos. Confirma también que tu perfil tenga rol `admin` o `gestor`, esté activo y ya haya cambiado su contraseña inicial. La aplicación valida que el perfil coincida con la sesión autenticada; si informa que no coinciden, cierra sesión y vuelve a ingresar. Si el error RLS continúa, el mensaje incluye el proyecto Supabase y el resultado de validar el rol: compara ese proyecto con el del SQL Editor y confirma que el trigger `course_creator` esté habilitado allí.

## Controles de seguridad

- No hay registro público. El alta, desactivación y restablecimiento de cuentas requiere un administrador.
- Las tablas aplican Row Level Security y la biblioteca de archivos es privada.
- Las respuestas correctas de las evaluaciones solo están disponibles en servidor; el navegador recibe las preguntas y opciones, no la clave.
- Antes de cargar documentos, verificar que no contengan información reservada o datos personales que no deban compartirse con el curso.
- La aplicación no recopila IP ni ubicación.

## Límites

La interfaz estática requiere configurar un proyecto Supabase antes de permitir el inicio de sesión. El límite de 50 MB corresponde al tamaño máximo por archivo; el almacenamiento total disponible depende del plan Supabase.
