begin;

set local advent_test.now = '2026-12-25 12:00:00+00';

create function release_test.rejected_photo(task_id bigint, answer jsonb, finish boolean, message_fragment text)
returns void language plpgsql as $$
begin
    perform public.save_task_progress(task_id, answer, finish);
    raise exception 'Photo write unexpectedly succeeded';
exception when raise_exception or insufficient_privilege then
    if position(message_fragment in sqlerrm) = 0 then raise; end if;
end;
$$;

-- Ready attachments exist in the fixture for task-07/task-17. Add one pending attachment.
insert into public.attachments(user_id, task_id, status, storage_path, file_name, mime_type, file_size)
values (release_test.user_id(3), 7, 'pending', '3/7-pending', 'pending.png', 'image/png', 100);

do $other_photo$
begin
    perform set_config('advent_test.other_photo', id::text, true)
    from public.attachments where user_id = release_test.user_id(4) and task_id = 7;
end;
$other_photo$;
update public.profiles set role = 'admin' where id in (release_test.user_id(1), release_test.user_id(4));

set local request.jwt.claim.sub = '10000000-0000-4000-8000-000000000003';
set local role authenticated;

do $basic$
declare
    photo uuid;
    pending_photo uuid;
    wrong_task_photo uuid;
    answer jsonb;
begin
    select id into photo from public.attachments where task_id = 7 and status = 'ready';
    select id into pending_photo from public.attachments where task_id = 7 and status = 'pending';
    select id into wrong_task_photo from public.attachments where task_id = 17;

    perform release_test.rejected_photo(7, '{}', true, 'Выберите уровень');
    perform release_test.rejected_photo(7, '{"level":"basic","submitted":"true"}', true, 'Некорректный формат');
    perform release_test.require(
        public.save_task_progress(7, '{"level":"basic"}', false) ->> 'status' = 'in_progress',
        'basic level can be saved as a draft'
    );
    perform release_test.rejected_photo(7, '{"level":"basic"}', true, 'Завершите базовый уровень');
    answer := '{"level":"basic","submitted":true,"submitted_for_review":false}';
    perform release_test.rejected_photo(7, answer, true, 'Загрузите фотографию');
    perform release_test.rejected_photo(7, answer || '{"attachment_id":"invalid"}', true, 'Загрузите фотографию');
    perform release_test.rejected_photo(7, answer || jsonb_build_object('attachment_id', pending_photo), true, 'Загрузите фотографию');
    perform release_test.rejected_photo(7, answer || jsonb_build_object('attachment_id', wrong_task_photo), true, 'Загрузите фотографию');
    perform release_test.rejected_photo(7, answer || jsonb_build_object(
        'attachment_id', current_setting('advent_test.other_photo')), true, 'Загрузите фотографию');
    perform release_test.require((select status = 'in_progress' from public.user_tasks where task_id = 7),
        'failed sport submissions do not complete progress');
    answer := answer || jsonb_build_object('attachment_id', photo);
    perform release_test.require(public.save_task_progress(7, answer, true) ->> 'status' = 'completed',
        'valid basic sport ends immediately');
end;
$basic$;

do $recreate_photo$
declare
    photo uuid;
    answer jsonb;
begin
    select id into photo from public.attachments where task_id = 17;
    perform release_test.rejected_photo(17, '{}', true, 'Отправьте фотографию');
    answer := jsonb_build_object('submitted_for_review', true, 'attachment_id', photo);
    perform release_test.rejected_photo(17, answer, false, 'Выберите кадр');
    perform release_test.rejected_photo(17, answer || '{"reference_id":"photo-25"}', false, 'Выберите кадр');
    perform release_test.rejected_photo(17, answer || '{"reference_id":"photo-24","attachment_id":null}', false,
        'Загрузите фотографию');
    answer := answer || '{"reference_id":"photo-24"}';
    perform release_test.rejected_photo(17, answer, true, 'ожидает проверки');
    perform release_test.require(public.save_task_progress(17, answer, false) ->> 'status' = 'in_progress',
        'valid task-17 photo submission is pending');
    perform release_test.rejected_photo(17, answer, true, 'ожидает проверки');
    perform release_test.rejected_photo(17, answer || '{"reference_id":"photo-23"}', false, 'уже зафиксирован');
    perform release_test.require((select completed_at is null from public.task_responses where task_id = 17),
        'participant does not complete a reviewed photo');
end;
$recreate_photo$;

set local request.jwt.claim.sub = '10000000-0000-4000-8000-000000000004';
do $advanced$
declare
    answer jsonb;
begin
    perform release_test.require(public.is_admin(), 'authenticated administrator role set for test');
    answer := jsonb_build_object('level', 'advanced', 'submitted', true, 'submitted_for_review', true,
        'attachment_id', (select id from public.attachments where task_id = 7));
    perform release_test.require(public.save_task_progress(7, answer, false) ->> 'status' = 'in_progress',
        'advanced level awaits review');
    perform release_test.rejected_photo(7, answer, true, 'ожидает проверки');
end;
$advanced$;

set local request.jwt.claim.sub = '10000000-0000-4000-8000-000000000005';
do $team$
declare
    answer jsonb;
begin
    answer := jsonb_build_object('level', 'team', 'submitted', true, 'submitted_for_review', true,
        'attachment_id', (select id from public.attachments where task_id = 7));
    perform release_test.rejected_photo(7, answer, false, 'командную позу');
    perform release_test.rejected_photo(7, answer || '{"team_pose":"05"}', false, 'командную позу');
    answer := answer || '{"team_pose":"03"}';
    perform release_test.require(public.save_task_progress(7, answer, false) ->> 'status' = 'in_progress',
        'valid team submission is pending');
    perform release_test.rejected_photo(7, answer, true, 'ожидает проверки');
end;
$team$;

set local request.jwt.claim.sub = '10000000-0000-4000-8000-000000000001';
select public.admin_update_task_answer(7, '{"text":"legacy text edit"}');
select release_test.require(
    (select response ->> 'text' = 'legacy text edit' and response ->> 'fixture' = 'true'
     from public.task_responses where task_id = 7),
    'legacy completed response still accepts admin text-only edits'
);

reset role;
reset request.jwt.claim.sub;

-- The supplied schema has no moderation RPC. A direct operator session can approve only valid, already pending responses.
update public.task_responses set completed_at = now()
where user_id = release_test.user_id(3) and task_id = 17;
update public.user_tasks set status = 'completed', completed_at = now()
where user_id = release_test.user_id(3) and task_id = 17;
select release_test.require((select completed_at is not null from public.task_responses
    where user_id = release_test.user_id(3) and task_id = 17), 'direct operator approval');
rollback;
select 'PASS: photo submissions, malicious inputs denied, review separation, legacy edits, direct operator approval';
