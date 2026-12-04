begin;

-- Keep the existing review gate for sport. The deployed combined photo
-- trigger still validates the ready attachment and reference for task-17.
do $migration$
declare
    guard_oid regprocedure := pg_catalog.to_regprocedure('public.guard_sport_submission()');
    guard_source text;
    guard_definition text;
    matched_gates text[];
    review_gate_pattern constant text := $gate$
        (\mif\s+(?:task_slug\s*=\s*'task-07'\s+and\s+)?approving\s+and\s+not\s*\([^;]*\)\s*then)
        \s+raise\s+exception\s+'Задание[ ]с[ ]фотографией[ ]ожидает[ ]проверки\.'
            \s+using\s+errcode\s*=\s*'42501'\s*;
    $gate$;
begin
    select replace(p.prosrc, chr(13), ''), replace(pg_catalog.pg_get_functiondef(p.oid), chr(13), '')
        into guard_source, guard_definition
    from pg_catalog.pg_proc p
    where p.oid = guard_oid and p.prosecdef and p.prorettype = 'pg_catalog.trigger'::regtype;

    -- The repository's original trigger only covers task-07.
    if md5(guard_source) = 'e772d55eca682ea4b514b3ff20b285b1' then
        return;
    end if;

    select array_agg(m[1]) into matched_gates
    from pg_catalog.regexp_matches(guard_source, review_gate_pattern, 'gx') as m;

    if cardinality(matched_gates) is distinct from 1
        or length(guard_definition) - length(replace(guard_definition, matched_gates[1], ''))
            is distinct from length(matched_gates[1]) then
        raise exception 'guard_sport_submission differs from the reviewed photo gate; stop and compare';
    end if;

    if matched_gates[1] ~ '^if\s+task_slug\s*=' then
        return;
    end if;

    execute replace(guard_definition, matched_gates[1],
        regexp_replace(matched_gates[1], '^if\s+', 'if task_slug = ''task-07'' and '));
end;
$migration$;

-- save_task_progress locks the assignment, saves the response and then
-- updates the assignment. Finalize both rows as part of that existing write.
-- Older clients can still submit with p_complete=false and reload the result.
create or replace function admin_dashboard.complete_repeat_photo()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
    material public.task_responses%rowtype;
    confirmed_at timestamptz;
begin
    if not exists (select 1 from public.tasks where id = new.task_id and slug = 'task-17' and is_active) then
        return new;
    end if;

    select r.* into material from public.task_responses r
    where r.user_id = new.user_id and r.task_id = new.task_id
    for update;

    if not found
        or (material.response -> 'submitted_for_review') is distinct from 'true'::jsonb
        or not coalesce((material.response ->> 'reference_id') ~ '^photo-([1-9]|1[0-9]|2[0-4])$', false)
        or not admin_dashboard.lock_sport_photo(new.task_id, new.user_id, material.response ->> 'attachment_id') then
        if new.status = 'completed' then
            raise exception 'Для зачёта выберите кадр и прикрепите готовую фотографию.' using errcode = '22023';
        end if;
        return new;
    end if;

    confirmed_at := coalesce(material.completed_at, statement_timestamp());
    if material.completed_at is null then
        update public.task_responses r set completed_at = confirmed_at where r.id = material.id;
    end if;
    new.status := 'completed';
    new.completed_at := confirmed_at;
    return new;
end;
$$;

revoke all on function admin_dashboard.complete_repeat_photo() from public, anon, authenticated, service_role;

create or replace trigger complete_repeat_photo before update of status on public.user_tasks
    for each row when (old.status is distinct from 'completed' and new.status in ('in_progress', 'completed'))
    execute function admin_dashboard.complete_repeat_photo();

-- Re-run the same validation for already submitted assignments. Invalid,
-- unopened and completed assignments keep their existing progress.
update public.user_tasks a set status = a.status
from public.tasks t, public.task_responses r
where t.id = a.task_id and t.slug = 'task-17' and t.is_active
    and r.user_id = a.user_id and r.task_id = a.task_id
    and a.status = 'in_progress'
    and a.available_date <= (statement_timestamp() at time zone 'Europe/Moscow')::date
    and (r.response -> 'submitted_for_review') is not distinct from 'true'::jsonb;

commit;
