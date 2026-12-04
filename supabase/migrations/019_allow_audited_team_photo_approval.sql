begin;

-- The deployed photo guard permits manual SQL Editor review. The cabinet
-- records its authorized decision immediately before completing the same row.
do $migration$
declare
    guard_oid regprocedure := pg_catalog.to_regprocedure('public.guard_sport_submission()');
    guard_source text;
    guard_definition text;
    previous_gate constant text := $old$    if approving and not (
        tg_op = 'UPDATE' and old_pending
        and session_user = 'postgres' and current_setting('role') in ('none', 'postgres')
        and (select auth.uid()) is null
    ) then$old$;
    audited_gate constant text := $new$    if approving and not (
        tg_op = 'UPDATE' and old_pending
        and (
            (
                session_user = 'postgres' and current_setting('role') in ('none', 'postgres')
                and (select auth.uid()) is null
            ) or (
                task_slug = 'task-07' and level = 'team'
                and new.response is not distinct from old.response
                and exists (
                    select 1
                    from public.admin_action_log approval
                    join public.admin_users reviewer on reviewer.user_id = approval.actor_id
                    where approval.action = 'approve_team'
                        and approval.result = 'applied'
                        and approval.actor_id = (select auth.uid())
                        and reviewer.role in ('admin', 'manager')
                        and approval.task_id = new.task_id
                        and approval.material_id = new.id
                        and approval.happened_at = new.completed_at
                )
            )
        )
    ) then$new$;
begin
    select replace(p.prosrc, chr(13), ''), replace(pg_catalog.pg_get_functiondef(p.oid), chr(13), '')
        into guard_source, guard_definition
    from pg_catalog.pg_proc p
    where p.oid = guard_oid and p.prosecdef and p.prorettype = 'pg_catalog.trigger'::regtype;

    -- Fresh installations use the earlier guard from migration 012, where
    -- the cabinet path is already protected by migration 017 and needs no change.
    if md5(guard_source) = 'e772d55eca682ea4b514b3ff20b285b1' or strpos(guard_source, audited_gate) > 0 then
        return;
    end if;

    if guard_source is null or strpos(guard_source, previous_gate) = 0
        or length(guard_source) - length(replace(guard_source, previous_gate, '')) <> length(previous_gate) then
        raise exception 'guard_sport_submission differs from the reviewed definitions; stop and compare';
    end if;

    execute replace(guard_definition, previous_gate, audited_gate);
end;
$migration$;

commit;
