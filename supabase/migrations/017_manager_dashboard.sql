begin;

create schema admin_dashboard;
revoke all on schema admin_dashboard from public, anon, authenticated;

create table public.admin_users (
    user_id uuid primary key references auth.users(id) on delete cascade,
    role text not null check (role in ('admin', 'manager')),
    updated_at timestamptz not null default now()
);
create table public.admin_material_selections (
    material_id uuid primary key references public.task_responses(id) on delete cascade,
    selected boolean not null,
    changed_by uuid not null,
    changed_at timestamptz not null default now()
);
create table public.admin_action_log (
    id bigint generated always as identity primary key,
    actor_id uuid,
    action text not null check (action in ('approve_team', 'select_material', 'request_export', 'grant_role', 'revoke_role')),
    task_id bigint,
    material_id uuid,
    happened_at timestamptz not null default now(),
    result text not null check (result in ('applied', 'authorized')),
    metadata jsonb not null default '{}'::jsonb
);

alter table public.admin_users enable row level security;
alter table public.admin_material_selections enable row level security;
alter table public.admin_action_log enable row level security;
revoke all on public.admin_users, public.admin_material_selections, public.admin_action_log
    from public, anon, authenticated, service_role;
revoke all on sequence public.admin_action_log_id_seq from public, anon, authenticated, service_role;
create unique index admin_action_one_approval on public.admin_action_log (material_id) where action = 'approve_team';
create index admin_action_by_task on public.admin_action_log (task_id, id desc);
create index admin_ready_attachments_by_task_user on public.attachments (task_id, user_id) where status = 'ready';
create index admin_completed_assignments_by_task on public.user_tasks (task_id) where status = 'completed';

-- Match the persisted slug, even when production identity sequences differ from a fresh seed.
create view admin_dashboard.tasks as
select t.id, t.slug, t.title, days.day, days.mandatory
from public.tasks t
join (values ('task-03', 4, false), ('task-07', 7, true), ('task-12', 12, false), ('task-17', 17, true))
    as days(slug, day, mandatory) using (slug);

create function admin_dashboard.require_role(p_admin_only boolean default false)
returns text language plpgsql stable security definer set search_path = '' as $$
declare
    caller_role text;
begin
    select role into caller_role from public.admin_users where user_id = auth.uid();
    if caller_role is null or (p_admin_only and caller_role <> 'admin') then
        raise exception 'Administrative access required' using errcode = '42501';
    end if;
    return caller_role;
end;
$$;

create function admin_dashboard.require_task(p_task_id bigint)
returns void language plpgsql stable set search_path = '' as $$
begin
    if not exists (select 1 from admin_dashboard.tasks where id = p_task_id) then
        raise exception 'Task is outside the administrative allowlist' using errcode = '22023';
    end if;
end;
$$;

create function public.admin_session()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
    caller_role text := admin_dashboard.require_role();
begin
    return (select jsonb_build_object('id', id, 'email', email, 'role', caller_role)
        from auth.users where id = auth.uid());
end;
$$;

create function public.admin_list_tasks()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
    perform admin_dashboard.require_role();
    return (select coalesce(jsonb_agg(to_jsonb(t) order by t.day), '[]'::jsonb) from admin_dashboard.tasks t);
end;
$$;

-- The original response timestamp tracks ordinary updates. Preserve the first sport submission
-- separately for new rows, with the existing timestamps as a compatibility fallback.
alter table public.task_responses add column sport_submitted_at timestamptz;

create function admin_dashboard.is_submitted(p_response jsonb)
returns boolean language sql immutable set search_path = '' as $$
    select (p_response -> 'submitted_for_review') is not distinct from 'true'::jsonb
        or (p_response -> 'submitted') is not distinct from 'true'::jsonb;
$$;

create function admin_dashboard.record_sport_submission()
returns trigger language plpgsql set search_path = '' as $$
begin
    if not exists (select 1 from admin_dashboard.tasks where id = new.task_id and slug = 'task-07') then
        new.sport_submitted_at := null;
    elsif tg_op = 'UPDATE' and old.sport_submitted_at is not null then
        new.sport_submitted_at := old.sport_submitted_at;
    elsif not admin_dashboard.is_submitted(new.response) then
        new.sport_submitted_at := null;
    elsif tg_op = 'UPDATE' and admin_dashboard.is_submitted(old.response) then
        new.sport_submitted_at := coalesce(old.completed_at, old.updated_at);
    else
        new.sport_submitted_at := statement_timestamp();
    end if;
    return new;
