begin;
set local lock_timeout = '5s';

lock table public.task_responses in share row exclusive mode;

do $baseline$
begin
    if not exists (
        select 1
        from pg_catalog.pg_trigger t join pg_catalog.pg_proc p on p.oid = t.tgfoid
        where t.tgrelid = 'public.task_responses'::regclass
          and t.tgname = 'guard_sport_submission' and t.tgenabled = 'O'
          and t.tgtype = 23 and t.tgattr = (
              select a.attnum::text::int2vector from pg_catalog.pg_attribute a
              where a.attrelid = t.tgrelid and a.attname = 'response' and not a.attisdropped
          )
          and t.tgqual is null and t.tgnargs = 0
          and p.oid = to_regprocedure('public.guard_sport_submission()')
          and p.prosecdef and p.proconfig = array['search_path=""']::text[]
          and md5(replace(p.prosrc, chr(13), '')) = 'e772d55eca682ea4b514b3ff20b285b1'
    ) then
        raise exception 'Photo trigger differs from the reviewed November 29 definition';
    end if;
end;
$baseline$;

create or replace function public.guard_sport_submission()
returns trigger language plpgsql security definer set search_path = ''
as $function$
declare
    task_slug text;
    level text := new.response ->> 'level';
    attachment_id text := new.response ->> 'attachment_id';
    submitted boolean := (new.response -> 'submitted') is not distinct from 'true'::jsonb;
    review boolean := (new.response -> 'submitted_for_review') is not distinct from 'true'::jsonb;
    approving boolean := review and new.completed_at is not null;
    old_pending boolean := false;
begin
    select slug into task_slug from public.tasks where id = new.task_id;

    if tg_op = 'UPDATE' and (new.user_id, new.task_id) is distinct from (old.user_id, old.task_id)
        and (task_slug in ('task-07', 'task-17') or exists (
            select 1 from public.tasks where id = old.task_id and slug in ('task-07', 'task-17')
        )) then
        raise exception 'Нельзя перенести ответ с фотографией на другое назначение.';
    end if;

    if task_slug is null or task_slug not in ('task-07', 'task-17') then
        return new;
    end if;

    if tg_op = 'UPDATE' then
        if old.completed_at is not null then
            -- Preserve legacy completions and admin_update_task_answer's text-only edits.
            if new.completed_at is not distinct from old.completed_at
               and (new.response - 'text') is not distinct from (old.response - 'text') then
                return new;
            end if;
            raise exception 'Завершённый ответ с фотографией уже зафиксирован.';
        end if;

        old_pending := (old.response -> 'submitted_for_review') is not distinct from 'true'::jsonb;
        if old_pending or (old.response -> 'submitted') is not distinct from 'true'::jsonb then
            if (new.response -> 'level') is distinct from (old.response -> 'level')
                or (new.response -> 'team_pose') is distinct from (old.response -> 'team_pose')
                or (new.response -> 'attachment_id') is distinct from (old.response -> 'attachment_id')
                or (new.response -> 'reference_id') is distinct from (old.response -> 'reference_id')
                or review is distinct from old_pending
                or (new.response -> 'submitted') is distinct from (old.response -> 'submitted') then
                raise exception 'Отправленный ответ уже зафиксирован.';
            end if;
        end if;

        if task_slug = 'task-07' and (old.response ->> 'level') in ('basic', 'advanced', 'team')
            and (new.response -> 'level') is distinct from (old.response -> 'level') then
            raise exception 'Выбранный уровень уже зафиксирован.';
        end if;
    end if;

    if jsonb_typeof(new.response) is distinct from 'object'
        or (new.response ? 'submitted' and jsonb_typeof(new.response -> 'submitted') <> 'boolean')
        or (new.response ? 'submitted_for_review' and jsonb_typeof(new.response -> 'submitted_for_review') <> 'boolean') then
        raise exception 'Некорректный формат ответа с фотографией.';
    end if;

    if not submitted and not review and new.completed_at is null then
        return new;
    end if;

    if approving and not (
        tg_op = 'UPDATE' and old_pending
        and session_user = 'postgres' and current_setting('role') in ('none', 'postgres')
        and (select auth.uid()) is null
    ) then
        raise exception 'Задание с фотографией ожидает проверки.' using errcode = '42501';
    end if;

    if task_slug = 'task-07' then
        if level is null or level not in ('basic', 'advanced', 'team') then
            raise exception 'Выберите уровень перед отправкой фотографии.';
        end if;
        if level = 'basic' and not approving and (not submitted or review or new.completed_at is null) then
            raise exception 'Завершите базовый уровень отправкой фотографии.';
        end if;
        if level <> 'basic' and not review then
            raise exception 'Отправьте фотографию на проверку.';
        end if;
        if level = 'team' and coalesce(new.response ->> 'team_pose', '') not in ('01', '02', '03', '04') then
            raise exception 'Выберите командную позу перед отправкой фотографии.';
        end if;
    else
        if not review then
            raise exception 'Отправьте фотографию на проверку.';
        end if;
        if not coalesce((new.response ->> 'reference_id') ~ '^photo-([1-9]|1[0-9]|2[0-4])$', false) then
            raise exception 'Выберите кадр перед отправкой фотографии.';
        end if;
    end if;

    if not coalesce(pg_catalog.pg_input_is_valid(attachment_id, 'uuid'), false) then
        raise exception 'Загрузите фотографию перед отправкой.';
    end if;
    perform 1 from public.attachments a
    where a.id = attachment_id::uuid and a.task_id = new.task_id
      and a.user_id = new.user_id and a.status = 'ready'
    for update;
    if not found then
        raise exception 'Загрузите фотографию перед отправкой.';
    end if;

    return new;
end;
$function$;

create or replace trigger guard_sport_submission
before insert or update of user_id, task_id, response, completed_at on public.task_responses
for each row execute function public.guard_sport_submission();

commit;
