#!/usr/bin/env bash
# Disposable PostgreSQL 17. No network, published ports, production keys or real mail.
set -euo pipefail
cd "$(dirname "$0")/../../.."

release=ops/advent-2026
migrations=supabase/migrations
migration_016="$migrations/016_block_legacy_future_letter_save.sql"
migration_017="$migrations/017_advent_december_2026.sql"
migration_018="$migrations/018_validate_advent_photo_submission.sql"
migration_019="$migrations/019_require_gratitude_send_for_completion.sql"
migration_020="$migrations/020_require_video_votes_for_completion.sql"
logs=$(mktemp -d)
cleanup() {
    if [[ -n ${container_id:-} ]]; then
        docker rm --force --volumes "$container_id" >/dev/null
    fi
    rm -rf "$logs"
}
trap cleanup EXIT

container_id=$(docker run --detach --network none --tmpfs /var/lib/postgresql/data \
    --env POSTGRES_HOST_AUTH_METHOD=trust postgres:17-alpine)
sql() {
    docker exec -i "$container_id" psql -X -qAt -v ON_ERROR_STOP=1 -U postgres "$@"
}
for attempt in {1..60}; do
    if docker exec "$container_id" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1; then break; fi
    sleep 0.25
done
sql -c 'show server_version'

{
    cat "$release/tests/model-setup.sql" "$release/tests/model-schema.sql"
    cat "$migrations/004_seed_tasks.sql"
    printf '\n'
    cat tests/sql/production-{save-task-progress,submit-future-letter}.sql
    cat "$migrations"/{006_advent_video_voting,007_read_video_completion,015_future_letter_delivery}.sql
    cat "$release/tests/production-rpcs.sql" "$release/tests/model-data.sql"
} | sql

sql < "$release/export-calendar-dates.sql" > "$logs/october-calendar.sql"

{
    cat <<'SQL'
create temporary table before_tasks as table public.tasks;
create temporary table before_assignments as table public.user_tasks;
create temporary table before_responses as table public.task_responses;
create temporary table before_attachments as table public.attachments;
create temporary table before_letters as table public.future_letters;
create temporary table before_rpcs as
select p.oid, proowner, proacl, proconfig, prosecdef, proargnames, pg_get_functiondef(p.oid) as definition
from pg_proc p where p.oid in (
    'public.save_task_progress(bigint,jsonb,boolean)'::regprocedure,
    'public.submit_future_letter(text)'::regprocedure,
    'public.initialize_user_calendar()'::regprocedure,
    'public.prepare_advent_calendar()'::regprocedure,
    'public.assert_advent_video_access(bigint)'::regprocedure,
    'public.guard_sport_submission()'::regprocedure
);
create temporary table before_rls as
select c.oid, relowner, relrowsecurity, relforcerowsecurity, relacl from pg_class c
where relnamespace = 'public'::regnamespace and relkind = 'r';
create temporary table before_policies as select * from pg_policies where schemaname = 'public';
create temporary table before_trigger as
select pg_get_triggerdef(oid) as definition from pg_trigger
where tgrelid = 'public.task_responses'::regclass and tgname = 'guard_sport_submission';
SQL
    cat "$migration_017" "$migration_018" "$migration_016"
    cat "$release/tests/calendar-and-letters.sql" "$release/tests/photos.sql"
    cat <<'SQL'
select release_test.require(
    (select count(*) = 6 from pg_proc p join pg_temp.before_rpcs b on p.oid = b.oid
     where p.proowner = b.proowner and p.proacl is not distinct from b.proacl
       and p.proconfig is not distinct from b.proconfig and p.prosecdef = b.prosecdef
       and p.proargnames is not distinct from b.proargnames),
    'RPC ownership, ACLs, search_path and arguments unchanged'
);
select release_test.require(
    (select b.definition = pg_get_functiondef(b.oid) from pg_temp.before_rpcs b
     where b.oid = 'public.submit_future_letter(text)'::regprocedure),
    'submit_future_letter definition preserved'
);
select release_test.require(
    not exists (select c.oid, relowner, relrowsecurity, relforcerowsecurity, relacl from pg_class c
                where relnamespace = 'public'::regnamespace and relkind = 'r'
                except select * from pg_temp.before_rls)
    and not exists (select * from pg_policies where schemaname = 'public' except select * from pg_temp.before_policies)
    and not exists (select * from pg_temp.before_policies
                    except select * from pg_policies where schemaname = 'public'),
    'all public relation grants, RLS and policies unchanged'
);
SQL
    cat "$release/rollback-018.sql"
    cat <<'SQL'
select release_test.require(
    (select b.definition = pg_get_functiondef(b.oid) from pg_temp.before_rpcs b
     where b.oid = 'public.guard_sport_submission()'::regprocedure)
    and (select definition = pg_get_triggerdef(t.oid) from pg_temp.before_trigger
         cross join pg_trigger t where t.tgrelid = 'public.task_responses'::regclass and t.tgname = 'guard_sport_submission')
    and (select prosrc like '%submit_future_letter%' from pg_proc
         where oid = 'public.save_task_progress(bigint,jsonb,boolean)'::regprocedure),
    '018 rollback only restores the reviewed photo guard'
);
SQL
    cat "$migration_018" "$release/rollback-016.sql"
    cat <<'SQL'
select release_test.require(
    (select definition = pg_get_functiondef(oid) from pg_temp.before_rpcs
     where oid = 'public.save_task_progress(bigint,jsonb,boolean)'::regprocedure)
    and (select count(*) = 1 from public.future_letters)
    and not exists (select 1 from public.user_tasks where available_date < date '2026-12-01'),
    '016 rollback restores the body without touching December or queued letters'
);
SQL
    cat "$migration_016" "$logs/october-calendar.sql" "$release/rollback-017.sql"
    cat <<'SQL'
select release_test.require(
    (select count(*) = 3 from pg_temp.before_rpcs
     where oid in ('public.prepare_advent_calendar()'::regprocedure,
                   'public.initialize_user_calendar()'::regprocedure,
                   'public.assert_advent_video_access(bigint)'::regprocedure)
       and definition = pg_get_functiondef(oid))
    and not exists (select id, available_date from public.user_tasks where user_id <> release_test.user_id(8)
                    except select id, available_date from pg_temp.before_assignments)
    and (select count(*) = 25 and bool_and(available_date = date '2026-10-01'
                         + (coalesce(calendar_position, position) - 1))
         from public.user_tasks where user_id = release_test.user_id(8))
    and (select count(*) = 45 from public.task_responses)
    and (select count(*) = 1 from public.future_letters),
    '017 rollback restores exact previous dates, keeps post-release assignments and preserves data'
);
select 'PASS: 016, 017 and 018 rollback independently; RLS and grants unchanged';
SQL
    cat "$migration_017"
} | sql