end;
$$;

-- SECURITY DEFINER lets the normal owner/RLS path reach the private helper.
alter function admin_dashboard.record_sport_submission() security definer;
create trigger admin_sport_submission_time before insert or update on public.task_responses
    for each row when (new.response ? 'level' or new.sport_submitted_at is not null)
    execute function admin_dashboard.record_sport_submission();

create view admin_dashboard.submissions as
select r.id, r.user_id, r.task_id, t.slug, t.day, t.title, a.available_date,
    case when a.status = 'completed' then 'completed' else a.status::text end as status,
    a.completed_at, r.completed_at as response_completed_at,
    case when t.slug = 'task-07' then coalesce(r.sport_submitted_at, r.completed_at, r.updated_at)
         else coalesce(r.completed_at, r.updated_at) end as submitted_at,
    case t.slug
        when 'task-03' then jsonb_build_object('text', r.response -> 'text', 'author', r.response -> 'author')
        when 'task-07' then jsonb_build_object('text', r.response -> 'text', 'level', r.response -> 'level',
            'team_pose', r.response -> 'team_pose')
        when 'task-12' then jsonb_build_object('title', r.response -> 'title', 'reason', r.response -> 'reason')
        when 'task-17' then jsonb_build_object('reference_id', r.response -> 'reference_id', 'text', r.response -> 'text')
    end as answer,
    case when t.slug = 'task-07' then r.response ->> 'level' end as level,
    case when t.slug in ('task-07', 'task-17') then r.response ->> 'attachment_id' end as photo_id
from public.task_responses r
join public.user_tasks a using (user_id, task_id)
join admin_dashboard.tasks t on t.id = r.task_id
where a.available_date <= (statement_timestamp() at time zone 'Europe/Moscow')::date
    and case t.slug
        when 'task-03' then (a.status = 'completed' or r.completed_at is not null)
            and nullif(btrim(r.response ->> 'text'), '') is not null
        when 'task-12' then (a.status = 'completed' or r.completed_at is not null)
            and nullif(btrim(r.response ->> 'title'), '') is not null
        else admin_dashboard.is_submitted(r.response) or
            (a.status = 'completed' and r.response ? 'attachment_id')
    end;

-- Memories historically store photos by task/user. Sport and the photo repeat
-- explicitly identify the submitted file, so other uploads remain private.
create view admin_dashboard.photos as
select a.id, a.task_id, a.user_id, a.storage_path, a.file_name, a.mime_type, a.file_size, s.id as material_id
from admin_dashboard.submissions s
join public.attachments a using (task_id, user_id)
where a.status = 'ready' and a.mime_type in ('image/jpeg', 'image/png', 'image/webp')
    and (s.slug = 'task-03' or (s.slug in ('task-07', 'task-17') and a.id::text = s.photo_id));

create view admin_dashboard.materials as
select s.id, s.user_id, s.task_id, s.slug, s.day, s.title, s.available_date, s.status, s.completed_at,
    s.submitted_at, s.answer, s.level,
    left(coalesce(nullif(btrim(u.raw_user_meta_data ->> 'full_name'), ''),
        nullif(btrim(s.answer ->> 'author'), ''), ''), 250) as full_name,
    coalesce(u.email, p.email, '') as email,
    coalesce(selection.selected, false) as selected,
    approval.happened_at as approved_at,
    coalesce(approver.email, approval.actor_id::text) as approved_by,
    case when s.level = 'advanced' then s.submitted_at + interval '24 hours' end as auto_complete_at,
    case
        when approval.id is not null then 'approved'
        when s.status = 'completed' then 'completed'
        when s.level = 'team' then 'manual_pending'
        when s.level = 'advanced' and s.submitted_at + interval '24 hours' <= statement_timestamp() then 'auto_due'
        when s.level = 'advanced' then 'auto_pending'
        when s.slug = 'task-17' then 'photo_pending'
        else 'received'
    end as review,
    coalesce(photos.files, '[]'::jsonb) as attachments
