begin;

-- Keep past selections and audit events for the database owner. The old
-- material view column remains neutral for clients deployed before this migration.
revoke execute on function public.admin_set_selection(bigint, uuid, boolean)
    from public, anon, authenticated, service_role;

create or replace view admin_dashboard.materials as
select s.id, s.user_id, s.task_id, s.slug, s.day, s.title, s.available_date, s.status, s.completed_at,
    s.submitted_at, s.answer, s.level,
    left(coalesce(nullif(btrim(u.raw_user_meta_data ->> 'full_name'), ''),
        nullif(btrim(s.answer ->> 'author'), ''), ''), 250) as full_name,
    coalesce(u.email, p.email, '') as email,
    false as selected,
    approval.happened_at as approved_at,
    coalesce(approver.email, approval.actor_id::text) as approved_by,
    case when s.level = 'advanced' then s.submitted_at + interval '24 hours' end as auto_complete_at,
    case
        when approval.id is not null then 'approved'
        when s.status = 'completed' then 'completed'
        when s.level = 'team' then 'manual_pending'
        when s.level = 'advanced' then 'auto_pending'
        when s.slug = 'task-17' then 'photo_pending'
        else 'received'
    end as review,
    coalesce(photos.files, '[]'::jsonb) as attachments
from admin_dashboard.submissions s
join auth.users u on u.id = s.user_id
left join public.profiles p on p.id = s.user_id
left join public.admin_action_log approval on approval.material_id = s.id and approval.action = 'approve_team'
left join auth.users approver on approver.id = approval.actor_id
left join (
    select material_id, jsonb_agg(jsonb_build_object('id', id, 'name', file_name, 'mime', mime_type,
        'size', file_size) order by id) as files
    from admin_dashboard.photos group by material_id
) photos on photos.material_id = s.id;

create or replace function public.admin_task_log(p_task_id bigint)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
    perform admin_dashboard.require_role();
    perform admin_dashboard.require_task(p_task_id);
    return (select coalesce(jsonb_agg(to_jsonb(entry) order by entry.id desc), '[]'::jsonb) from (
        select l.id, l.action, l.material_id, l.happened_at, l.result, l.metadata,
            coalesce(u.email, l.actor_id::text) as actor
        from public.admin_action_log l left join auth.users u on u.id = l.actor_id
        where l.task_id = p_task_id and l.action <> 'select_material' order by l.id desc limit 30
    ) entry);
end;
$$;

commit;
