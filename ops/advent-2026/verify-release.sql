-- Read-only. Capture output before and after using the same database operator.
begin isolation level repeatable read read only;

select now() as captured_at, (now() at time zone 'Europe/Moscow')::date as moscow_date;

select 'auth.users' as relation, count(*) from auth.users
union all select 'public.profiles', count(*) from public.profiles
union all select 'public.user_tasks', count(*) from public.user_tasks
union all select 'public.task_responses', count(*) from public.task_responses
union all select 'public.attachments', count(*) from public.attachments
union all select 'public.future_letters', count(*) from public.future_letters;

select status, count(*) from public.user_tasks group by status order by status;

-- Compare by immutable task ID to the pre-release output. Day of month must be unchanged.
select id, slug, fixed_date, is_active from public.tasks
where slug ~ '^task-(0[1-9]|1[0-9]|2[0-5])$' order by id;

with windows as (
    select ut.*, coalesce(ut.calendar_position, ut.position) as effective_position
    from public.user_tasks ut join public.tasks t on t.id = ut.task_id
    where t.slug ~ '^task-(0[1-9]|1[0-9]|2[0-5])$'
), per_calendar as (
    select user_id, count(*) as assignments, count(distinct effective_position) as positions,
           count(*) filter (where available_date = date '2099-01-01') as blocked,
           count(*) filter (where available_date <> date '2099-01-01'
                             and available_date is distinct from date '2026-12-01' + (effective_position - 1)) as wrong_dates
    from windows group by user_id
)
select count(*) as calendars,
       count(*) filter (where assignments <> 25 or positions <> 25) as invalid_calendars,
       count(*) filter (where blocked = 25) as fully_blocked_calendars,
       count(*) filter (where blocked between 1 and 24) as partly_blocked_calendars,
       coalesce(sum(wrong_dates), 0) as incorrect_december_dates
from per_calendar;

-- Include all four slots even when a task does not match the expected position.
with expected(slug, effective_position) as (
    values ('task-04', 3), ('task-03', 4), ('task-15', 10), ('task-10', 15)
)
select e.slug, e.effective_position, count(ut.id) as assignments,
       count(*) filter (where ut.id is not null
          and coalesce(ut.calendar_position, ut.position) <> e.effective_position) as different_position
from expected e left join public.tasks t on t.slug = e.slug
left join public.user_tasks ut on ut.task_id = t.id
group by 1, 2 order by 2;

select c.relname, c.relrowsecurity, c.relforcerowsecurity, c.relacl
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relkind in ('r', 'p') order by c.relname;

select p.oid::regprocedure as signature, md5(replace(p.prosrc, chr(13), '')) as source_md5,
       pg_get_userbyid(p.proowner) as owner, p.proacl as acl, p.proconfig,
       has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') as authenticated_exec
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname in (
      'initialize_user_calendar', 'prepare_advent_calendar', 'assert_advent_video_access',
      'guard_sport_submission', 'save_task_progress', 'submit_future_letter',
      'require_gratitude_send_for_completion', 'require_video_votes_for_completion')
order by p.proname, pg_get_function_identity_arguments(p.oid);

select c.relname, has_table_privilege('authenticated', c.oid, 'TRUNCATE') as authenticated_truncate,
       has_table_privilege('authenticated', c.oid, 'TRIGGER') as authenticated_trigger
from pg_class c where c.oid in ('public.tasks'::regclass, 'public.user_tasks'::regclass);

select rolname, rolcanlogin, rolbypassrls from pg_roles where rolname in ('anon', 'authenticated');

select t.tgname, t.tgenabled, pg_get_triggerdef(t.oid, true) as trigger_definition
from pg_trigger t
where t.tgrelid = 'public.task_responses'::regclass
  and t.tgname in ('guard_sport_submission', 'require_gratitude_send_for_completion', 'require_video_votes_for_completion')
order by t.tgname;

-- Existing inconsistencies are reported without modifying progress or queue rows.
select count(*) as completed_letters_without_queue
from public.user_tasks ut join public.tasks t on t.id = ut.task_id
where t.slug = 'task-16' and ut.status = 'completed'
  and not exists (
      select 1 from public.future_letters fl where fl.user_id = ut.user_id and fl.task_id = ut.task_id
  );

commit;
