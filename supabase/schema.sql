create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  username text not null unique check (username = lower(username) and username ~ '^[a-z0-9._-]{3,30}$'),
  full_name text not null check (char_length(full_name) between 2 and 100),
  role text not null check (role in ('admin', 'gestor', 'usuario')),
  active boolean not null default true,
  must_change_password boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.courses (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(title) between 3 and 150),
  description text not null default '' check (char_length(description) <= 3000),
  category text not null default 'General' check (char_length(category) between 1 and 80),
  visibility text not null default 'all' check (visibility in ('all', 'assigned')),
  status text not null default 'draft' check (status in ('draft', 'published')),
  created_by uuid not null references public.profiles (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.course_assignments (
  course_id uuid not null references public.courses (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  assigned_by uuid not null references public.profiles (id),
  assigned_at timestamptz not null default now(),
  primary key (course_id, user_id)
);

create table if not exists public.course_modules (
  id uuid primary key default gen_random_uuid(),
  course_id uuid not null references public.courses (id) on delete cascade,
  title text not null check (char_length(title) between 2 and 150),
  description text not null default '' check (char_length(description) <= 2000),
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  unique (course_id, id)
);

create table if not exists public.course_resources (
  id uuid primary key default gen_random_uuid(),
  course_id uuid references public.courses (id) on delete cascade,
  module_id uuid,
  title text not null check (char_length(title) between 2 and 180),
  description text not null default '' check (char_length(description) <= 1500),
  resource_type text not null check (resource_type in ('document', 'image', 'video', 'link', 'text')),
  storage_path text unique,
  external_url text,
  body text,
  is_published boolean not null default true,
  created_by uuid not null references public.profiles (id),
  created_at timestamptz not null default now(),
  constraint course_resource_module_matches
    foreign key (course_id, module_id)
    references public.course_modules (course_id, id) on delete cascade,
  constraint course_resource_module_needs_course check (module_id is null or course_id is not null),
  constraint course_resource_single_source check (storage_path is null or external_url is null)
);

create table if not exists public.course_quizzes (
  id uuid primary key default gen_random_uuid(),
  course_id uuid not null unique references public.courses (id) on delete cascade,
  title text not null check (char_length(title) between 3 and 180),
  passing_score smallint not null default 90 check (passing_score between 1 and 100),
  created_by uuid not null references public.profiles (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.quiz_questions (
  id uuid primary key default gen_random_uuid(),
  quiz_id uuid not null references public.course_quizzes (id) on delete cascade,
  prompt text not null check (char_length(prompt) between 5 and 2000),
  options jsonb not null check (
    case
      when jsonb_typeof(options) = 'array'
        then jsonb_array_length(options) between 2 and 6
      else false
    end
  ),
  sort_order integer not null default 0,
  created_at timestamptz not null default now()
);

create table if not exists public.quiz_answer_keys (
  question_id uuid primary key references public.quiz_questions (id) on delete cascade,
  correct_option smallint not null check (correct_option between 0 and 5),
  explanation text not null default '' check (char_length(explanation) <= 1500)
);

create table if not exists public.quiz_attempts (
  id uuid primary key default gen_random_uuid(),
  quiz_id uuid not null references public.course_quizzes (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  score smallint not null check (score between 0 and 100),
  passed boolean not null,
  submitted_at timestamptz not null default now(),
  graded_by uuid references public.profiles (id) on delete set null,
  graded_at timestamptz
);

alter table public.quiz_attempts
  add column if not exists graded_by uuid references public.profiles (id) on delete set null,
  add column if not exists graded_at timestamptz;

create table if not exists public.module_progress (
  user_id uuid not null references public.profiles (id) on delete cascade,
  module_id uuid not null references public.course_modules (id) on delete cascade,
  completed_at timestamptz not null default now(),
  primary key (user_id, module_id)
);

create table if not exists public.course_comments (
  id uuid primary key default gen_random_uuid(),
  course_id uuid not null references public.courses (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  author_name text not null default '',
  body text not null check (char_length(body) between 1 and 3000),
  is_hidden boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists public.announcements (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(title) between 3 and 180),
  body text not null check (char_length(body) between 1 and 5000),
  is_published boolean not null default true,
  created_by uuid not null references public.profiles (id),
  created_at timestamptz not null default now()
);

create table if not exists public.course_certificates (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  course_id uuid not null references public.courses (id) on delete cascade,
  course_title text not null,
  issued_at timestamptz not null default now(),
  unique (user_id, course_id)
);

create table if not exists public.portal_theme_settings (
  id smallint primary key default 1 check (id = 1),
  theme_name text not null default 'Navidad' check (char_length(theme_name) between 1 and 60),
  page_color text not null default '#f4f7fa' check (page_color ~ '^#[0-9A-Fa-f]{6}$'),
  primary_color text not null default '#123f67' check (primary_color ~ '^#[0-9A-Fa-f]{6}$'),
  accent_color text not null default '#d7a23b' check (accent_color ~ '^#[0-9A-Fa-f]{6}$'),
  background_image_url text not null default 'assets/seasonal-christmas.png'
    check (char_length(background_image_url) <= 2048),
  updated_at timestamptz not null default now()
);

insert into public.portal_theme_settings (id, theme_name, page_color, primary_color, accent_color, background_image_url)
values (1, 'Navidad', '#f4f7fa', '#123f67', '#d7a23b', 'assets/seasonal-christmas.png')
on conflict (id) do nothing;

create index if not exists courses_status_created_idx
  on public.courses (status, created_at desc);
create index if not exists course_modules_course_order_idx
  on public.course_modules (course_id, sort_order);
create index if not exists course_resources_course_module_idx
  on public.course_resources (course_id, module_id, created_at desc);
create index if not exists quiz_questions_quiz_order_idx
  on public.quiz_questions (quiz_id, sort_order);
create index if not exists quiz_attempts_user_quiz_idx
  on public.quiz_attempts (user_id, quiz_id, submitted_at desc);
create index if not exists course_comments_course_created_idx
  on public.course_comments (course_id, created_at desc);
create index if not exists announcements_created_idx
  on public.announcements (created_at desc);

create or replace function public.is_active_user()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.profiles
    where id = (select auth.uid())
      and active = true
      and must_change_password = false
  )
$$;

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.profiles
    where id = (select auth.uid())
      and role = 'admin'
      and active = true
      and must_change_password = false
  )
$$;

create or replace function public.is_content_manager()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.profiles
    where id = (select auth.uid())
      and role in ('admin', 'gestor')
      and active = true
      and must_change_password = false
  )
$$;

create or replace function public.can_access_course(target_course_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.is_active_user() and exists (
    select 1
    from public.courses c
    where c.id = target_course_id
      and (
        public.is_content_manager()
        or (
          c.status = 'published'
          and (
            c.visibility = 'all'
            or exists (
              select 1
              from public.course_assignments a
              where a.course_id = c.id
                and a.user_id = (select auth.uid())
            )
          )
        )
      )
  )
$$;

create or replace function public.set_course_comment_author()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  new.user_id = auth.uid();
  select full_name into new.author_name
  from public.profiles
  where id = new.user_id and active = true;
  if new.author_name is null then
    raise exception 'La cuenta no está activa.';
  end if;
  new.created_at = now();
  return new;
end
$$;

create or replace function public.set_course_creator()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.created_by := coalesce((select auth.uid()), new.created_by);
  return new;
end;
$$;

drop trigger if exists course_creator on public.courses;
create trigger course_creator
before insert on public.courses
for each row execute function public.set_course_creator();

drop trigger if exists course_comment_author on public.course_comments;
create trigger course_comment_author
before insert on public.course_comments
for each row execute function public.set_course_comment_author();

alter table public.profiles enable row level security;
alter table public.courses enable row level security;
alter table public.course_assignments enable row level security;
alter table public.course_modules enable row level security;
alter table public.course_resources enable row level security;
alter table public.course_quizzes enable row level security;
alter table public.quiz_questions enable row level security;
alter table public.quiz_answer_keys enable row level security;
alter table public.quiz_attempts enable row level security;
alter table public.module_progress enable row level security;
alter table public.course_comments enable row level security;
alter table public.announcements enable row level security;
alter table public.course_certificates enable row level security;
alter table public.portal_theme_settings enable row level security;

drop policy if exists "portal_profiles_read" on public.profiles;
create policy "portal_profiles_read" on public.profiles
for select to authenticated
using (id = (select auth.uid()) or (select public.is_content_manager()));

drop policy if exists "portal_theme_settings_read" on public.portal_theme_settings;
create policy "portal_theme_settings_read" on public.portal_theme_settings
for select to anon, authenticated using (true);
drop policy if exists "portal_theme_settings_insert" on public.portal_theme_settings;
create policy "portal_theme_settings_insert" on public.portal_theme_settings
for insert to authenticated with check ((select public.is_admin()));
drop policy if exists "portal_theme_settings_update" on public.portal_theme_settings;
create policy "portal_theme_settings_update" on public.portal_theme_settings
for update to authenticated
using ((select public.is_admin()))
with check ((select public.is_admin()));

drop policy if exists "portal_courses_read" on public.courses;
create policy "portal_courses_read" on public.courses
for select to authenticated using ((select public.is_content_manager()) or (select public.can_access_course(id)));
drop policy if exists "portal_courses_insert" on public.courses;
-- The BEFORE INSERT trigger sets created_by; this policy keeps creation manager-only.
create policy "portal_courses_insert" on public.courses
for insert to authenticated
with check ((select public.is_content_manager()));
drop policy if exists "portal_courses_update" on public.courses;
create policy "portal_courses_update" on public.courses
for update to authenticated
using ((select public.is_content_manager()))
with check ((select public.is_content_manager()));
drop policy if exists "portal_courses_delete" on public.courses;
create policy "portal_courses_delete" on public.courses
for delete to authenticated using ((select public.is_content_manager()));

drop policy if exists "portal_assignments_read" on public.course_assignments;
create policy "portal_assignments_read" on public.course_assignments
for select to authenticated
using ((select public.is_content_manager()) or (user_id = (select auth.uid()) and (select public.can_access_course(course_id))));
drop policy if exists "portal_assignments_insert" on public.course_assignments;
create policy "portal_assignments_insert" on public.course_assignments
for insert to authenticated
with check ((select public.is_content_manager()) and assigned_by = (select auth.uid()));
drop policy if exists "portal_assignments_delete" on public.course_assignments;
create policy "portal_assignments_delete" on public.course_assignments
for delete to authenticated using ((select public.is_content_manager()));

drop policy if exists "portal_modules_read" on public.course_modules;
create policy "portal_modules_read" on public.course_modules
for select to authenticated using ((select public.can_access_course(course_id)));
drop policy if exists "portal_modules_insert" on public.course_modules;
create policy "portal_modules_insert" on public.course_modules
for insert to authenticated
with check ((select public.is_content_manager()));
drop policy if exists "portal_modules_update" on public.course_modules;
create policy "portal_modules_update" on public.course_modules
for update to authenticated
using ((select public.is_content_manager()))
with check ((select public.is_content_manager()));
drop policy if exists "portal_modules_delete" on public.course_modules;
create policy "portal_modules_delete" on public.course_modules
for delete to authenticated using ((select public.is_content_manager()));

drop policy if exists "portal_resources_read" on public.course_resources;
create policy "portal_resources_read" on public.course_resources
for select to authenticated
using (
  (select public.is_content_manager())
  or (
    (select public.is_active_user())
    and is_published
    and (course_id is null or (select public.can_access_course(course_id)))
  )
);
drop policy if exists "portal_resources_insert" on public.course_resources;
create policy "portal_resources_insert" on public.course_resources
for insert to authenticated
with check ((select public.is_content_manager()) and created_by = (select auth.uid()));
drop policy if exists "portal_resources_update" on public.course_resources;
create policy "portal_resources_update" on public.course_resources
for update to authenticated
using ((select public.is_content_manager()))
with check ((select public.is_content_manager()));
drop policy if exists "portal_resources_delete" on public.course_resources;
create policy "portal_resources_delete" on public.course_resources
for delete to authenticated using ((select public.is_content_manager()));

drop policy if exists "portal_quizzes_read" on public.course_quizzes;
create policy "portal_quizzes_read" on public.course_quizzes
for select to authenticated using ((select public.can_access_course(course_id)));
drop policy if exists "portal_questions_read" on public.quiz_questions;
create policy "portal_questions_read" on public.quiz_questions
for select to authenticated
using (
  exists (
    select 1 from public.course_quizzes q
    where q.id = quiz_id and (select public.can_access_course(q.course_id))
  )
);

drop policy if exists "portal_attempts_read" on public.quiz_attempts;
create policy "portal_attempts_read" on public.quiz_attempts
for select to authenticated
using (
  (user_id = (select auth.uid()) and (select public.is_active_user()))
  or (select public.is_content_manager())
);

drop policy if exists "portal_progress_read" on public.module_progress;
create policy "portal_progress_read" on public.module_progress
for select to authenticated
using (
  (user_id = (select auth.uid()) and (select public.is_active_user()))
  or exists (
    select 1 from public.course_modules m
    where m.id = module_id and (select public.is_content_manager())
  )
);

drop policy if exists "portal_comments_read" on public.course_comments;
create policy "portal_comments_read" on public.course_comments
for select to authenticated
using (
  (not is_hidden and (select public.can_access_course(course_id)))
  or (select public.is_content_manager())
);
drop policy if exists "portal_comments_insert" on public.course_comments;
create policy "portal_comments_insert" on public.course_comments
for insert to authenticated
with check (
  user_id = (select auth.uid())
  and (select public.can_access_course(course_id))
);
drop policy if exists "portal_comments_update" on public.course_comments;
create policy "portal_comments_update" on public.course_comments
for update to authenticated
using ((select public.is_content_manager()))
with check ((select public.is_content_manager()));
drop policy if exists "portal_comments_delete" on public.course_comments;
create policy "portal_comments_delete" on public.course_comments
for delete to authenticated using ((select public.is_content_manager()));

drop policy if exists "portal_announcements_read" on public.announcements;
create policy "portal_announcements_read" on public.announcements
for select to authenticated
using (((select public.is_active_user()) and is_published) or (select public.is_content_manager()));
drop policy if exists "portal_announcements_insert" on public.announcements;
create policy "portal_announcements_insert" on public.announcements
for insert to authenticated
with check ((select public.is_content_manager()) and created_by = (select auth.uid()));
drop policy if exists "portal_announcements_update" on public.announcements;
create policy "portal_announcements_update" on public.announcements
for update to authenticated
using ((select public.is_content_manager()))
with check ((select public.is_content_manager()));
drop policy if exists "portal_announcements_delete" on public.announcements;
create policy "portal_announcements_delete" on public.announcements
for delete to authenticated using ((select public.is_content_manager()));

drop policy if exists "portal_certificates_read" on public.course_certificates;
create policy "portal_certificates_read" on public.course_certificates
for select to authenticated
using (
  (user_id = (select auth.uid()) and (select public.is_active_user()))
  or (select public.is_content_manager())
);

revoke all on public.profiles, public.courses, public.course_assignments, public.course_modules,
  public.course_resources, public.course_quizzes, public.quiz_questions, public.quiz_answer_keys,
  public.quiz_attempts, public.module_progress, public.course_comments, public.announcements,
  public.course_certificates from anon, authenticated;

grant select on public.profiles to authenticated;
grant select, insert, update, delete on public.courses, public.course_assignments,
  public.course_modules, public.course_resources, public.course_comments, public.announcements to authenticated;
grant select on public.course_quizzes, public.quiz_questions, public.quiz_attempts,
  public.module_progress, public.course_certificates to authenticated;
grant select on public.portal_theme_settings to anon, authenticated;
grant insert, update on public.portal_theme_settings to authenticated;
grant all on public.profiles, public.courses, public.course_assignments, public.course_modules,
  public.course_resources, public.course_quizzes, public.quiz_questions, public.quiz_answer_keys,
  public.quiz_attempts, public.module_progress, public.course_comments, public.announcements,
  public.course_certificates to service_role;

revoke all on function public.is_active_user() from public, anon;
revoke all on function public.is_admin() from public, anon;
revoke all on function public.is_content_manager() from public, anon;
revoke all on function public.can_access_course(uuid) from public, anon;
revoke all on function public.set_course_comment_author() from public, anon, authenticated;
grant execute on function public.is_active_user() to authenticated;
grant execute on function public.is_admin() to authenticated;
grant execute on function public.is_content_manager() to authenticated;
grant execute on function public.can_access_course(uuid) to authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'portal-content',
  'portal-content',
  false,
  52428800,
  array[
    'application/pdf',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.ms-powerpoint',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'image/jpeg',
    'image/png',
    'image/webp',
    'video/mp4',
    'video/webm'
  ]
)
on conflict (id) do update
set public = false,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'portal-themes',
  'portal-themes',
  true,
  10485760,
  array['image/jpeg', 'image/png', 'image/webp']
)
on conflict (id) do update
set public = true,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "portal_files_read" on storage.objects;
create policy "portal_files_read" on storage.objects
for select to authenticated
using (
  bucket_id = 'portal-content'
  and (
    (select public.is_content_manager())
    or exists (
      select 1
      from public.course_resources r
      where r.storage_path = name
        and r.is_published
        and (
          (r.course_id is null and (select public.is_active_user()))
          or (r.course_id is not null and (select public.can_access_course(r.course_id)))
        )
    )
  )
);
drop policy if exists "portal_files_insert" on storage.objects;
create policy "portal_files_insert" on storage.objects
for insert to authenticated
with check (bucket_id = 'portal-content' and (select public.is_content_manager()));
drop policy if exists "portal_files_update" on storage.objects;
create policy "portal_files_update" on storage.objects
for update to authenticated
using (bucket_id = 'portal-content' and (select public.is_content_manager()))
with check (bucket_id = 'portal-content' and (select public.is_content_manager()));
drop policy if exists "portal_files_delete" on storage.objects;
create policy "portal_files_delete" on storage.objects
for delete to authenticated
using (bucket_id = 'portal-content' and (select public.is_content_manager()));

drop policy if exists "portal_theme_files_insert" on storage.objects;
create policy "portal_theme_files_insert" on storage.objects
for insert to authenticated
with check (bucket_id = 'portal-themes' and (select public.is_admin()));
drop policy if exists "portal_theme_files_delete" on storage.objects;
create policy "portal_theme_files_delete" on storage.objects
for delete to authenticated
using (bucket_id = 'portal-themes' and (select public.is_admin()));
