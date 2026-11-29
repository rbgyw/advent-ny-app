-- Load the SQL generated before rollout by export-calendar-dates.sql in this psql session.
begin;
set local lock_timeout = '5s';
lock table public.tasks, public.user_tasks in share row exclusive mode;

do $rollback$
begin
    if exists (
        select 1 from (values
            ('public.initialize_user_calendar()', '73e722e40b94613dce92ca679e367ffb'),
            ('public.prepare_advent_calendar()', '04f077a117ba7145c7bdab81ac194f88'),
            ('public.assert_advent_video_access(bigint)', 'de4f247f5f1f89981f081eb310ef7d15')
        ) as expected(signature, body_md5)
        left join pg_catalog.pg_proc p on p.oid = to_regprocedure(expected.signature)
        where p.prosecdef is distinct from true
           or p.proconfig is distinct from array['search_path=""']::text[]
           or md5(replace(p.prosrc, chr(13), '')) is distinct from expected.body_md5
    ) then
        raise exception 'Calendar RPC differs from the body installed by migration 017';
    end if;

    if not exists (
            select 1 from pg_temp.release_calendar_snapshot s
            where s.task_count = (select count(*) from pg_temp.release_before_task_dates)
              and s.assignment_count = (select count(*) from pg_temp.release_before_assignment_dates)
        )
       or (select count(*) from pg_temp.release_before_task_dates
        where id between 1 and 25 and fixed_date = date '2026-10-01' + (id::integer - 1)) <> 25
       or (select count(*) from public.tasks
        where id between 1 and 25 and fixed_date = date '2026-12-01' + (id::integer - 1)) <> 25
       or not exists (select 1 from pg_temp.release_before_assignment_dates)
       or exists (
            select 1 from pg_temp.release_before_assignment_dates before
            left join public.user_tasks ut on ut.id = before.id and ut.task_id between 1 and 25
            where ut.id is null or (before.available_date <> date '2099-01-01'
                and before.available_date not between date '2026-10-01' and date '2026-10-25')
       )
       or exists (
            select 1 from public.user_tasks ut where ut.task_id between 1 and 25
              and ut.available_date <> date '2099-01-01'
              and ut.available_date <> date '2026-12-01' + (coalesce(ut.calendar_position, ut.position) - 1)
       ) then
        raise exception 'Calendar snapshot or current dates are inconsistent with rollback';
    end if;
end;
$rollback$;

update public.tasks t set fixed_date = before.fixed_date
from pg_temp.release_before_task_dates before
where t.id = before.id and t.id between 1 and 25;

-- Keep new users, assignments and progress. Return post-release assignments to their effective October slot.
-- A current 2099 block remains in force, including one set after the snapshot.
with restore_dates as (
    select ut.id, coalesce(before.available_date,
        date '2026-10-01' + (coalesce(ut.calendar_position, ut.position) - 1)) as available_date
    from public.user_tasks ut left join pg_temp.release_before_assignment_dates before on before.id = ut.id
    where ut.task_id between 1 and 25 and ut.available_date <> date '2099-01-01'
)
update public.user_tasks ut set available_date = restored.available_date
from restore_dates restored where ut.id = restored.id;

CREATE OR REPLACE FUNCTION public.initialize_user_calendar()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_user_id uuid;
  v_count integer;
BEGIN
  v_user_id := (SELECT auth.uid());

  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      v_user_id::text, 901234
    )
  );

  IF (
    SELECT count(*)
    FROM public.tasks
    WHERE is_active = true
      AND id BETWEEN 1 AND 25
      AND fixed_date =
          make_date(2026, 10, id::integer)
  ) <> 25 THEN
    RAISE EXCEPTION
      'Invalid calendar configuration';
  END IF;

  -- Уже назначенные задания не изменяем.
  -- Добавляем только отсутствующие.
  INSERT INTO public.user_tasks (
    user_id,
    task_id,
    position,
    available_date
  )
  SELECT
    v_user_id,
    t.id,
    t.id::integer,
    t.fixed_date
  FROM public.tasks t
  WHERE t.is_active = true
  ON CONFLICT (user_id, task_id)
  DO NOTHING;

  -- Проверяем итоговую целостность.
  SELECT count(*)
  INTO v_count
  FROM public.user_tasks ut
  WHERE ut.user_id = v_user_id
    AND ut.position = ut.task_id
    AND ut.available_date =
        make_date(2026, 10, ut.task_id::integer);

  IF v_count <> 25 THEN
    RAISE EXCEPTION
      'Calendar assignments are inconsistent';
  END IF;

  RETURN v_count;
END;
$function$;

CREATE OR REPLACE FUNCTION public.prepare_advent_calendar()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
    caller uuid := auth.uid();
    target record;
begin
    if caller is null then
        raise exception 'Authentication required' using errcode = '42501';
    end if;

    -- Serialize preparation for this account, including first visits in two tabs.
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(caller::text, 903));

    if (select count(*) from public.user_tasks where user_id = caller) <> 25 then
        perform public.initialize_user_calendar();
    end if;
    if (select count(*) from public.user_tasks where user_id = caller) <> 25 then
        raise exception 'Calendar assignments are inconsistent';
    end if;

    for target in
        select task.id, schedule.position
        from (values ('task-04', 3), ('task-03', 4), ('task-15', 10), ('task-10', 15)) as schedule(slug, position)
        join public.tasks task on task.slug = schedule.slug
        order by schedule.position
    loop
        with move as (
            select chosen.id,
                   coalesce(chosen.calendar_position, chosen.position) as original_position,
                   chosen.available_date as original_date,
                   neighbor.id as neighbor_id,
                   neighbor.available_date as window_date
            from public.user_tasks chosen
            join public.user_tasks neighbor on neighbor.user_id = chosen.user_id
                and coalesce(neighbor.calendar_position, neighbor.position) = target.position
            where chosen.user_id = caller and chosen.task_id = target.id
                and coalesce(chosen.calendar_position, chosen.position) <> target.position
        )
        update public.user_tasks assignment
        set calendar_position = case
                when assignment.id = move.id then target.position else move.original_position end,
            available_date = case
                when assignment.id = move.id then move.window_date else move.original_date end
        from move
        where assignment.user_id = caller and assignment.id in (move.id, move.neighbor_id);
    end loop;
end;
$function$;

CREATE OR REPLACE FUNCTION public.assert_advent_video_access(p_task_id bigint)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
    if auth.uid() is null then
        raise exception 'Войдите, чтобы оценивать видео.' using errcode = '42501';
    end if;
    if not exists (
        select 1 from public.user_tasks ut join public.tasks t on t.id = ut.task_id
        where ut.user_id = auth.uid() and ut.task_id = p_task_id
          and ut.available_date <= current_date and t.slug = 'task-22' and t.is_active
    ) then
        raise exception 'Задание пока недоступно.' using errcode = '42501';
    end if;
end;
$function$;

commit;
