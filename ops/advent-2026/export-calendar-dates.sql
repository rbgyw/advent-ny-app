-- Run with psql -X -qAt. Stdout is SQL to load the pre-release dates for rollback.
begin isolation level repeatable read read only;

select 'create temporary table release_before_task_dates (id bigint primary key, fixed_date date not null);';
select 'create temporary table release_before_assignment_dates (id uuid primary key, available_date date not null);';

select format('insert into pg_temp.release_before_task_dates values (%s, date %L);',
              id, to_char(fixed_date, 'YYYY-MM-DD'))
from public.tasks where id between 1 and 25 order by id;

select format('insert into pg_temp.release_before_assignment_dates values (%L::uuid, date %L);',
              id, to_char(available_date, 'YYYY-MM-DD'))
from public.user_tasks where task_id between 1 and 25 order by id;

-- The final statement validates the row counts when the snapshot is loaded.
select format('create temporary table release_calendar_snapshot as select %s::bigint as task_count, %s::bigint as assignment_count;',
              (select count(*) from public.tasks where id between 1 and 25),
              (select count(*) from public.user_tasks where task_id between 1 and 25));

commit;
