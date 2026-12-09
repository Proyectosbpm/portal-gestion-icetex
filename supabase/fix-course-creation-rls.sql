begin;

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

revoke all on function public.is_content_manager() from public, anon;
grant execute on function public.is_content_manager() to authenticated;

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

drop policy if exists "portal_courses_insert" on public.courses;
create policy "portal_courses_insert" on public.courses
for insert to authenticated
with check (
  (select public.is_content_manager())
  and created_by = (select auth.uid())
);

commit;
