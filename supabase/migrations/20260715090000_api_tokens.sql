-- supabase/migrations/20260715090000_api_tokens.sql
-- Personal access tokens for the API + MCP surface. The raw secret is NEVER stored:
-- only its SHA-256 hash (for lookup) and a short prefix (for display/identification).
create table if not exists public.api_tokens (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references auth.users (id) on delete cascade,
  name         text not null check (char_length(name) between 1 and 80),
  token_hash   text not null unique,
  token_prefix text not null,
  scope        text not null check (scope in ('read', 'read_write')),
  last_used_at timestamptz,
  expires_at   timestamptz,
  revoked_at   timestamptz,
  created_at   timestamptz not null default now()
);

create index if not exists api_tokens_user_id_idx on public.api_tokens (user_id);
-- token_hash already has a unique index (used by the verify lookup on every call).

alter table public.api_tokens enable row level security;

-- Owner-only. Note: token_hash is selectable by the owner but is a one-way hash, so the
-- raw secret is never recoverable. The UI selects only prefix/metadata columns.
create policy api_tokens_select_own on public.api_tokens
  for select using (auth.uid() = user_id);
create policy api_tokens_insert_own on public.api_tokens
  for insert with check (auth.uid() = user_id);
create policy api_tokens_update_own on public.api_tokens
  for update using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy api_tokens_delete_own on public.api_tokens
  for delete using (auth.uid() = user_id);
