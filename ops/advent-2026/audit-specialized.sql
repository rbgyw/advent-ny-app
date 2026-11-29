-- Read-only quality signals. Catalog changes and legacy completions can affect these counts.
begin isolation level repeatable read read only;

select to_regclass('public.gratitude_sends') is not null as gratitude_journal_present
\gset

\if :gratitude_journal_present
select count(*) as completed_gratitude_without_current_accepted_record
from public.user_tasks ut join public.tasks t on t.id = ut.task_id
where t.slug = 'task-08' and ut.status = 'completed'
  and not exists (
    select 1 from public.gratitude_sends s where s.user_id = ut.user_id and s.task_id = ut.task_id and s.state = 'accepted'
  );
\else
\echo Gratitude journal is absent. Compare mail send records with progress separately.
\endif

select count(*) as completed_video_tasks_with_unvoted_active_videos
from public.user_tasks ut join public.tasks t on t.id = ut.task_id
where t.slug = 'task-22' and ut.status = 'completed'
  and exists (
    select 1 from public.advent_video_catalog c
    where c.task_id = ut.task_id and c.is_active
      and not exists (
        select 1 from public.advent_video_votes v
        where v.task_id = c.task_id and v.video_id = c.video_id and v.user_id = ut.user_id
      )
  );

commit;
