begin;
set local lock_timeout = '5s';

do $prerequisite$
begin
    if to_regclass('public.advent_video_catalog') is null or to_regclass('public.advent_video_votes') is null then
        raise exception 'Install and verify the video catalog and votes from migration 006 first';
    end if;
    if exists (
        select 1 from (values ('anon'), ('authenticated')) as client(role_name)
        cross join (values ('public.advent_video_catalog'), ('public.advent_video_votes')) as evidence(relation)
        where pg_catalog.has_any_column_privilege(client.role_name, evidence.relation, 'INSERT, UPDATE')
           or pg_catalog.has_table_privilege(client.role_name, evidence.relation, 'DELETE, TRUNCATE')
    ) then
        raise exception 'Client roles must not be able to write the video catalog or votes directly';
    end if;
    perform task_id, video_id, is_active from public.advent_video_catalog limit 0;
    perform task_id, video_id, user_id from public.advent_video_votes limit 0;
end;
$prerequisite$;

create function public.require_video_votes_for_completion()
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

    if exists (select 1 from public.tasks where id = new.task_id and slug = 'task-22')
        and not (
            select count(*) > 0 and bool_and(exists (
                select 1 from public.advent_video_votes v
                where v.task_id = c.task_id and v.video_id = c.video_id and v.user_id = new.user_id
            ))
            from public.advent_video_catalog c
            where c.task_id = new.task_id and c.is_active
        ) then
        raise exception 'Оцените все видео из активной подборки.' using errcode = '42501';
    end if;
    return new;
end;
$function$;

revoke all on function public.require_video_votes_for_completion() from public, anon, authenticated, service_role;

create trigger require_video_votes_for_completion
before insert or update of user_id, task_id, completed_at on public.task_responses
for each row execute function public.require_video_votes_for_completion();

commit;
