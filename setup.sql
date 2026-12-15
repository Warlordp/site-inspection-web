-- Site Inspection: shared database setup.
-- Paste all of this into Supabase > SQL Editor > New query, then tap Run. Safe to run again.

create table if not exists public.allowed_emails (
  email text primary key,
  is_admin boolean not null default false,
  added_at timestamptz not null default now()
);
create table if not exists public.allowed_domains (
  domain text primary key,
  added_at timestamptz not null default now()
);
create table if not exists public.app_settings (
  key text primary key,
  value text
);
create table if not exists public.inspections (
  id text primary key,
  data jsonb not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid default auth.uid(),
  created_by_email text default lower(auth.jwt() ->> 'email')
);

create or replace function public.my_email() returns text
language sql stable as $$ select lower(coalesce(auth.jwt() ->> 'email', '')) $$;

create or replace function public.is_member() returns boolean
language sql stable security definer set search_path = public as $$
  select public.my_email() <> '' and (
    exists (select 1 from public.allowed_emails where lower(email) = public.my_email())
    or exists (select 1 from public.allowed_domains where lower(domain) = split_part(public.my_email(), '@', 2))
  )
$$;

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.allowed_emails where lower(email) = public.my_email() and is_admin)
$$;

create or replace function public.admin_exists() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.allowed_emails where is_admin)
$$;

-- The first signed-in person to call this becomes the admin. It does nothing once an admin exists.
create or replace function public.claim_admin() returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if public.my_email() = '' or exists (select 1 from public.allowed_emails where is_admin) then
    return false;
  end if;
  insert into public.allowed_emails (email, is_admin) values (public.my_email(), true)
    on conflict (email) do update set is_admin = true;
  return true;
end $$;

revoke execute on function public.claim_admin() from anon;

-- Newer Supabase projects don't expose new tables automatically, so grant access explicitly.
-- Row-level security below still decides which rows each person can see.
grant usage on schema public to authenticated;
grant select, insert, update, delete on public.inspections, public.allowed_emails, public.allowed_domains, public.app_settings to authenticated;
grant execute on function public.my_email(), public.is_member(), public.is_admin(), public.admin_exists(), public.claim_admin() to authenticated;
-- The send-report email function reads these with the service role.
grant usage on schema public to service_role;
grant select on public.inspections, public.allowed_emails, public.allowed_domains, public.app_settings to service_role;

alter table public.allowed_emails enable row level security;
alter table public.allowed_domains enable row level security;
alter table public.app_settings enable row level security;
alter table public.inspections enable row level security;

drop policy if exists "members read" on public.allowed_emails;
drop policy if exists "admins write" on public.allowed_emails;
create policy "members read" on public.allowed_emails for select to authenticated using (public.is_member());
create policy "admins write" on public.allowed_emails for all to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists "members read" on public.allowed_domains;
drop policy if exists "admins write" on public.allowed_domains;
create policy "members read" on public.allowed_domains for select to authenticated using (public.is_member());
create policy "admins write" on public.allowed_domains for all to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists "members read" on public.app_settings;
drop policy if exists "admins write" on public.app_settings;
create policy "members read" on public.app_settings for select to authenticated using (public.is_member());
create policy "admins write" on public.app_settings for all to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists "members read" on public.inspections;
drop policy if exists "members add" on public.inspections;
drop policy if exists "members edit" on public.inspections;
drop policy if exists "owner or admin delete" on public.inspections;
drop policy if exists "admin delete" on public.inspections;
create policy "members read" on public.inspections for select to authenticated using (public.is_member());
create policy "members add" on public.inspections for insert to authenticated with check (public.is_member());
create policy "members edit" on public.inspections for update to authenticated using (public.is_member()) with check (public.is_member());
create policy "admin delete" on public.inspections for delete to authenticated using (public.is_admin());

-- Private bucket for site photos.
insert into storage.buckets (id, name, public) values ('photos', 'photos', false)
  on conflict (id) do nothing;

drop policy if exists "members read photos" on storage.objects;
drop policy if exists "members add photos" on storage.objects;
drop policy if exists "members delete photos" on storage.objects;
drop policy if exists "admins delete photos" on storage.objects;
create policy "members read photos" on storage.objects for select to authenticated
  using (bucket_id = 'photos' and public.is_member());
create policy "members add photos" on storage.objects for insert to authenticated
  with check (bucket_id = 'photos' and public.is_member());
create policy "admins delete photos" on storage.objects for delete to authenticated
  using (bucket_id = 'photos' and public.is_admin());

-- Live updates of the inspection list.
do $$ begin
  alter publication supabase_realtime add table public.inspections;
exception when duplicate_object then null; end $$;

-- Company domain: anyone with an @designwerkz.in email can sign up and see all inspections.
insert into public.allowed_domains (domain) values ('designwerkz.in') on conflict do nothing;