expect_migration_failure() {
    local file=$1 message=$2
    if sql < "$file" > "$logs/drift.log" 2>&1; then
        echo "Migration unexpectedly accepted $file" >&2
        return 1
    fi
    rg -q "$message" "$logs/drift.log"
}
expect_migration_failure "$migration_016" 'differs from reviewed production source'
expect_migration_failure "$migration_017" 'differs from the reviewed November 29 definition'
expect_migration_failure "$migration_018" 'differs from the reviewed November 29 definition'
echo 'PASS: all three migrations refuse source drift'

run_parallel_calendar_calls() {
    local user=$1 first_call=$2 second_call=$3
    local first second waited_for_lock=false
    (
        sql <<SQL
begin;
set local request.jwt.claim.sub = '$user';
set local role authenticated;
select public.$first_call();
\echo LOCK_HELD
select pg_sleep(3);
commit;
SQL
    ) > "$logs/first.log" 2>&1 &
    first=$!
    for attempt in {1..100}; do
        if rg -q '^LOCK_HELD$' "$logs/first.log"; then break; fi
        kill -0 "$first" 2>/dev/null || { cat "$logs/first.log"; return 1; }
        sleep 0.05
    done
    rg -q '^LOCK_HELD$' "$logs/first.log"

    (
        sql <<SQL
set application_name = 'advent-test-concurrent-calendar';
set request.jwt.claim.sub = '$user';
set role authenticated;
select public.$second_call();
SQL
    ) > "$logs/second.log" 2>&1 &
    second=$!
    for attempt in {1..25}; do
        if [[ $(sql -c "select count(*) from pg_stat_activity
            where application_name = 'advent-test-concurrent-calendar' and wait_event = 'advisory'") == 1 ]]; then
            waited_for_lock=true
            break
        fi
        sleep 0.05
    done
    wait "$first" || { cat "$logs/first.log"; return 1; }
    wait "$second" || { cat "$logs/second.log"; return 1; }
    [[ $waited_for_lock == true ]] || { echo 'Expected concurrent call to wait on advisory lock' >&2; return 1; }
}

sql -c "insert into auth.users values (release_test.user_id(9), 'local-9@example.test', now())"
run_parallel_calendar_calls '10000000-0000-4000-8000-000000000007' prepare_advent_calendar prepare_advent_calendar
run_parallel_calendar_calls '10000000-0000-4000-8000-000000000009' initialize_user_calendar prepare_advent_calendar

sql <<'SQL'
select release_test.require(
    (select count(*) = 25 and count(distinct coalesce(calendar_position, position)) = 25
        and bool_and(available_date = date '2099-01-01')
        and count(*) filter (where (task_id, coalesce(calendar_position, position)) in
                ((4,3), (3,4), (15,10), (10,15))) = 4
     from public.user_tasks where user_id = release_test.user_id(7)),
    'concurrent prepare preserves blocked windows and completes all swaps'
);
select release_test.require(
    (select count(*) = 25 and count(distinct coalesce(calendar_position, position)) = 25
        and bool_and(available_date = date '2026-12-01' + (coalesce(calendar_position, position) - 1))
        and count(*) filter (where (task_id, coalesce(calendar_position, position)) in
                ((4,3), (3,4), (15,10), (10,15))) = 4
     from public.user_tasks where user_id = release_test.user_id(9)),
    'concurrent initialize and prepare create a single new calendar'
);
create temporary table before_retry as table public.user_tasks;
set request.jwt.claim.sub = '10000000-0000-4000-8000-000000000007';
set role authenticated;
select public.prepare_advent_calendar();
reset role;
select release_test.require(not exists (select * from public.user_tasks except select * from pg_temp.before_retry)
    and not exists (select * from pg_temp.before_retry except select * from public.user_tasks),
    'repeated prepare leaves blocked assignments unchanged');
select 'PASS: simultaneous calls wait on one advisory lock and preserve regular and blocked calendars';
SQL

sql < "$release/verify-release.sql" > "$logs/verify.log"
sql < "$release/production-context.sql" > "$logs/context.log"
sql < "$release/check-photo-moderation.sql" > "$logs/photo-moderation-no-cron.log"
rg -q 'No cron.job relation' "$logs/photo-moderation-no-cron.log"
sql <<'SQL'
create schema cron;
create table cron.job (jobid integer, jobname text, schedule text, active boolean, username text, command text);
insert into cron.job values (1, 'test-job', '* * * * *', true, 'postgres', 'select net.http_post(); -- fixture command');
SQL
sql < "$release/check-photo-moderation.sql" > "$logs/photo-moderation-cron.log"
rg -q '^1\|test-job\|' "$logs/photo-moderation-cron.log"
if rg -q 'fixture command' "$logs/photo-moderation-cron.log"; then
    echo 'Cron audit printed the command body' >&2
    exit 1
fi

sql < "$release/audit-specialized.sql" > "$logs/audit-no-journal.log"
expect_migration_failure "$migration_019" 'Install and verify the gratitude send journal'
sql < "$migration_020"
sql < "$migrations/013_gratitude_send_journal.sql"
sql -c 'grant execute on function public.finish_gratitude_send(uuid,text,text,text) to authenticated'
expect_migration_failure "$migration_019" 'Client roles must not be able to record gratitude send outcomes'
sql -c 'revoke execute on function public.finish_gratitude_send(uuid,text,text,text) from authenticated'
sql < "$migration_019"
sql < "$release/tests/specialized-completion.sql"
sql < "$release/audit-specialized.sql" > "$logs/audit-with-journal.log"

sql < "$release/rollback-019.sql"
sql -c "select release_test.require(to_regprocedure('public.require_gratitude_send_for_completion()') is null
    and to_regprocedure('public.require_video_votes_for_completion()') is not null, '019 rollback is independent')"
sql < "$migration_019"
sql < "$release/rollback-020.sql"
sql -c "select release_test.require(to_regprocedure('public.require_video_votes_for_completion()') is null
    and to_regprocedure('public.require_gratitude_send_for_completion()') is not null, '020 rollback is independent')"
sql -c 'grant update (liked) on public.advent_video_votes to authenticated'
expect_migration_failure "$migration_020" 'Client roles must not be able to write the video catalog or votes directly'
sql -c 'revoke update (liked) on public.advent_video_votes from authenticated'
sql < "$migration_020"
sql -c "select release_test.require(
    not exists (select 1 from pg_proc p cross join (values ('anon'), ('authenticated')) as client(role_name)
     where p.oid in ('public.require_gratitude_send_for_completion()'::regprocedure,
                     'public.require_video_votes_for_completion()'::regprocedure)
       and has_function_privilege(client.role_name, p.oid, 'EXECUTE')),
    'new trigger functions have no client execute grants')"
sql < "$release/verify-release.sql" > "$logs/verify-specialized.log"
echo 'PASS: 019 and 020 preconditions and independent rollbacks; read-only SQL and Cron inventory'
