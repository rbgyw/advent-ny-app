-- Released function definitions exported from production on November 29, for local tests.

CREATE OR REPLACE FUNCTION public.admin_update_task_answer(p_task_id bigint, p_response jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_user_id uuid := (select auth.uid());
  v_status text;
begin
  if v_user_id is null
     or public.is_admin() is not true then
    raise exception 'Permission denied';
  end if;

  if p_response is null
     or jsonb_typeof(p_response) <> 'object' then
    raise exception 'Invalid response parameters';
  end if;

  if octet_length(p_response::text) > 65536 then
    raise exception 'Response is too large';
  end if;

  if jsonb_typeof(p_response -> 'text') is distinct from 'string'
     or length(btrim(p_response ->> 'text')) = 0 then
    raise exception 'Answer text is required';
  end if;

  select ut.status
  into v_status
  from public.user_tasks ut
  join public.tasks t on t.id = ut.task_id
  where ut.user_id = v_user_id
    and ut.task_id = p_task_id
    and t.is_active = true
  for update of ut;

  if not found then
    raise exception 'Task is not assigned or inactive';
  end if;

  if v_status <> 'completed' then
    raise exception 'Task is not completed';
  end if;

  -- Меняем только текст, сохраняя остальные поля ответа.
  update public.task_responses
  set response = coalesce(response, '{}'::jsonb)
    || jsonb_build_object('text', p_response ->> 'text')
  where user_id = v_user_id
    and task_id = p_task_id;

  if not found then
    raise exception 'Response not found';
  end if;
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

CREATE OR REPLACE FUNCTION public.claim_tarot_card(p_task_id bigint, p_card_id integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
    v_user_id uuid;
    v_assignment_id uuid;
    v_available_date date;
    v_status text;
    v_completed_at timestamptz;
    v_existing_response jsonb;
    v_chosen_card integer;
BEGIN
    v_user_id := (SELECT auth.uid());

    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required';
    END IF;

    IF p_task_id IS NULL
       OR p_card_id IS NULL
       OR p_card_id NOT BETWEEN 0 AND 77
    THEN
        RAISE EXCEPTION 'Invalid tarot card';
    END IF;

    -- Блокируем назначение, чтобы исключить
    -- одновременный выбор нескольких карт.
    SELECT
        ut.id,
        ut.available_date,
        ut.status,
        ut.completed_at
    INTO
        v_assignment_id,
        v_available_date,
        v_status,
        v_completed_at
    FROM public.user_tasks ut
    JOIN public.tasks t ON t.id = ut.task_id
    WHERE ut.user_id = v_user_id
      AND ut.task_id = p_task_id
      AND t.slug = 'task-06'
      AND t.is_active = true
    FOR UPDATE OF ut;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Tarot task is not assigned or inactive';
    END IF;

    -- Проверяем дату открытия.
    IF v_available_date >
       (now() AT TIME ZONE 'Europe/Moscow')::date
       AND NOT public.is_admin()
    THEN
        RAISE EXCEPTION 'Task is not available yet';
    END IF;

    -- Читаем ранее сохранённый ответ.
    SELECT tr.response
    INTO v_existing_response
    FROM public.task_responses tr
    WHERE tr.user_id = v_user_id
      AND tr.task_id = p_task_id;

    IF FOUND THEN
        -- Не допускаем перезапись ответа другого формата.
        IF jsonb_typeof(v_existing_response->'card_id')
               IS DISTINCT FROM 'number'
           OR NOT COALESCE(
               (v_existing_response->>'card_id') ~
               '^([0-9]|[1-6][0-9]|7[0-7])$',
               false
           )
        THEN
            RAISE EXCEPTION
                'An incompatible response already exists';
        END IF;

        v_chosen_card :=
            (v_existing_response->>'card_id')::integer;

        -- Существующий выбор сохраняем без изменений.
        IF v_status <> 'completed' THEN
            v_completed_at := now();

            UPDATE public.task_responses
            SET completed_at = v_completed_at
            WHERE user_id = v_user_id
              AND task_id = p_task_id;
        END IF;

    ELSE
        IF v_status = 'completed' THEN
            RAISE EXCEPTION
                'Completed task has no saved card';
        END IF;

        v_chosen_card := p_card_id;
        v_completed_at := now();

        INSERT INTO public.task_responses (
            user_id,
            task_id,
            response,
            completed_at
        )
        VALUES (
            v_user_id,
            p_task_id,
            jsonb_build_object('card_id', v_chosen_card),
            v_completed_at
        );
    END IF;

    -- Завершаем задание в той же транзакции.
    IF v_status <> 'completed' THEN
        UPDATE public.user_tasks
        SET status = 'completed',
            completed_at = v_completed_at
        WHERE id = v_assignment_id;
    END IF;

    RETURN jsonb_build_object(
        'task_id', p_task_id,
        'card_id', v_chosen_card,
        'status', 'completed'
    );
END;
$function$;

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

CREATE OR REPLACE FUNCTION public.vote_advent_video(p_task_id bigint, p_video_id text, p_liked boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
    state jsonb;
begin
    perform public.assert_advent_video_access(p_task_id);
    if p_liked is null then raise exception 'Выберите оценку видео.'; end if;
    -- Serialize this user's votes, so simultaneous last votes also complete the task.
    perform 1 from public.user_tasks where user_id = auth.uid() and task_id = p_task_id for update;
    perform 1 from public.advent_video_catalog where task_id = p_task_id and video_id = p_video_id and is_active for share;
    if not found then raise exception 'Видео больше не участвует в подборке.'; end if;
    -- First choice wins. Retries and concurrent tabs cannot inflate the ranking.
    insert into public.advent_video_votes (task_id, video_id, user_id, liked)
    values (p_task_id, p_video_id, auth.uid(), p_liked)
    on conflict (task_id, video_id, user_id) do nothing;
    state := public.get_advent_video_state(p_task_id);
    if not (state ->> 'complete')::boolean
        and jsonb_array_length(state -> 'votes') = (state ->> 'total_videos')::integer then
        perform public.save_task_progress(p_task_id, '{"voted":true}'::jsonb, true);
        return public.get_advent_video_state(p_task_id);
    end if;
    return state;
end;
$function$;

revoke all on function public.admin_update_task_answer(bigint, jsonb) from public, anon, authenticated;

grant execute on function public.admin_update_task_answer(bigint, jsonb) to authenticated;

revoke all on function public.assert_advent_video_access(bigint) from public, anon, authenticated;

revoke all on function public.claim_tarot_card(bigint, integer) from public, anon, authenticated;

grant execute on function public.claim_tarot_card(bigint, integer) to authenticated;

revoke all on function public.initialize_user_calendar() from public, anon, authenticated;

grant execute on function public.initialize_user_calendar() to authenticated;

revoke all on function public.is_admin() from public, anon, authenticated;

grant execute on function public.is_admin() to authenticated;

revoke all on function public.prepare_advent_calendar() from public, anon, authenticated;

grant execute on function public.prepare_advent_calendar() to authenticated;

revoke all on function public.save_task_progress(bigint, jsonb, boolean) from public, anon, authenticated;

grant execute on function public.save_task_progress(bigint, jsonb, boolean) to authenticated;

revoke all on function public.submit_future_letter(text) from public, anon, authenticated;

grant execute on function public.submit_future_letter(text) to authenticated;

revoke all on function public.vote_advent_video(bigint, text, boolean) from public, anon, authenticated;

grant execute on function public.vote_advent_video(bigint, text, boolean) to authenticated;
