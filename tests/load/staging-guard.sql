-- Apply manually to the isolated staging database using psql and -v load_marker=32_hex_characters.
-- The production schema does not include these helpers.
\set ON_ERROR_STOP on
begin;

create function public.load_test_environment() returns text
language sql immutable set search_path = ''
return :'load_marker'::text;

revoke all on function public.load_test_environment() from public, anon, authenticated, service_role;
grant execute on function public.load_test_environment() to anon;

create function public.load_test_attachment_paths(p_user_id uuid, p_run_id text, p_email text)
returns table (storage_path text, expected_name boolean)
language sql stable security definer set search_path = ''
as $$
  select a.storage_path, a.file_name in (
    'advent-load-' || p_run_id || '.jpg', 'advent-load-' || p_run_id || '.jpeg',
    'advent-load-' || p_run_id || '.png', 'advent-load-' || p_run_id || '.webp'
  )
  from public.attachments a
  join auth.users u on u.id = a.user_id
  where u.id = p_user_id and u.email = p_email
    and p_run_id ~ '^[a-z0-9]{8,24}$'
    and u.raw_app_meta_data ->> 'advent_load_run' = p_run_id;
$$;

revoke all on function public.load_test_attachment_paths(uuid, text, text) from public, anon, authenticated, service_role;
grant execute on function public.load_test_attachment_paths(uuid, text, text) to service_role;

notify pgrst, 'reload schema';
commit;
