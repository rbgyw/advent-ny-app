insert into auth.users select release_test.user_id(n), 'local-' || n || '@example.test', now()
from generate_series(1, 7) as n;
insert into public.profiles(id) select id from auth.users;
update public.tasks set fixed_date = date '2026-10-01' + (id::integer - 1);

insert into public.user_tasks(user_id, task_id, position, available_date, status, completed_at)
select release_test.user_id(n), task_id, slot,
       case when n >= 6 then date '2099-01-01' else date '2026-10-01' + (slot - 1) end,
       case when row_number <= 40 then 'completed'
            when row_number <= 45 then 'in_progress' else 'not_started' end,
       case when row_number <= 40 then now() end
from (
    select n, t.id as task_id, ((n - 1) * 25 + t.id) as row_number,
           case when n = 1 and t.id = 10 then 15
                when n = 1 and t.id = 15 then 10
                else t.id::integer end as slot
    from generate_series(1, 7) as n cross join public.tasks t
) assignments;

-- Seed historical synthetic progress, including old completions without photo metadata.
insert into public.task_responses(user_id, task_id, response, completed_at)
select user_id, task_id, jsonb_build_object('fixture', true), completed_at
from public.user_tasks where status <> 'not_started';
insert into public.attachments(user_id, task_id, status, storage_path, file_name, mime_type, file_size)
select release_test.user_id(n), task_id, 'ready', n || '/' || task_id, 'image.png', 'image/png', 100
from generate_series(1, 5) as n cross join (values (7), (17)) as photo_tasks(task_id);
insert into public.future_letters(user_id, task_id, recipient_email, body, due_at, next_attempt_at)
values (release_test.user_id(1), 16, 'local-1@example.test', 'Local fixture', now() + interval '15 minutes', now() + interval '15 minutes');

-- Prepare six calendars now. Leave the seventh with slots to swap for the two-session test.
do $prepare$
begin
    for n in 1..6 loop
        perform set_config('request.jwt.claim.sub', release_test.user_id(n)::text, true);
        perform public.prepare_advent_calendar();
    end loop;
end;
$prepare$;
