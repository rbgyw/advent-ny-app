-- Only auth.users and profiles are reduced to the columns used by the reviewed RPCs.
create role anon;
create role authenticated;
create role service_role bypassrls;
create schema auth;
create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz);
create function auth.uid() returns uuid stable language sql as $$
    select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
grant usage on schema auth to authenticated;
create table public.profiles (id uuid primary key references auth.users(id), role text default 'user');
alter table public.profiles enable row level security;
grant select on public.profiles to authenticated;
create policy own_profile on public.profiles for select to authenticated using (id = auth.uid());

-- The attachment policy is verbatim. Its unexported dependency is modeled for reading tests only.
create function public.can_read_task_attachment(p_user_id uuid, p_task_id bigint)
returns boolean language sql stable security definer set search_path = '' as $$
    select p_user_id = auth.uid()
$$;

CREATE OR REPLACE FUNCTION public.is_admin()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles
    WHERE id = (SELECT auth.uid())
      AND role = 'admin'
  );
$function$;

create schema release_test;
grant usage on schema release_test to authenticated;
create function release_test.user_id(n integer) returns uuid immutable language sql as $$
    select ('10000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
create function release_test.require(check_passes boolean, description text) returns void language plpgsql as $$
begin
    if check_passes is distinct from true then
        raise exception 'Test failed: %', description;
    end if;
end;
$$;

-- A session-scoped test clock in this disposable database only. Install it once,
-- so cached PL/pgSQL plans keep the same clock implementation across scenarios.
create or replace function pg_catalog.now() returns timestamptz stable parallel safe
language sql as $$
    select coalesce(nullif(current_setting('advent_test.now', true), '')::timestamptz,
                    pg_catalog.transaction_timestamp())
$$;
