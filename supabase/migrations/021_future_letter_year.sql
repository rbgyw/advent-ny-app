begin;

-- Keep the same Moscow wall time on the next anniversary, including leap years.
create function public.future_letter_due_at(submitted_at timestamptz)
returns timestamptz language sql stable strict set search_path = '' as $$
    select ((submitted_at at time zone 'Europe/Moscow') + interval '1 year') at time zone 'Europe/Moscow'
$$;
revoke all on function public.future_letter_due_at(timestamptz) from public, anon, authenticated;

-- Keep the installed RPC's privileges, replay handling and atomic response write.
-- Match the reviewed tests/sql/production-submit-future-letter.sql snapshot.
do $migration$
declare
    definition text;
begin
    select replace(pg_catalog.pg_get_functiondef(oid), chr(13), '')
    into definition
    from pg_catalog.pg_proc
    where oid = to_regprocedure('public.submit_future_letter(text)')
      and prosecdef and prorettype = 'jsonb'::regtype and not proretset
      and proargnames = array['p_body']::text[]
      and md5(replace(prosrc, chr(13), '')) = '24e3ad5d08033377856c2d56f62f59e6';

    if definition is null then
        raise exception 'submit_future_letter differs from reviewed production source; stop and compare';
    end if;
    definition := replace(definition, $delay$    -- Тестовая задержка отправки
    v_delay interval := interval '15 minutes';
$delay$, '');
    execute replace(definition, 'v_due_at := v_now + v_delay;',
        'v_due_at := public.future_letter_due_at(v_now);');
end $migration$;

alter table public.future_letters
    alter column due_at set default public.future_letter_due_at(now()),
    alter column next_attempt_at set default public.future_letter_due_at(now());

-- Only reschedule untouched task-16 letters still on the old test timer.
-- Never requeue a sent, claimed, failed or previously attempted delivery.
with rescheduled as (
    update public.future_letters l
    set due_at = public.future_letter_due_at(l.created_at),
        next_attempt_at = public.future_letter_due_at(l.created_at),
        updated_at = now()
    from public.tasks t
    where t.id = l.task_id and t.slug = 'task-16'
      and l.status = 'pending' and l.attempts = 0 and not l.delivery_uncertain
      and l.claim_token is null and l.send_started_at is null and l.sent_at is null
      and l.due_at = l.created_at + interval '15 minutes' and l.next_attempt_at = l.due_at
    returning l.id, l.task_id, l.user_id, l.due_at
)
update public.task_responses r
set response = jsonb_set(r.response, '{deliver_on}', to_jsonb(l.due_at)), updated_at = now()
from rescheduled l
where r.task_id = l.task_id and r.user_id = l.user_id and r.response->>'letter_id' = l.id::text;

-- A private snapshot survives queue cleanup, but not account deletion.
create schema future_letter_archive;
revoke all on schema future_letter_archive from public, anon, authenticated, service_role;
create table future_letter_archive.responses (
    letter_id uuid primary key,
    user_id uuid not null references auth.users(id) on delete cascade,
    recipient_email text not null,
    body text not null,
    created_at timestamptz not null,
    due_at timestamptz not null
);
alter table future_letter_archive.responses enable row level security;
revoke all on future_letter_archive.responses from public, anon, authenticated, service_role;

create function future_letter_archive.capture_response()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
    insert into future_letter_archive.responses (letter_id, user_id, recipient_email, body, created_at, due_at)
    values (new.id, new.user_id, new.recipient_email, new.body, new.created_at, new.due_at);
    return new;
end $$;
revoke all on function future_letter_archive.capture_response() from public, anon, authenticated, service_role;
create trigger archive_future_letter after insert on public.future_letters
    for each row execute function future_letter_archive.capture_response();

insert into future_letter_archive.responses (letter_id, user_id, recipient_email, body, created_at, due_at)
select id, user_id, recipient_email, body, created_at, due_at from public.future_letters;

commit;
