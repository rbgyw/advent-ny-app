begin;
set local advent_test.now = '2026-12-25 12:00:00+00';

create function release_test.expect_completion_denied(p_task_id bigint, p_response jsonb, p_message text)
returns void language plpgsql as $$
begin
    perform public.save_task_progress(p_task_id, p_response, true);
    raise exception 'Completion was expected to be denied';
exception when insufficient_privilege then
    if sqlerrm is distinct from p_message then raise; end if;
end;
$$;

set local request.jwt.claim.sub = '10000000-0000-4000-8000-000000000003';
set local role authenticated;
select release_test.expect_completion_denied(8, '{"sent":true}', 'Почтовый сервис ещё не подтвердил приём благодарности.');
reset role;

-- Exercise the journal RPCs used by send-gratitude without a mail provider.
set local role service_role;
do $journal$
declare
    result jsonb;
begin
    result := public.reserve_gratitude_send('10000000-0000-4000-8000-000000000004', 8,
        '20000000-0000-4000-8000-000000000004', repeat('b',64));
    perform public.finish_gratitude_send((result ->> 'id')::uuid, 'accepted', 'local-message-4', null);
    result := public.reserve_gratitude_send('10000000-0000-4000-8000-000000000003', 8,
        '20000000-0000-4000-8000-000000000003', repeat('a',64));
    if result ->> 'decision' is distinct from 'send' then
        raise exception 'Expected a pending reservation';
    end if;
end;
$journal$;
reset role;

set local role authenticated;
select release_test.expect_completion_denied(8, '{"sent":true}', 'Почтовый сервис ещё не подтвердил приём благодарности.');
select release_test.require(
    (select status = 'not_started' from public.user_tasks where task_id = 8)
    and not exists (select 1 from public.task_responses where task_id = 8),
    'an accepted send by another user does not count, and denied completion leaves no response'
);
reset role;

-- Rejected and unknown outcomes also fail.
insert into public.gratitude_sends(user_id, task_id, request_id, payload_hash, state, reason)
values (release_test.user_id(5), 8, '20000000-0000-4000-8000-000000000005', repeat('c',64), 'rejected', 'provider');
insert into public.gratitude_sends(user_id, task_id, request_id, payload_hash, state)
values (release_test.user_id(5), 8, '20000000-0000-4000-8000-000000000006', repeat('d',64), 'unknown');
set local request.jwt.claim.sub = '10000000-0000-4000-8000-000000000005';
set local role authenticated;
select release_test.expect_completion_denied(8, '{"sent":true}', 'Почтовый сервис ещё не подтвердил приём благодарности.');
reset role;

set local role service_role;
do $journal$
declare
    result jsonb;
begin
    result := public.reserve_gratitude_send('10000000-0000-4000-8000-000000000004', 8,
        '20000000-0000-4000-8000-000000000004', repeat('b',64));
    if result ->> 'decision' is distinct from 'accepted' then
        raise exception 'Expected accepted journal replay';
    end if;
end;
$journal$;
reset role;

set local request.jwt.claim.sub = '10000000-0000-4000-8000-000000000004';
set local role authenticated;
do $save$
declare
    first_result jsonb;
begin
    first_result := public.save_task_progress(8, '{"sent":true}', true);
    perform release_test.require(first_result ->> 'status' = 'completed', 'accepted gratitude completes');
    perform release_test.require(public.save_task_progress(8, '{"sent":true}', true) = first_result,
        'replaying after acceptance preserves completion');
end;
$save$;
reset role;

set local request.jwt.claim.sub = '10000000-0000-4000-8000-000000000003';
set local role authenticated;
select release_test.expect_completion_denied(22, '{"voted":true}', 'Оцените все видео из активной подборки.');
reset role;

insert into public.advent_video_catalog(task_id, video_id, title, sort_order, is_active)
values (22, 'new-a', 'Active A', 1, true), (22, 'new-b', 'Active B', 2, true), (22, 'old', 'Inactive', 3, false);
insert into public.advent_video_votes (task_id, video_id, user_id, liked)
values (22, 'old', release_test.user_id(3), true), (22, 'new-b', release_test.user_id(4), false);

set local role authenticated;
do $votes$
declare
    result jsonb;
begin
    perform release_test.require(public.save_task_progress(22, '{}', false) ->> 'status' = 'in_progress',
        'video drafts are unchanged');
    perform release_test.require(public.vote_advent_video(22, 'new-a', false) ->> 'complete' = 'false',
        'first active vote does not complete');
    perform release_test.expect_completion_denied(22, '{"voted":true}', 'Оцените все видео из активной подборки.');
    result := public.vote_advent_video(22, 'new-b', true);
    perform release_test.require(result ->> 'complete' = 'true',
        'the vote RPC completes on the last vote without needing an inactive video');
    perform release_test.require((select status = 'completed' from public.user_tasks where task_id = 22),
        'assignment is completed in the same transaction');
    perform release_test.require((public.vote_advent_video(22, 'new-b', false) -> 'votes') = (result -> 'votes'),
        'replaying a vote preserves the saved vote');
end;
$votes$;
reset role;

-- Existing completions from before the guards remain readable, even without evidence.
set local request.jwt.claim.sub = '10000000-0000-4000-8000-000000000001';
set local role authenticated;
select release_test.require(public.save_task_progress(8, '{}', true) ->> 'status' = 'completed'
    and public.save_task_progress(22, '{}', true) ->> 'status' = 'completed',
    'legacy completed assignments remain idempotent'
);
rollback;

select 'PASS: 019 requires accepted mail; 020 requires every active vote; legitimate and legacy paths pass';
