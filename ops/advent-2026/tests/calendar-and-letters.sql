-- After applying the local calendar fragments and repository 016.
select release_test.require((select count(*) = 7 from auth.users), '7 users');
select release_test.require((select count(*) = 7 from public.profiles), '7 profiles');
select release_test.require((select count(*) = 175 from public.user_tasks), '175 assignments');
select release_test.require((select count(*) = 45 from public.task_responses), '45 responses');
select release_test.require((select count(*) = 10 from public.attachments), '10 attachments');
select release_test.require((select count(*) = 1 from public.future_letters), '1 letter');
select release_test.require(
    (select count(*) filter (where status = 'completed') = 40
        and count(*) filter (where status = 'in_progress') = 5
        and count(*) filter (where status = 'not_started') = 130 from public.user_tasks),
    'status counts');
select release_test.require(not exists (
    select id, slug, fixed_date - date '2026-12-01' from public.tasks
    except select id, slug, fixed_date - date '2026-10-01' from pg_temp.before_tasks
), 'task IDs and base day unchanged');
select release_test.require(not exists (
    select to_jsonb(ut) - 'available_date' from public.user_tasks ut
    except select to_jsonb(ut) - 'available_date' from pg_temp.before_assignments ut
), 'all non-date assignment fields unchanged');
select release_test.require(not exists (
    select * from public.task_responses except select * from pg_temp.before_responses
) and not exists (
    select * from public.attachments except select * from pg_temp.before_attachments
) and not exists (
    select * from public.future_letters except select * from pg_temp.before_letters
), 'response, attachment and letter content unchanged');
select release_test.require((select count(*) = 50 from public.user_tasks where available_date = date '2099-01-01')
    and not exists (
        select id from pg_temp.before_assignments where available_date = date '2099-01-01'
        except select id from public.user_tasks where available_date = date '2099-01-01'
    ), 'both blocked calendars remain blocked');
select release_test.require(not exists (
    select 1 from public.user_tasks where available_date <> date '2099-01-01'
    and available_date <> date '2026-12-01' + (coalesce(calendar_position, position) - 1)
), 'effective December dates');
select release_test.require((select count(*) = 2 from public.user_tasks
   where user_id = release_test.user_id(1) and calendar_position is null
     and (task_id, position) in ((10,15), (15,10))), 'physical swap retained');

begin;
-- Changing availability of a task must not stop preparation of a complete calendar.
update public.tasks set is_active = false where id = 25;
set local request.jwt.claim.sub = '10000000-0000-4000-8000-000000000001';
set local role authenticated;
select release_test.require(public.initialize_user_calendar() = 25, 'idempotent physical-swap initializer');
select public.prepare_advent_calendar();
reset role;
select release_test.require(not exists (
    select to_jsonb(ut) - 'available_date' from public.user_tasks ut
    except select to_jsonb(ut) - 'available_date' from pg_temp.before_assignments ut
), 'both entry points preserve existing IDs, effective order and progress');
rollback;

insert into auth.users values (release_test.user_id(8), 'local-8@example.test', now());
insert into public.profiles (id) values (release_test.user_id(8));
set request.jwt.claim.sub = '10000000-0000-4000-8000-000000000008';
set role authenticated;
select release_test.require(public.initialize_user_calendar() = 25, 'new user gets 25 assignments');
select public.prepare_advent_calendar();
select release_test.require(
    (select count(*) = 25 and count(distinct coalesce(calendar_position, position)) = 25
        and bool_and(available_date = date '2026-12-01' + (coalesce(calendar_position, position) - 1))
        and count(*) filter (where (task_id, coalesce(calendar_position, position)) in
            ((4,3), (3,4), (15,10), (10,15))) = 4
     from public.user_tasks where user_id = release_test.user_id(8)),
    'fresh calendar has the exact December dates in display order'
);
reset role;
reset request.jwt.claim.sub;

begin;
set local timezone = 'America/Los_Angeles';
insert into public.advent_video_catalog(task_id, video_id, title, sort_order)
values (22, 'video-a', 'Local video A', 1), (22, 'video-b', 'Local video B', 2);
set local request.jwt.claim.sub = '10000000-0000-4000-8000-000000000008';
set local role authenticated;

do $boundaries$
declare
    boundary record;
