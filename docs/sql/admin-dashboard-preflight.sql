-- Read-only. Review in staging and on the target project before migration 017.
select session_user, current_user;

select id, slug, title, fixed_date, is_active
from public.tasks
where slug in ('task-03', 'task-07', 'task-12', 'task-17')
order by slug;

select table_schema, table_name, column_name, data_type
from information_schema.columns
where (table_schema = 'public' and table_name in ('profiles', 'tasks', 'user_tasks', 'task_responses', 'attachments'))
    or (table_schema = 'storage' and table_name in ('buckets', 'objects'))
order by table_schema, table_name, ordinal_position;

select id, public from storage.buckets where id = 'task-attachments';
select policyname, roles, cmd from pg_policies
where schemaname in ('public', 'storage') and tablename in ('user_tasks', 'task_responses', 'attachments', 'objects');
select tgrelid::regclass as relation, tgname, pg_get_triggerdef(oid)
from pg_trigger
where not tgisinternal and tgrelid in ('public.task_responses'::regclass, 'public.user_tasks'::regclass);

select pg_get_functiondef(to_regprocedure('public.save_task_progress(bigint,jsonb,boolean)'));
select pg_get_functiondef(to_regprocedure('public.guard_sport_submission()'));
select extname, extversion from pg_extension where extname in ('pg_cron', 'pg_net');
-- Run separately if pg_cron is installed. Keep job commands in the SQL Editor.
-- select jobid, jobname, schedule, username, active from cron.job order by jobid;