from admin_dashboard.submissions s
join auth.users u on u.id = s.user_id
left join public.profiles p on p.id = s.user_id
left join public.admin_material_selections selection on selection.material_id = s.id
left join public.admin_action_log approval on approval.material_id = s.id and approval.action = 'approve_team'
left join auth.users approver on approver.id = approval.actor_id
left join (
    select material_id, jsonb_agg(jsonb_build_object('id', id, 'name', file_name, 'mime', mime_type,
        'size', file_size) order by id) as files
    from admin_dashboard.photos group by material_id
) photos on photos.material_id = s.id;

create function public.admin_material_page(
    p_task_id bigint default null, p_user_id uuid default null,
    p_name text default '', p_email text default '',
    p_from date default null, p_to date default null,
    p_status text default null, p_attachments boolean default null, p_selected boolean default null,
    p_level text default null, p_review text default null, p_ids uuid[] default null,
    p_limit integer default 30, p_offset integer default 0, p_export boolean default false,
    p_after uuid default null
)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
    perform admin_dashboard.require_role();
    if p_task_id is not null then perform admin_dashboard.require_task(p_task_id); end if;
    if (p_task_id is null and p_user_id is null)
        or length(coalesce(p_name, '')) > 250 or length(coalesce(p_email, '')) > 250
        or (p_from > p_to) or (p_from < date '2000-01-01') or (p_to > date '2100-01-01')
        or p_status not in ('completed', 'incomplete')
        or p_level not in ('basic', 'advanced', 'team')
        or p_review not in ('received', 'auto_pending', 'auto_due', 'manual_pending', 'approved', 'completed', 'photo_pending')
        or coalesce(cardinality(p_ids), 0) > 500
        or p_limit is null or p_limit not in (30, 50)
        or p_offset is null or p_offset not between 0 and 100000
        or p_export is null or (not p_export and p_after is not null) then
        raise exception 'Invalid material filters' using errcode = '22023';
    end if;
    return (
        with filtered as materialized (
            select m.* from admin_dashboard.materials m
            where (p_task_id is null or m.task_id = p_task_id)
                and (p_user_id is null or m.user_id = p_user_id)
                and (p_ids is null or m.id = any(p_ids))
                and strpos(lower(m.full_name), lower(btrim(coalesce(p_name, '')))) > 0
                and strpos(lower(m.email), lower(btrim(coalesce(p_email, '')))) > 0
                and (p_from is null or m.submitted_at >= p_from::timestamp at time zone 'Europe/Moscow')
                and (p_to is null or m.submitted_at < (p_to + 1)::timestamp at time zone 'Europe/Moscow')
                and (p_status is null or (m.status = 'completed') = (p_status = 'completed'))
                and (p_attachments is null or (jsonb_array_length(m.attachments) > 0) = p_attachments)
                and (p_selected is null or m.selected = p_selected)
                and (p_level is null or m.level = p_level)
                and (p_review is null or m.review = p_review)
        ), page as (
            select * from filtered
            where p_after is null or id > p_after
            order by case when not p_export then submitted_at end desc, id
            limit p_limit offset p_offset
        )
        select jsonb_build_object('rows', coalesce((select jsonb_agg(to_jsonb(page)
            order by case when not p_export then page.submitted_at end desc, page.id) from page), '[]'::jsonb),
            'total', case when p_after is null then (select count(*) from filtered) end)
    );
end;
$$;

create function public.admin_task_stats(p_task_id bigint)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
    perform admin_dashboard.require_role();
    perform admin_dashboard.require_task(p_task_id);
    return (select jsonb_build_object(
        'submitted', count(*),
        'completed', (select count(*) from public.user_tasks a where a.task_id = p_task_id and a.status = 'completed'
            and a.available_date <= (statement_timestamp() at time zone 'Europe/Moscow')::date),
        'attachments', coalesce(sum(jsonb_array_length(m.attachments)), 0),
        'selected', count(*) filter (where m.selected),
        'basic', count(*) filter (where m.level = 'basic'),
        'advanced', count(*) filter (where m.level = 'advanced'),
        'team', count(*) filter (where m.level = 'team'),
        'auto_pending', count(*) filter (where m.review = 'auto_pending'),
        'auto_due', count(*) filter (where m.review = 'auto_due'),
        'manual_pending', count(*) filter (where m.review = 'manual_pending'),
        'approved', count(*) filter (where m.review = 'approved')
    ) from admin_dashboard.materials m where m.task_id = p_task_id);