begin
    for boundary in
        select * from (values
            ('2026-11-30 20:59:59.999999+00', 0),
            ('2026-11-30 21:00:00+00', 1),
            ('2026-12-01 20:59:59.999999+00', 1),
            ('2026-12-01 21:00:00+00', 2),
            ('2026-12-02 21:00:00+00', 3),
            ('2026-12-03 21:00:00+00', 4),
            ('2026-12-09 21:00:00+00', 10),
            ('2026-12-14 21:00:00+00', 15),
            ('2026-12-24 21:00:00+00', 25)
        ) as cutoff(at_utc, open_windows)
    loop
        perform set_config('advent_test.now', boundary.at_utc, true);
        perform release_test.require(
            (select count(*) = boundary.open_windows from public.tasks),
            'RLS at UTC cutoff ' || boundary.at_utc
        );
        if boundary.open_windows = 1 then
            perform release_test.require(
                (select array_agg(id) = array[1]::bigint[] from public.tasks),
                'only first task visible at Moscow midnight'
            );
        end if;
    end loop;

    perform set_config('advent_test.now', '2026-12-21 20:59:59.999999+00', true);
    begin
        perform public.get_advent_video_state(22);
        raise exception 'Video window opened early';
    exception when insufficient_privilege then null;
    end;
    perform set_config('advent_test.now', '2026-12-21 21:00:00+00', true);
    perform release_test.require(public.get_advent_video_state(22) is not null, 'video opens at Moscow midnight');
    perform release_test.require(
        public.vote_advent_video(22, 'video-a', true) ->> 'complete' = 'false',
        'specialized vote RPC stays open after the first vote');
    perform release_test.require(
        public.vote_advent_video(22, 'video-b', false) ->> 'complete' = 'true',
        'specialized vote RPC still completes after the final vote');
end;
$boundaries$;

set local advent_test.now = '2026-12-31 00:00:00+00';
set local request.jwt.claim.sub = '10000000-0000-4000-8000-000000000006';
select release_test.require(not exists (select 1 from public.tasks), 'blocked user cannot read December tasks');
set local request.jwt.claim.sub = '10000000-0000-4000-8000-000000000003';

select release_test.require(not exists (select 1 from public.profiles where id = release_test.user_id(1))
    and not exists (select 1 from public.user_tasks where user_id = release_test.user_id(1))
    and not exists (select 1 from public.task_responses where user_id = release_test.user_id(1))
    and not exists (select 1 from public.attachments where user_id = release_test.user_id(1)), 'cross-user reads');

do $rls$
begin
    begin
        update public.task_responses set response = '{}' where user_id = release_test.user_id(1);
        raise exception 'Expected response update denial';
    exception when insufficient_privilege then null;
    end;
    begin
        insert into public.task_responses(user_id, task_id, response) values (release_test.user_id(1), 16, '{}');
        raise exception 'Expected response insert denial';
    exception when insufficient_privilege then null;
    end;
    begin
        update public.user_tasks set status = 'completed' where user_id = release_test.user_id(1);
        raise exception 'Expected assignment update denial';
    exception when insufficient_privilege then null;
    end;
    begin
        update public.attachments set status = 'failed' where user_id = release_test.user_id(1);
        raise exception 'Expected attachment update denial';
    exception when insufficient_privilege then null;
    end;
    begin
        perform 1 from public.future_letters;
        raise exception 'Expected queue read denial';
    exception when insufficient_privilege then null;
    end;
end;
$rls$;

do $letter$
declare
    submitted jsonb;
    retried jsonb;
    stage boolean;
begin
    foreach stage in array array[false, true] loop
        begin
            perform public.save_task_progress(16, '{}'::jsonb, stage);
            raise exception 'Expected task-16 RPC restriction';
        exception when raise_exception then
            if sqlerrm <> 'Future letter task must be completed using submit_future_letter' then raise; end if;
        end;
    end loop;
    perform release_test.require(
        (select status = 'not_started' from public.user_tasks where task_id = 16)
        and not exists (select 1 from public.task_responses where task_id = 16),
        'generic RPC creates no letter progress');
    submitted := public.submit_future_letter('local test letter');
    retried := public.submit_future_letter('retry content');
    perform release_test.require(submitted ->> 'status' = 'completed'
        and (submitted ->> 'already_submitted')::boolean = false
        and (retried ->> 'already_submitted')::boolean = true
        and submitted ->> 'letter_id' = retried ->> 'letter_id'
        and (submitted ->> 'due_at')::timestamptz - (submitted ->> 'completed_at')::timestamptz = interval '15 minutes',
        'specialized letter completion, retry and queue delay');
end;
$letter$;

reset role;
select release_test.require((select count(*) = 1 and bool_and(body = 'local test letter')
    from public.future_letters where user_id = release_test.user_id(3) and task_id = 16),
    'only one new queued row');
rollback;

select 'PASS: existing and new calendars, exact Moscow RLS and video boundaries, scoped RLS, task-16 RPC' as result;
