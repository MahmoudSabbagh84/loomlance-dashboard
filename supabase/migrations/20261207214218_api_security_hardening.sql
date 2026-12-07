-- supabase/migrations/20261207214218_api_security_hardening.sql
-- API + MCP hardening from the 2026-11-15 rogue-AI audit (docs/security/2026-11-15-api-mcp-security-audit.md).
-- Re-runnable: every statement is idempotent.

-- A5: the rate-limit counter is service-role bookkeeping only. Supabase's default privileges granted
-- EXECUTE to anon/authenticated, so anyone could bump (lock out) a token's window via /rest/v1/rpc.
revoke all on function public.api_rate_bump(uuid, timestamptz, integer) from public, anon, authenticated;
grant execute on function public.api_rate_bump(uuid, timestamptz, integer) to service_role;

-- Token rows are security state, so signed-in users get only what the dashboard needs: create a
-- token (created_at, revoked_at, last_used_at stay server-controlled) and revoke one. Without this,
-- the owner-wide update policy let anyone holding a session raise a token's scope, back-date
-- created_at to dodge the expiry cap below, or un-revoke a token revoked by a password change.
revoke insert, update on public.api_tokens from anon, authenticated;
grant insert (user_id, name, token_hash, token_prefix, scope, expires_at) on public.api_tokens to authenticated;
grant update (revoked_at) on public.api_tokens to authenticated;

-- Revocation is final, for everyone (service role included): a revoked token is never reinstated.
create or replace function public.api_tokens_revocation_is_final()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if old.revoked_at is not null and new.revoked_at is distinct from old.revoked_at then
    raise exception 'A revoked API token cannot be reinstated' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
drop trigger if exists api_tokens_revocation_is_final on public.api_tokens;
create trigger api_tokens_revocation_is_final
  before update of revoked_at on public.api_tokens
  for each row execute function public.api_tokens_revocation_is_final();

-- A4: every token expires, at most ~1 year after creation. A forgotten "never expires" token in an
-- AI tool's config file is the long-lived credential an attacker wants. Backfill first so legacy
-- rows (the old modal defaulted to "never") can't make the constraint fail.
update public.api_tokens
   set expires_at = created_at + interval '365 days'
 where expires_at is null or expires_at > created_at + interval '366 days';
alter table public.api_tokens drop constraint if exists api_tokens_bounded_expiry;
alter table public.api_tokens
  add constraint api_tokens_bounded_expiry
  check (expires_at is not null and expires_at <= created_at + interval '366 days');

-- A3: changing the password revokes every API token. Closes account-takeover persistence: someone
-- who briefly got in and minted a token loses it when the real owner resets their password.
-- The exception handler is deliberate: a revocation hiccup must never block a password reset
-- (itself a security action); it is surfaced as a warning in the Postgres logs instead.
-- Known edge: GoTrue may re-hash an unchanged password on sign-in if the stored hash uses
-- non-default parameters (imported argon2/scrypt hashes, unusual bcrypt cost). That would also
-- revoke tokens. Hosted projects use default bcrypt, so this is accepted rather than guessed around.
create or replace function public.revoke_api_tokens_on_password_change()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.encrypted_password is distinct from old.encrypted_password then
    begin
      update public.api_tokens set revoked_at = now()
       where user_id = new.id and revoked_at is null;
    exception when others then
      raise warning 'revoke_api_tokens_on_password_change failed for %: %', new.id, sqlerrm;
    end;
  end if;
  return new;
end;
$$;
revoke all on function public.revoke_api_tokens_on_password_change() from public, anon, authenticated;

drop trigger if exists on_auth_password_change_revoke_api_tokens on auth.users;
create trigger on_auth_password_change_revoke_api_tokens
  after update of encrypted_password on auth.users
  for each row execute function public.revoke_api_tokens_on_password_change();