end;
$$;

create function public.admin_attachment_manifest(p_ids uuid[])
returns table (id uuid, storage_path text)
language plpgsql stable security definer set search_path = '' as $$
begin
    perform admin_dashboard.require_role();
    if p_ids is null or cardinality(p_ids) not between 1 and 30 or array_position(p_ids, null) is not null then
        raise exception 'Invalid attachment batch' using errcode = '22023';
    end if;
    return query select p.id, p.storage_path from admin_dashboard.photos p
    join storage.objects o on o.bucket_id = 'task-attachments' and o.name = p.storage_path
    where p.id = any(p_ids);
end;
$$;

create function public.admin_set_selection(p_task_id bigint, p_material_id uuid, p_selected boolean)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
    perform admin_dashboard.require_role();
    perform admin_dashboard.require_task(p_task_id);
    if p_selected is null or not exists (
        select 1 from admin_dashboard.submissions where id = p_material_id and task_id = p_task_id
    ) then
        raise exception 'Material not found' using errcode = '22023';
    end if;
    insert into public.admin_material_selections as s (material_id, selected, changed_by)
    values (p_material_id, p_selected, auth.uid())
    on conflict (material_id) do update set selected = excluded.selected, changed_by = excluded.changed_by,
        changed_at = now() where s.selected is distinct from excluded.selected;
    if found then
        insert into public.admin_action_log (actor_id, action, task_id, material_id, result, metadata)
        values (auth.uid(), 'select_material', p_task_id, p_material_id, 'applied', jsonb_build_object('selected', p_selected));
    end if;
    return p_selected;
end;
$$;

create function public.admin_request_export(p_task_id bigint, p_scope text, p_format text, p_user_id uuid default null)
returns void language plpgsql security definer set search_path = '' as $$
begin
    perform admin_dashboard.require_role();
    if p_scope is null or p_scope not in ('task', 'filtered', 'selected', 'participant')
        or p_format is null or p_format not in ('csv', 'zip')
        or (p_scope = 'participant') is distinct from (p_user_id is not null)
        or (p_scope = 'participant') is distinct from (p_task_id is null) then
        raise exception 'Invalid export request' using errcode = '22023';
    end if;
    if p_task_id is not null then perform admin_dashboard.require_task(p_task_id); end if;
    if p_user_id is not null and not exists (select 1 from admin_dashboard.submissions where user_id = p_user_id) then
        raise exception 'Participant not found' using errcode = '22023';
    end if;
    insert into public.admin_action_log (actor_id, action, task_id, result, metadata)
    values (auth.uid(), 'request_export', p_task_id, 'authorized',
        jsonb_strip_nulls(jsonb_build_object('scope', p_scope, 'format', p_format, 'participant_id', p_user_id)));
end;
$$;

create function public.admin_task_log(p_task_id bigint)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
    perform admin_dashboard.require_role();
    perform admin_dashboard.require_task(p_task_id);
    return (select coalesce(jsonb_agg(to_jsonb(entry) order by entry.id desc), '[]'::jsonb) from (
        select l.id, l.action, l.material_id, l.happened_at, l.result, l.metadata,
            coalesce(u.email, l.actor_id::text) as actor
        from public.admin_action_log l left join auth.users u on u.id = l.actor_id
        where l.task_id = p_task_id order by l.id desc limit 30
    ) entry);
end;
$$;

-- Apply the two completion writes used by save_task_progress. That participant
-- RPC derives its target from auth.uid(), so calling it here would target the reviewer.
create function admin_dashboard.finish_sport(p_assignment_id uuid, p_material_id uuid, p_now timestamptz)
returns void language plpgsql set search_path = '' as $$
begin
    update public.task_responses set completed_at = p_now where id = p_material_id;
    update public.user_tasks set status = 'completed', completed_at = p_now where id = p_assignment_id;
end;
$$;

