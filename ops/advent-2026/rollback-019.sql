begin;
set local lock_timeout = '5s';

drop trigger require_gratitude_send_for_completion on public.task_responses;
drop function public.require_gratitude_send_for_completion();

commit;
