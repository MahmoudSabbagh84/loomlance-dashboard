-- supabase/migrations/20260715170849_api_rate_audit.sql
create table if not exists public.api_audit (
  id uuid primary key default gen_random_uuid(),
  token_id uuid references public.api_tokens (id) on delete set null,
  user_id uuid not null,
  capability text not null,
  status int not null,
  created_at timestamptz not null default now()
);
create index if not exists api_audit_user_idx on public.api_audit (user_id, created_at desc);
alter table public.api_audit enable row level security;
create policy api_audit_select_own on public.api_audit for select using (auth.uid() = user_id);

-- Fixed-window counter, one row per (token, minute). Returns TRUE if the call is under ceiling.
create table if not exists public.api_rate_windows (
  token_id uuid not null references public.api_tokens (id) on delete cascade,
  window_start timestamptz not null,
  count int not null default 0,
  primary key (token_id, window_start)
);
alter table public.api_rate_windows enable row level security; -- service-role only; no policies

create or replace function public.api_rate_bump(p_token_id uuid, p_window_start timestamptz, p_ceiling int)
returns boolean language plpgsql security definer set search_path = public as $$
declare v_count int;
begin
  insert into public.api_rate_windows (token_id, window_start, count)
  values (p_token_id, p_window_start, 1)
  on conflict (token_id, window_start) do update set count = api_rate_windows.count + 1
  returning count into v_count;
  return v_count <= p_ceiling;
end $$;
