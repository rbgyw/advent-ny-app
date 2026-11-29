begin;
set local lock_timeout = '5s';

lock table public.tasks, public.user_tasks in share row exclusive mode;

do $baseline$
begin
    if exists (
        select 1 from (values
            ('public.initialize_user_calendar()', '960c7754e14b73eabeb235fdfbab45ee'),
            ('public.prepare_advent_calendar()', 'd9c4c4cb046b8f8afc78665c37886212'),
            ('public.assert_advent_video_access(bigint)', 'f6485bb9315c261872ea543928c25335')
        ) as expected(signature, body_md5)
        left join pg_catalog.pg_proc p on p.oid = to_regprocedure(expected.signature)
        where p.prosecdef is distinct from true
           or p.proconfig is distinct from array['search_path=""']::text[]
           or md5(replace(p.prosrc, chr(13), '')) is distinct from expected.body_md5
    ) then
        raise exception 'Calendar RPC differs from the reviewed November 29 definition';
    end if;

    if (select count(*) from public.tasks
        where id between 1 and 25 and is_active
          and fixed_date = date '2026-10-01' + (id::integer - 1)) <> 25 then
        raise exception 'Expected 25 active tasks with October base dates matching their IDs';
    end if;

    if (select count(*) from public.tasks
        where id between 1 and 25 and slug in ('task-03', 'task-04', 'task-10', 'task-15')) <> 4 then
        raise exception 'Expected all four tasks participating in the calendar swaps';
    end if;

    if exists (
        select 1 from public.user_tasks ut group by ut.user_id
        having count(*) <> 25
           or count(distinct coalesce(ut.calendar_position, ut.position)) <> 25
           or not bool_and(ut.task_id between 1 and 25
               and coalesce(ut.calendar_position, ut.position) between 1 and 25
               and (ut.available_date = date '2099-01-01'
                    or ut.available_date between date '2026-10-01' and date '2026-10-25'))
    ) then
        raise exception 'Unexpected assignments or dates in the October calendar';
    end if;
end;
$baseline$;

update public.tasks
set fixed_date = date '2026-12-01' + (id::integer - 1)
where id between 1 and 25;

update public.user_tasks ut
set available_date = date '2026-12-01' + (coalesce(ut.calendar_position, ut.position) - 1)
where ut.task_id between 1 and 25 and ut.available_date <> date '2099-01-01';

create or replace function public.initialize_user_calendar()
returns integer language plpgsql security definer set search_path = ''
as $function$
declare
    caller uuid := (select auth.uid());
    assignment_count integer;
    unique_positions integer;
    valid_assignments boolean;
    blocked boolean;
    target record;
begin
    if caller is null then
        raise exception 'Authentication required';
    end if;

    -- Both public entry points acquire the same transaction lock for this user.
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(caller::text, 903));

    select count(*), count(*) > 0 and bool_and(available_date = date '2099-01-01')
    into assignment_count, blocked from public.user_tasks where user_id = caller;

    if assignment_count < 25 then
        if (select count(*) from public.tasks where is_active and id between 1 and 25
            and fixed_date = date '2026-12-01' + (id::integer - 1)) <> 25 then
            raise exception 'Invalid calendar configuration';
        end if;

        -- Existing task IDs are filtered out before checking the physical position key.
        insert into public.user_tasks (user_id, task_id, position, available_date)
        select caller, t.id, t.id::integer, case when blocked then date '2099-01-01' else t.fixed_date end
        from public.tasks t
        where t.is_active and t.id between 1 and 25
          and not exists (select 1 from public.user_tasks ut where ut.user_id = caller and ut.task_id = t.id)
        on conflict (user_id, task_id) do nothing;
    end if;

    select count(*), count(distinct coalesce(ut.calendar_position, ut.position)),
           bool_and(ut.task_id between 1 and 25
             and coalesce(ut.calendar_position, ut.position) between 1 and 25
             and (ut.available_date = date '2099-01-01'
                  or ut.available_date = date '2026-12-01' + (coalesce(ut.calendar_position, ut.position) - 1)))
    into assignment_count, unique_positions, valid_assignments
    from public.user_tasks ut where ut.user_id = caller;

    if assignment_count <> 25 or unique_positions <> 25 or valid_assignments is not true then
        raise exception 'Calendar assignments are inconsistent';
    end if;

    -- Keep the original slot exchange and write only rows that still need to move.
    for target in
        select task.id, schedule.position
        from (values ('task-04', 3), ('task-03', 4), ('task-15', 10), ('task-10', 15)) as schedule(slug, position)
        join public.tasks task on task.slug = schedule.slug and task.id between 1 and 25
        order by schedule.position
    loop
        with move as (
            select chosen.id, neighbor.id as neighbor_id,
                   coalesce(chosen.calendar_position, chosen.position) as original_position
            from public.user_tasks chosen
            join public.user_tasks neighbor on neighbor.user_id = chosen.user_id
                and coalesce(neighbor.calendar_position, neighbor.position) = target.position
            where chosen.user_id = caller and chosen.task_id = target.id
                and coalesce(chosen.calendar_position, chosen.position) <> target.position
        )
        update public.user_tasks assignment
        set calendar_position = case when assignment.id = move.id then target.position else move.original_position end,
            available_date = case when assignment.available_date = date '2099-01-01' then assignment.available_date
                else date '2026-12-01' + (
                    case when assignment.id = move.id then target.position else move.original_position end - 1
                )
            end
        from move
        where assignment.user_id = caller and assignment.id in (move.id, move.neighbor_id);
    end loop;

    return assignment_count;
end;
$function$;

create or replace function public.prepare_advent_calendar()
returns void language plpgsql security definer set search_path = ''
as $function$
begin
    if auth.uid() is null then
        raise exception 'Authentication required' using errcode = '42501';
    end if;
    perform public.initialize_user_calendar();
end;
$function$;

create or replace function public.assert_advent_video_access(p_task_id bigint)
returns void language plpgsql security definer set search_path = ''
as $function$
begin
    if auth.uid() is null then
        raise exception 'Войдите, чтобы оценивать видео.' using errcode = '42501';
    end if;
    if not exists (
        select 1 from public.user_tasks ut join public.tasks t on t.id = ut.task_id
        where ut.user_id = auth.uid() and ut.task_id = p_task_id
          and ut.available_date <= (now() at time zone 'Europe/Moscow')::date
          and t.slug = 'task-22' and t.is_active
    ) then
        raise exception 'Задание пока недоступно.' using errcode = '42501';
    end if;
end;
$function$;

commit;
