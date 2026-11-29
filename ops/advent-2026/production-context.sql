-- Schema and aggregate state only. Run as a database operator.
begin isolation level repeatable read read only;

select current_setting('server_version') as postgres_version,
       current_setting('TimeZone') as session_timezone,
       (now() at time zone 'Europe/Moscow')::date as moscow_date;

select n.nspname as schema_name, c.relname as relation,
       pg_get_userbyid(c.relowner) as owner, c.relrowsecurity as rls,
       c.relforcerowsecurity as force_rls, c.relacl as acl
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where (n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm'))
   or (n.nspname = 'storage' and c.relname = 'objects')
order by 1, 2;

select n.nspname as schema_name, c.relname as relation, a.attname as column_name,
       format_type(a.atttypid, a.atttypmod) as data_type, a.attnotnull as not_null,
       pg_get_expr(d.adbin, d.adrelid) as default_expr,
       a.attidentity as identity_kind, a.attgenerated as generated_kind, a.attacl as acl
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
join pg_attribute a on a.attrelid = c.oid
left join pg_attrdef d on d.adrelid = c.oid and d.adnum = a.attnum
where n.nspname = 'public' and c.relkind in ('r', 'p')
  and a.attnum > 0 and not a.attisdropped
order by 1, 2, a.attnum;

select c.conrelid::regclass as relation, c.conname, c.convalidated,
       pg_get_constraintdef(c.oid, true) as definition
from pg_constraint c
join pg_class r on r.oid = c.conrelid
join pg_namespace n on n.oid = r.relnamespace
where n.nspname = 'public'
order by 1, 2;

select schemaname, tablename, indexname, indexdef
from pg_indexes where schemaname = 'public'
order by 1, 2, 3;

select schemaname, tablename, policyname, permissive, roles, cmd, qual, with_check
from pg_policies
where schemaname = 'public' or (schemaname = 'storage' and tablename = 'objects')
order by 1, 2, 3;

select n.nspname as schema_name, c.relname as relation, t.tgname, t.tgenabled,
       t.tgfoid::regprocedure as trigger_function, pg_get_triggerdef(t.oid, true) as definition
from pg_trigger t
join pg_class c on c.oid = t.tgrelid
join pg_namespace n on n.oid = c.relnamespace
where not t.tgisinternal and (n.nspname = 'public' or (n.nspname, c.relname) = ('auth', 'users'))
order by 1, 2, 3;

-- Inventory all RPC signatures. Definition output below is limited to release dependencies.
select p.oid::regprocedure as signature, pg_get_userbyid(p.proowner) as owner,
       p.prosecdef as security_definer, p.proconfig, p.proacl as acl,
       has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') as authenticated_exec
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.prokind in ('f', 'p')
order by p.proname, pg_get_function_identity_arguments(p.oid);

select p.oid::regprocedure as signature, md5(replace(p.prosrc, chr(13), '')) as source_md5,
       pg_get_functiondef(p.oid) as definition
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.prokind in ('f', 'p')
  and (p.proname in (
       'initialize_user_calendar', 'prepare_advent_calendar', 'assert_advent_video_access',
       'guard_sport_submission', 'admin_update_task_answer', 'save_task_progress',
       'submit_future_letter', 'claim_tarot_card', 'vote_advent_video', 'get_advent_video_state',
       'is_admin', 'can_upload_task_attachment', 'reserve_gratitude_send', 'finish_gratitude_send',
       'reserve_task_attachment', 'reserve_attachment_replacement', 'confirm_task_attachment', 'delete_task_attachment',
       'can_read_task_attachment'
  ) or (p.proname ~ '(moderat|approv|review)' and (has_function_privilege('authenticated', p.oid, 'EXECUTE')
                                          or p.prosecdef))
    or exists (
       select 1 from pg_trigger t join pg_class c on c.oid = t.tgrelid
       join pg_namespace rn on rn.oid = c.relnamespace
       where t.tgfoid = p.oid and not t.tgisinternal
         and (rn.nspname = 'public' or (rn.nspname, c.relname) = ('auth', 'users'))
    ))
order by p.proname, pg_get_function_identity_arguments(p.oid);

select t.id, t.slug, t.fixed_date, t.is_active
from public.tasks t order by t.id;

-- Aggregates only, including the legacy representation of the swap.
with per_calendar as (
    select ut.user_id, count(*) as rows,
           count(distinct coalesce(ut.calendar_position, ut.position)) as windows,
           count(*) filter (where ut.available_date = date '2099-01-01') as blocked_rows,
           count(*) filter (where ut.available_date between date '2026-10-01' and date '2026-10-25') as october_rows,
           count(*) filter (where ut.available_date between date '2026-12-01' and date '2026-12-25') as december_rows,
           bool_or(t.slug in ('task-10', 'task-15') and ut.calendar_position is null
                    and ut.position = case t.slug when 'task-10' then 15 else 10 end) as uses_position_swap
    from public.user_tasks ut join public.tasks t on t.id = ut.task_id
    group by ut.user_id
)
select rows, windows, blocked_rows, october_rows, december_rows, uses_position_swap, count(*) as calendars
from per_calendar group by 1, 2, 3, 4, 5, 6 order by 3, 4, 6;

commit;