-- Lock in the same order as save_task_progress and validate the linked Storage object.
create function admin_dashboard.lock_sport_photo(p_task_id bigint, p_user_id uuid, p_photo text)
returns boolean language plpgsql set search_path = '' as $$
begin
    perform 1 from public.attachments a
    join storage.objects o on o.bucket_id = 'task-attachments' and o.name = a.storage_path
    where a.id::text = p_photo and a.task_id = p_task_id and a.user_id = p_user_id
        and a.status = 'ready' and a.mime_type in ('image/jpeg', 'image/png', 'image/webp')
        and a.file_size > 0 and a.file_size <= 5 * 1024 * 1024
    for update of a;
    return found;
end;
$$;

create function admin_dashboard.sport_cutoff()
returns timestamptz language sql immutable set search_path = '' as $$
    select timestamptz '2026-12-25 16:00:00+03';
$$;

create function public.admin_approve_team(p_task_id bigint, p_material_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
    assignment public.user_tasks%rowtype;
    material public.task_responses%rowtype;
    approval public.admin_action_log%rowtype;
    approved_at timestamptz := statement_timestamp();
    submitted_at timestamptz;
begin
    perform admin_dashboard.require_role();
    if not exists (select 1 from admin_dashboard.tasks where id = p_task_id and slug = 'task-07') then
        raise exception 'Only the sport task can be reviewed' using errcode = '22023';
    end if;
    select a.* into assignment
    from public.user_tasks a join public.task_responses r using (user_id, task_id)
    where a.task_id = p_task_id and r.id = p_material_id
    for update of a;
    if not found then raise exception 'Material not found' using errcode = '22023'; end if;
    select * into material from public.task_responses
        where id = p_material_id and task_id = p_task_id and user_id = assignment.user_id for update;
    if not found or material.response ->> 'level' is distinct from 'team'
        or not admin_dashboard.is_submitted(material.response)
        or coalesce(material.response ->> 'team_pose', '') not in ('01', '02', '03', '04') then
        raise exception 'A submitted team material is required' using errcode = '22023';
    end if;
    select * into approval from public.admin_action_log where material_id = p_material_id and action = 'approve_team';
    if found then
        return jsonb_build_object('approved_at', approval.happened_at, 'already_approved', true);
    end if;
    submitted_at := coalesce(material.sport_submitted_at, material.updated_at);
    if assignment.status <> 'in_progress' or material.completed_at is not null
        or submitted_at < assignment.available_date::timestamp at time zone 'Europe/Moscow'
        or submitted_at > approved_at or submitted_at >= admin_dashboard.sport_cutoff()
        or not admin_dashboard.lock_sport_photo(p_task_id, assignment.user_id, material.response ->> 'attachment_id') then
        raise exception 'Material is outside the submission window, already complete or missing its photo' using errcode = '22023';
    end if;
    insert into public.admin_action_log (actor_id, action, task_id, material_id, happened_at, result)
    values (auth.uid(), 'approve_team', p_task_id, p_material_id, approved_at, 'applied');
    perform admin_dashboard.finish_sport(assignment.id, p_material_id, approved_at);
    return jsonb_build_object('approved_at', approved_at, 'already_approved', false);
end;
$$;

-- Guard the existing participant RPC at its progress write. Privileged jobs and
-- existing server operators retain their path; participants can still complete basic.
create function admin_dashboard.guard_self_sport_completion()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
    material public.task_responses%rowtype;
begin
    if new.status = 'completed' and old.status is distinct from 'completed' and new.user_id = auth.uid()
        and exists (select 1 from admin_dashboard.tasks where id = new.task_id and slug = 'task-07') then
        select r.* into material from public.task_responses r where r.user_id = new.user_id and r.task_id = new.task_id;
        -- Reviewers can also have a calendar assignment. The protected RPC
        -- writes the audit row inside this transaction before updating progress.
        if material.response ->> 'level' = 'team' and exists (
            select 1 from public.admin_action_log
            where action = 'approve_team' and material_id = material.id and task_id = new.task_id
                and actor_id = new.user_id and happened_at = new.completed_at
        ) then
            return new;
        end if;
        if material.response ->> 'level' is distinct from 'basic' or not admin_dashboard.is_submitted(material.response)
            or not admin_dashboard.lock_sport_photo(new.task_id, new.user_id, material.response ->> 'attachment_id') then
            raise exception 'Sport completion requires an eligible submission' using errcode = '42501';
        end if;
    end if;
    return new;
end;
$$;
create trigger admin_guard_self_sport_completion before update of status on public.user_tasks
    for each row execute function admin_dashboard.guard_self_sport_completion();

-- Opt-in from the separately reviewed pg_cron setup script. Bounded batches
-- use the same lock order as participant saves and manager approval.
create function admin_dashboard.complete_due_advanced()
returns integer language plpgsql security definer set search_path = '' as $$
declare
    assignment record;
    material public.task_responses%rowtype;
    completed integer := 0;
    run_at timestamptz := statement_timestamp();
begin
    for assignment in
        select a.id, a.user_id, a.task_id, r.id as material_id
        from public.user_tasks a join admin_dashboard.submissions r using (user_id, task_id)
        where r.slug = 'task-07' and r.level = 'advanced' and a.status = 'in_progress'
            and r.response_completed_at is null
            and r.submitted_at <= run_at - interval '24 hours'
            and r.submitted_at >= a.available_date::timestamp at time zone 'Europe/Moscow'
            and r.submitted_at < admin_dashboard.sport_cutoff()
            and exists (select 1 from admin_dashboard.photos p join storage.objects o
                on o.bucket_id = 'task-attachments' and o.name = p.storage_path
                where p.material_id = r.id and p.file_size > 0 and p.file_size <= 5 * 1024 * 1024)
        order by r.submitted_at, a.id limit 50 for update of a skip locked
    loop
        select * into material from public.task_responses where id = assignment.material_id for update;
        if found and material.completed_at is null and material.response ->> 'level' = 'advanced'
            and admin_dashboard.is_submitted(material.response)
            and coalesce(material.sport_submitted_at, material.updated_at) <= run_at - interval '24 hours'
            and admin_dashboard.lock_sport_photo(assignment.task_id, assignment.user_id, material.response ->> 'attachment_id') then
            perform admin_dashboard.finish_sport(assignment.id, material.id, run_at);
            completed := completed + 1;
        end if;
    end loop;
    return completed;
end;
$$;

create function public.admin_set_role(p_user_id uuid, p_role text)
returns void language plpgsql security definer set search_path = '' as $$
declare
    operation text;
begin
    -- Dashboard migration owner can bootstrap accounts from SQL Editor (no user JWT).
    if session_user <> 'postgres' or current_setting('role', true) not in ('none', 'postgres') or auth.uid() is not null then
        perform admin_dashboard.require_role(true);
    end if;
    if p_user_id is null or p_role not in ('admin', 'manager') then
        raise exception 'Invalid administrative role' using errcode = '22023';
    end if;
    if p_role is null then
        delete from public.admin_users where user_id = p_user_id;
        operation := 'revoke_role';
    else
        insert into public.admin_users as u (user_id, role) values (p_user_id, p_role)
        on conflict (user_id) do update set role = excluded.role, updated_at = now()
            where u.role is distinct from excluded.role;
        operation := 'grant_role';
    end if;
    if found then
        insert into public.admin_action_log (actor_id, action, result, metadata)
        values (auth.uid(), operation, 'applied', jsonb_build_object('user_id', p_user_id, 'role', p_role));
    end if;
end;
$$;

revoke all on all functions in schema admin_dashboard from public, anon, authenticated, service_role;
revoke all on function public.admin_session(), public.admin_list_tasks(),
    public.admin_material_page(bigint, uuid, text, text, date, date, text, boolean, boolean, text, text, uuid[], integer, integer, boolean, uuid),
    public.admin_task_stats(bigint), public.admin_attachment_manifest(uuid[]),
    public.admin_set_selection(bigint, uuid, boolean), public.admin_request_export(bigint, text, text, uuid),
    public.admin_task_log(bigint), public.admin_approve_team(bigint, uuid), public.admin_set_role(uuid, text)
    from public, anon, authenticated, service_role;
grant execute on function public.admin_session(), public.admin_list_tasks(),
    public.admin_material_page(bigint, uuid, text, text, date, date, text, boolean, boolean, text, text, uuid[], integer, integer, boolean, uuid),
    public.admin_task_stats(bigint), public.admin_attachment_manifest(uuid[]),
    public.admin_set_selection(bigint, uuid, boolean), public.admin_request_export(bigint, text, text, uuid),
    public.admin_task_log(bigint), public.admin_approve_team(bigint, uuid), public.admin_set_role(uuid, text)
    to authenticated;

commit;
