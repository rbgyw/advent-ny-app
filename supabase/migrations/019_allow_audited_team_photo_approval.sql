begin;

-- The deployed photo guard permits manual SQL Editor review. The cabinet
-- records its authorized decision immediately before completing the same row.
do $migration$
declare
    guard_oid regprocedure := pg_catalog.to_regprocedure('public.guard_sport_submission()');
    guard_source text;
    guard_definition text;
    matched_gates text[];
    -- SQL Editor can reindent the same rule. Match its complete condition and
    -- exception, allowing whitespace between tokens.
    previous_gate_pattern constant text := $old$
        (
            \mif\s+approving\s+and\s+not\s*\(
                \s*tg_op\s*=\s*'UPDATE'\s*and\s+old_pending
                \s+and\s+session_user\s*=\s*'postgres'
                \s+and\s+current_setting\s*\(\s*'role'\s*\)
                    \s*in\s*\(\s*'none'\s*,\s*'postgres'\s*\)
                \s+and\s+\(\s*select\s+auth\s*\.\s*uid\s*\(\s*\)\s*\)
                    \s*is\s+null
            \s*\)\s*then
        )
        \s+raise\s+exception\s+'Задание[ ]с[ ]фотографией[ ]ожидает[ ]проверки\.'
            \s+using\s+errcode\s*=\s*'42501'\s*;
        \s*end\s+if\s*;
    $old$;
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
    if md5(guard_source) = 'e772d55eca682ea4b514b3ff20b285b1' or strpos(guard_source, ltrim(audited_gate)) > 0 then
        return;
    end if;

    select array_agg(m[1]) into matched_gates
    from pg_catalog.regexp_matches(guard_source, previous_gate_pattern, 'gx') as m;

    if cardinality(matched_gates) is distinct from 1
        or length(guard_definition) - length(replace(guard_definition, matched_gates[1], ''))
            is distinct from length(matched_gates[1]) then
        raise exception 'guard_sport_submission differs from the reviewed definitions; stop and compare';
    end if;

    execute replace(guard_definition, matched_gates[1], ltrim(audited_gate));
end;
$migration$;

commit;
