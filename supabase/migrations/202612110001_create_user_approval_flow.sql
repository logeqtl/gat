-- GAT: profiles and administrator approval workflow
-- This migration has already been applied to project cbeoocbavfbkcgeseitk.

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;
grant usage on schema private to authenticated;

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  username text not null,
  email text not null unique,
  phone text not null,
  role text not null default 'user' check (role in ('admin', 'user')),
  approval_status text not null default 'pending'
    check (approval_status in ('pending', 'approved', 'rejected')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  approved_at timestamptz,
  approved_by uuid references public.profiles(id)
);

create unique index profiles_username_lower_uidx
  on public.profiles (lower(username));
create index profiles_approval_status_created_at_idx
  on public.profiles (approval_status, created_at);

alter table public.profiles enable row level security;
revoke all on table public.profiles from anon, authenticated;
grant select on table public.profiles to authenticated;

create or replace function private.is_admin()
returns boolean language sql stable security definer set search_path = ''
as $function$
  select exists (
    select 1 from public.profiles p
    where p.id = (select auth.uid())
      and p.role = 'admin'
      and p.approval_status = 'approved'
  );
$function$;
revoke all on function private.is_admin() from public, anon, authenticated;
grant execute on function private.is_admin() to authenticated;

create or replace function private.is_approved_user()
returns boolean language sql stable security definer set search_path = ''
as $function$
  select exists (
    select 1 from public.profiles p
    where p.id = (select auth.uid())
      and p.approval_status = 'approved'
  );
$function$;
revoke all on function private.is_approved_user() from public, anon, authenticated;
grant execute on function private.is_approved_user() to authenticated;

create policy "profiles_select_own_or_admin"
on public.profiles for select to authenticated
using (id = (select auth.uid()) or (select private.is_admin()));

create or replace function private.handle_new_auth_user()
returns trigger language plpgsql security definer set search_path = ''
as $function$
declare
  v_username text;
  v_phone text;
begin
  v_username := nullif(btrim(new.raw_user_meta_data ->> 'username'), '');
  v_phone := nullif(btrim(new.raw_user_meta_data ->> 'phone'), '');
  if v_username is null then
    raise exception 'O campo usuário é obrigatório.';
  end if;
  if v_phone is null or v_phone !~ '^[0-9]{2} [0-9]{9}$' then
    raise exception 'Telefone inválido. Use o formato 99 987654321.';
  end if;
  insert into public.profiles (id, username, email, phone)
  values (new.id, v_username, lower(new.email), v_phone);
  return new;
end;
$function$;
revoke all on function private.handle_new_auth_user() from public, anon, authenticated;

drop trigger if exists on_auth_user_created_profile on auth.users;
create trigger on_auth_user_created_profile
after insert on auth.users for each row
execute function private.handle_new_auth_user();

create or replace function public.admin_set_user_status(p_user_id uuid, p_status text)
returns void language plpgsql security definer set search_path = ''
as $function$
begin
  if (select auth.uid()) is null or not (select private.is_admin()) then
    raise exception 'Acesso negado: somente administradores aprovados podem alterar cadastros.'
      using errcode = '42501';
  end if;
  if p_status not in ('approved', 'rejected') then
    raise exception 'Status inválido. Use approved ou rejected.'
      using errcode = '22023';
  end if;
  update public.profiles
  set approval_status = p_status,
      approved_at = case when p_status = 'approved' then now() else null end,
      approved_by = case when p_status = 'approved' then (select auth.uid()) else null end,
      updated_at = now()
  where id = p_user_id and role <> 'admin';
  if not found then
    raise exception 'Usuário não encontrado ou não pode ser alterado.';
  end if;
end;
$function$;
revoke all on function public.admin_set_user_status(uuid, text) from public, anon;
grant execute on function public.admin_set_user_status(uuid, text) to authenticated;
