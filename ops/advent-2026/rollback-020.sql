begin;
set local lock_timeout = '5s';

drop trigger require_video_votes_for_completion on public.task_responses;
drop function public.require_video_votes_for_completion();

commit;
