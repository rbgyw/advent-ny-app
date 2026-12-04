-- Supabase SQL Editor as the project database owner (postgres).
-- Set target_uuid to an existing Auth user's UUID. Set target_role to
-- 'manager', 'admin', or SQL NULL to revoke. Identical changes are no-ops.
do $$
declare
    target_uuid uuid := null;
    target_role text := 'manager';
begin
    if target_uuid is null then
        raise exception 'Set target_uuid to the UUID from Authentication > Users first';
    end if;
    perform public.admin_set_role(target_uuid, target_role);
end;
$$;
