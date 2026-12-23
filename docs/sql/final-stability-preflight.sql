-- READ ONLY. Run in Supabase SQL Editor as an authorized operator.
-- Do not paste raw function definitions, credentials, or request bodies into support chats.
-- No INSERT / UPDATE / DELETE / cron invocation in this file.

-- 1. Task 17 reservations: presence of metadata is not proof of correct object bytes.
select a.id, a.user_id, a.task_id, a.status, a.created_at, a.upload_expires_at,
       a.replaces_attachment_id,
       a.upload_expires_at <= now() as expired,
       exists (select 1 from storage.objects o
               where o.bucket_id = 'task-attachments' and o.name = a.storage_path) as object_exists
from public.attachments a
where a.task_id = 17 and a.status in ('pending','failed','cleaning')
order by a.created_at;

-- 2. Aggregate snapshot across tasks. Keep ready rows and their objects intact.
select a.task_id, a.status,
       count(*) as rows_count,
       count(*) filter (where a.upload_expires_at <= now()) as expired_count,
       count(*) filter (where exists (
         select 1 from storage.objects o where o.bucket_id = 'task-attachments' and o.name = a.storage_path
       )) as object_metadata_count
from public.attachments a
group by a.task_id, a.status
order by a.task_id, a.status;

-- 3. Inspect production RPC inventory and privileges before proposing a migration.
select n.nspname, p.proname, pg_get_function_identity_arguments(p.oid) as arguments,
       p.prosecdef as security_definer, p.proconfig as configuration,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') as authenticated_execute,
       has_function_privilege('anon', p.oid, 'EXECUTE') as anon_execute
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and (p.proname like '%attachment%' or p.proname = 'prepare_advent_calendar')
order by p.proname, arguments;

select schemaname, tablename, policyname, permissive, roles, cmd, qual, with_check
from pg_policies
where (schemaname = 'public' and tablename = 'attachments')
   or (schemaname = 'storage' and tablename = 'objects')
order by schemaname, tablename, policyname;

select id, public, file_size_limit, allowed_mime_types from storage.buckets where id = 'task-attachments';

-- 4. Cron enqueue outcome, NOT the HTTP response. Do not select job.command (may contain secrets).
select jobid, jobname, schedule, active
from cron.job where jobname = 'cleanup-attachments-every-15-minutes';

select d.jobid, d.status, d.start_time, d.end_time
from cron.job_run_details d join cron.job j using (jobid)
where j.jobname = 'cleanup-attachments-every-15-minutes'
order by d.start_time desc limit 30;

-- 5. pg_net HTTP responses. The queue contains unrelated requests too.
-- Replace the NULL below with the verified request ID of cleanup-attachments only.
-- Correlate with Edge Function invocation logs; never infer identity from timestamps alone.
select id, status_code, timed_out, created
from net._http_response where id = null::bigint;
