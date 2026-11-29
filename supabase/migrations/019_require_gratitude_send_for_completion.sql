begin;
set local lock_timeout = '5s';

do $prerequisite$
begin
    if to_regclass('public.gratitude_sends') is null
        or to_regprocedure('public.reserve_gratitude_send(uuid,bigint,uuid,text)') is null
        or to_regprocedure('public.finish_gratitude_send(uuid,text,text,text)') is null then
        raise exception 'Install and verify the gratitude send journal from migration 013 first';
    end if;
    if exists (
        select 1 from (values ('anon'), ('authenticated')) as client(role_name)
        where pg_catalog.has_any_column_privilege(client.role_name, 'public.gratitude_sends', 'INSERT, UPDATE')
           or pg_catalog.has_function_privilege(client.role_name,
                  'public.finish_gratitude_send(uuid,text,text,text)', 'EXECUTE')
    ) then
        raise exception 'Client roles must not be able to record gratitude send outcomes';
    end if;
    -- Resolve the production relation and columns before installing the trigger.
    perform user_id, task_id, state from public.gratitude_sends limit 0;
end;
$prerequisite$;

create function public.require_gratitude_send_for_completion()
returns trigger language plpgsql security definer set search_path = ''
as $function$
begin
    if new.completed_at is null then
        return new;
    end if;
    if tg_op = 'UPDATE' and (new.user_id, new.task_id, new.completed_at)
        is not distinct from (old.user_id, old.task_id, old.completed_at) then
        return new;
    end if;

    if exists (select 1 from public.tasks where id = new.task_id and slug = 'task-08')
        and not exists (
            select 1 from public.gratitude_sends
            where user_id = new.user_id and task_id = new.task_id and state = 'accepted'
        ) then
        raise exception 'Почтовый сервис ещё не подтвердил приём благодарности.' using errcode = '42501';
    end if;
    return new;
end;
$function$;

revoke all on function public.require_gratitude_send_for_completion() from public, anon, authenticated, service_role;

create trigger require_gratitude_send_for_completion
before insert or update of user_id, task_id, completed_at on public.task_responses
for each row execute function public.require_gratitude_send_for_completion();

commit;
