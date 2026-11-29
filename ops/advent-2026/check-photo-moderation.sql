-- Read-only inventory. Run from psql as an operator able to read all cron.job entries.
-- Command contents and function bodies can contain secrets, so output names and matches only.
begin isolation level repeatable read read only;

select c.oid::regclass as relation, t.tgname, t.tgenabled,
       t.tgfoid::regprocedure as trigger_function, pg_get_triggerdef(t.oid) as definition
from pg_trigger t join pg_class c on c.oid = t.tgrelid
where not t.tgisinternal
  and c.oid in ('public.user_tasks'::regclass, 'public.task_responses'::regclass, 'public.attachments'::regclass)
order by relation, t.tgname;

-- Heuristic. Callers with indirect writes or generic function names still need operator review.
select p.oid::regprocedure as routine,
       pg_get_userbyid(p.proowner) as owner, p.prosecdef as security_definer,
       pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as authenticated_execute,
       pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as service_execute
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where p.prokind in ('f', 'p') and n.nspname not in ('pg_catalog', 'information_schema')
  and (p.proname ~* '(photo|sport|moderat|review|approv)'
       or p.prosrc ~* '(submitted_for_review|task-07|task-17)'
       or (p.prosrc ~* '(user_tasks|task_responses)' and p.prosrc ~* '(completed_at|completed|save_task_progress)'))
order by 1;

select pg_catalog.to_regclass('cron.job') is not null as cron_present
\gset
\if :cron_present
select jobid, jobname, schedule, active, username,
       command ~* '(photo|sport|moderat|review|approv|task-07|task-17)' as mentions_photos,
       command ~* '(user_tasks|task_responses|completed_at|save_task_progress)' as mentions_progress,
       command ~* '(^|[^[:alnum:]_])(http_|http[[:space:]]*\.|net[[:space:]]*\.)' as mentions_http
from cron.job order by jobid;
\else
\echo No cron.job relation in the current database.
\endif

commit;
