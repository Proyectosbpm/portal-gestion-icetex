begin;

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

alter table public.portal_theme_settings enable row level security;

insert into public.portal_theme_settings (id, theme_name, page_color, primary_color, accent_color, background_image_url)
values (1, 'Navidad', '#f4f7fa', '#123f67', '#d7a23b', 'assets/seasonal-christmas.png')
on conflict (id) do nothing;

drop policy if exists "portal_theme_settings_read" on public.portal_theme_settings;
create policy "portal_theme_settings_read" on public.portal_theme_settings
for select to anon, authenticated using (true);

drop policy if exists "portal_theme_settings_insert" on public.portal_theme_settings;
create policy "portal_theme_settings_insert" on public.portal_theme_settings
for insert to authenticated
with check ((select public.is_admin()));

drop policy if exists "portal_theme_settings_update" on public.portal_theme_settings;
create policy "portal_theme_settings_update" on public.portal_theme_settings
for update to authenticated
using ((select public.is_admin()))
with check ((select public.is_admin()));

grant select on public.portal_theme_settings to anon, authenticated;
grant insert, update on public.portal_theme_settings to authenticated;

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

drop policy if exists "portal_theme_files_insert" on storage.objects;
create policy "portal_theme_files_insert" on storage.objects
for insert to authenticated
with check (bucket_id = 'portal-themes' and (select public.is_admin()));

drop policy if exists "portal_theme_files_delete" on storage.objects;
create policy "portal_theme_files_delete" on storage.objects
for delete to authenticated
using (bucket_id = 'portal-themes' and (select public.is_admin()));

commit;
