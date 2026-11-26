-- One current dataset: an atomic upsert replaces the previous parsed schedule.
create table public.sa_shared_schedule (
  id smallint primary key check (id = 1),
  file_name text not null,
  entries jsonb not null,
  updated_at timestamptz not null default now()
);
alter table public.sa_shared_schedule enable row level security;
revoke all on public.sa_shared_schedule from anon, authenticated;
grant select, insert, update on public.sa_shared_schedule to service_role;

