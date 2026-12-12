alter table public.profiles
  add column if not exists is_blocked boolean not null default false,
  add column if not exists blocked_at timestamptz null,
  add column if not exists blocked_by uuid null references public.profiles(id) on delete set null;

create index if not exists profiles_is_blocked_idx
  on public.profiles (is_blocked)
  where is_blocked = true;
