create table if not exists public.sheet_audit_log (
  id bigint generated always as identity primary key,
  actor_id uuid not null references auth.users(id) on delete restrict,
  sheet_name text not null,
  operation text not null check (operation in ('UPDATE')),
  match_header text not null,
  match_value text not null,
  before_values jsonb not null default '{}'::jsonb,
  after_values jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists sheet_audit_log_created_at_idx
  on public.sheet_audit_log (created_at desc);
create index if not exists sheet_audit_log_actor_created_idx
  on public.sheet_audit_log (actor_id, created_at desc);

alter table public.sheet_audit_log enable row level security;
revoke all on table public.sheet_audit_log from anon, authenticated;
grant select on table public.sheet_audit_log to authenticated;
grant insert on table public.sheet_audit_log to service_role;

drop policy if exists "Admins can read sheet audit log" on public.sheet_audit_log;
create policy "Admins can read sheet audit log"
on public.sheet_audit_log
for select
to authenticated
using ((select private.is_admin()));
