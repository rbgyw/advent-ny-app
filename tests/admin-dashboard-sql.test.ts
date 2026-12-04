// @vitest-environment node
import { PGlite } from '@electric-sql/pglite'
import { readFile } from 'node:fs/promises'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

let db: PGlite
const participant = '10000000-0000-4000-8000-000000000001'
const manager = '10000000-0000-4000-8000-000000000002'
const administrator = '10000000-0000-4000-8000-000000000003'
const advancedParticipant = '10000000-0000-4000-8000-000000000004'
const basicParticipant = '10000000-0000-4000-8000-000000000005'
const secondTeam = '10000000-0000-4000-8000-000000000006'
const missingParticipant = '10000000-0000-4000-8000-000000000007'
const futureParticipant = '10000000-0000-4000-8000-000000000008'
const hiddenParticipant = '10000000-0000-4000-8000-000000000009'
const photoId = (user: string) => user.replace(/^1/, '2')
const photoPath = (user: string) => `${user}/7/photo.jpg`
const sql = (path: string) => readFile(new URL(`../${path}`, import.meta.url), 'utf8')
const migration = (name: string) => sql(`supabase/migrations/${name}.sql`)
async function setup() {
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role;
    create schema auth;
    create schema storage;
    create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb);
    create function auth.uid() returns uuid language sql stable
    as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth to authenticated;
    create table storage.objects (bucket_id text, name text, primary key (bucket_id, name));
  `)
  for (const name of ['001_init_schema', '002_triggers', '003_rls_policies', '004_seed_tasks']) await db.exec(await migration(name))
  await db.exec(`
    alter table public.user_tasks add column status text not null default 'not_started';
    alter table public.user_tasks add column completed_at timestamptz;
    create table public.attachments (id uuid primary key, user_id uuid not null, task_id bigint not null,
      status text not null, storage_path text not null, file_name text not null, mime_type text not null, file_size integer);
    create function public.is_admin() returns boolean language sql stable as $$ select false $$;
    alter table public.attachments enable row level security;
    grant select on public.attachments to authenticated;
    create policy "Owner" on public.attachments for select to authenticated using (user_id = auth.uid());
    grant execute on function auth.uid() to authenticated;
  `)
  for (const name of ['005_guard_sport_submission', '012_validate_basic_sport_submission']) await db.exec(await migration(name))
  await db.exec(await sql('tests/sql/production-save-task-progress.sql'))
}

async function asUser<T>(user: string | null, run: () => Promise<T>): Promise<T> {
  await db.exec(`set role ${user ? 'authenticated' : 'anon'}; set request.jwt.claim.sub = '${user ?? ''}'`)
  try {
    return await run()
  } finally {
    await db.exec("reset role; reset request.jwt.claim.sub")
  }
}

async function createUser(id: string, email: string, name: string) {
  await db.query('insert into auth.users values ($1, $2, $3)', [id, email, JSON.stringify({ full_name: name })])
}
async function assign(user: string, task: number, day: number, status: string, date = '2020-12-01') {
  await db.query(`insert into public.user_tasks (user_id, task_id, position, available_date, status)
    values ($1, $2, $3, $4, $5)`, [user, task, day, date, status])
}
async function addPhoto(user: string, status = 'ready', stored = true, task = 7) {
  await db.query('insert into public.attachments values ($1,$2,$3,$4,$5,$6,$7,123)', [
    photoId(user), user, task, status, photoPath(user), 'Фото.jpg', 'image/jpeg',
  ])
  if (stored) await db.query("insert into storage.objects values ('task-attachments', $1)", [photoPath(user)])
}

const staged: Record<string, string> = {}
async function stageSport(user: string, level: string) {
  const { rows } = await db.query<{ id: string }>(`insert into public.task_responses
    (user_id, task_id, response, updated_at) values ($1, 7, $2, '2020-12-01 00:00:00Z') returning id`, [
    user, JSON.stringify({ level, attachment_id: photoId(user), team_pose: '01', submitted_for_review: true }),
  ])
  staged[user] = rows[0]!.id
}

type Page = { total: number; rows: { id: string; user_id: string; answer: object; review: string; status: string; selected: boolean; approved_by: string | null; attachments: { id: string }[] }[] }
async function materials(task: number) {
  const { rows } = await db.query<{ page: Page }>('select public.admin_material_page($1) as page', [task])
  return rows[0]!.page
}
async function approve(user: string) {
  const result = await db.query<{ value: { already_approved: boolean } }>(
    'select public.admin_approve_team(7, $1) as value', [staged[user]],
  )
  return result.rows[0]!.value
}

beforeAll(async () => {
  db = new PGlite()
  await setup()
  await createUser(participant, 't@example.test', 'Анна Тест')
  await createUser(manager, 'm@example.test', 'Менеджер')
  await createUser(administrator, 'a@example.test', 'Администратор')
  await createUser(advancedParticipant, 'v@example.test', 'Продвинутый')
  await createUser(basicParticipant, 'b@example.test', 'Базовый')
  await createUser(secondTeam, 'second@example.test', 'Команда 2')
  await createUser(missingParticipant, 'missing@example.test', 'Нет фото')
  await createUser(futureParticipant, 'late@example.test', 'Поздняя работа')
  await createUser(hiddenParticipant, 'hidden@example.test', 'Закрытое окно')
  for (const user of [participant, advancedParticipant, basicParticipant, secondTeam, missingParticipant, futureParticipant, hiddenParticipant]) {
    await assign(user, 7, 7, user === basicParticipant ? 'not_started' : 'in_progress', user === hiddenParticipant ? '2099-12-07' : undefined)
    await addPhoto(user, 'ready', user !== missingParticipant)
    if (user !== basicParticipant) await stageSport(user, user === advancedParticipant ? 'advanced' : 'team')
  }
  await db.query("alter table public.task_responses disable trigger set_task_responses_updated_at")
  await db.query("update public.task_responses set updated_at = '2026-12-25 13:01:00Z' where id = $1", [staged[futureParticipant]])
  await db.query("alter table public.task_responses enable trigger set_task_responses_updated_at")
  for (const [task, day, answer, completed] of [
    [3, 4, { text: '<b>Зима</b>', author: 'Анна', private: 'скрыто' }, true],
    [12, 12, { title: 'Ёлки', reason: '"Зима"\nФильм' }, true],
    [17, 17, { attachment_id: photoId(manager), reference_id: 'photo-2', submitted_for_review: true }, false],
    [8, 8, { body: 'gratitude private' }, true],
    [16, 16, { body: 'future letter private' }, true],
  ] as const) {
    const owner = task === 17 ? manager : participant
    await assign(owner, task, day, completed ? 'completed' : 'in_progress')
    await db.query('insert into public.task_responses (user_id, task_id, response) values ($1,$2,$3)', [
      owner, task, JSON.stringify(answer),
    ])
  }
  await addPhoto(manager, 'ready', true, 17)
  await addPhoto(administrator, 'ready', true, 8)
  await db.exec(await migration('017_manager_dashboard'))
  await db.query("select public.admin_set_role($1,'manager'), public.admin_set_role($2,'admin')", [manager, administrator])
  await asUser(manager, async () => {
    const memory = (await materials(3)).rows[0]!
    await db.query('select public.admin_set_selection(3,$1,true)', [memory.id])
  })
  await db.exec(await migration('018_retire_admin_publication_selection'))
  await db.exec(await migration('019_allow_audited_team_photo_approval'))
  await db.exec(await migration('020_complete_repeat_photo_on_submission'))
}, 30_000)
afterAll(async () => db?.close())

describe('manager RPCs and role separation', () => {
  it('guards administrative reading, signing, moderation, and role management', async () => {
    await asUser(null, async () => {
      await expect(db.query('select public.admin_session()')).rejects.toMatchObject({ code: '42501' })
    })
    await asUser(participant, async () => {
      await expect(materials(7)).rejects.toMatchObject({ code: '42501' })
      await expect(db.query('select * from public.admin_attachment_manifest(array[$1::uuid])', [photoId(participant)]))
        .rejects.toMatchObject({ code: '42501' })
      await expect(approve(participant)).rejects.toMatchObject({ code: '42501' })
    })
    await asUser(manager, async () => {
      await expect(db.query("select public.admin_set_role($1,'admin')", [manager])).rejects.toMatchObject({ code: '42501' })
      await expect(db.query("update public.admin_users set role = 'admin'")).rejects.toMatchObject({ code: '42501' })
      await expect(db.query('delete from public.admin_action_log')).rejects.toMatchObject({ code: '42501' })
      await expect(materials(16)).rejects.toMatchObject({ code: '22023' })
      await expect(materials(8)).rejects.toMatchObject({ code: '22023' })
      await expect(db.query('select * from public.admin_attachment_manifest(array[$1::uuid, $2::uuid, $3::uuid])', [
        photoId(administrator), photoId(hiddenParticipant), photoId(missingParticipant),
      ])).resolves.toMatchObject({ rows: [] })
    })
  })

  it('scopes fields, statistics and exports while isolating historical publication selections', async () => {
    await asUser(manager, async () => {
      const memory = (await materials(3)).rows[0]!
      expect(memory.answer).toEqual({ text: '<b>Зима</b>', author: 'Анна' })
      expect((await materials(12)).rows[0]!.answer).toEqual({ title: 'Ёлки', reason: '"Зима"\nФильм' })
      expect((await materials(17)).rows[0]).toMatchObject({
        status: 'completed', review: 'completed', attachments: [{ id: photoId(manager) }],
      })
      const sport = await materials(7)
      expect(sport.rows.some(row => row.user_id === hiddenParticipant)).toBe(false)
      await expect(db.query('select public.admin_set_selection(3,$1,true)', [memory.id])).rejects.toMatchObject({ code: '42501' })
      expect(memory.selected).toBe(false)
      const named = await db.query<{ page: Page }>(`
        select public.admin_material_page(p_task_id => 3, p_name => 'Анна', p_email => 'EXAMPLE',
          p_status => 'completed', p_limit => 50) as page`)
      expect(named.rows[0]!.page).toMatchObject({ total: 1, rows: [{ id: memory.id }] })
      const checked = await db.query<{ page: Page }>(
        'select public.admin_material_page(p_task_id => 3, p_ids => array[$1::uuid]) as page', [memory.id],
      )
      expect(checked.rows[0]!.page.total).toBe(1)
      const person = await db.query<{ page: Page }>('select public.admin_material_page(p_user_id => $1) as page', [participant])
      expect(person.rows[0]!.page.total).toBe(3)
      expect(JSON.stringify(person.rows)).not.toContain('private')
      await db.query("select public.admin_request_export(3,'selected','zip')")
      await expect(db.query('select public.admin_task_stats(3) as stats')).resolves.toMatchObject({
        rows: [{ stats: { submitted: 1, completed: 1 } }],
      })
      const { rows } = await db.query<{ log: object[] }>('select public.admin_task_log(3) as log')
      expect(rows[0]?.log).toEqual([expect.objectContaining({ action: 'request_export', result: 'authorized' })])
    })
    await expect(db.query('select selected from public.admin_material_selections'))
      .resolves.toMatchObject({ rows: [{ selected: true }] })
  })

  it('revokes access on the next request for the same UUID', async () => {
    await asUser(administrator, () => db.query("select public.admin_set_role($1,null)", [manager]))
    try {
      await asUser(manager, async () => {
        await expect(materials(3)).rejects.toMatchObject({ code: '42501' })
        await expect(db.query('select * from public.admin_attachment_manifest(array[$1::uuid])', [photoId(participant)]))
          .rejects.toMatchObject({ code: '42501' })
      })
    } finally {
      await asUser(administrator, () => db.query("select public.admin_set_role($1,'manager')", [manager]))
    }
  })
})

describe('sport completion against the production RPC snapshot', () => {
  it('keeps the existing basic path and preserves the submission timestamp', async () => {
    const basic = { level: 'basic', attachment_id: photoId(basicParticipant), submitted: true }
    await asUser(basicParticipant, () => db.query('select public.save_task_progress(7, $1, true)', [basic]))
    await expect(db.query('select status from public.user_tasks where user_id=$1 and task_id=7', [basicParticipant]))
      .resolves.toMatchObject({ rows: [{ status: 'completed' }] })
    const before = await db.query('select sport_submitted_at from public.task_responses where user_id=$1 and task_id=7', [basicParticipant])
    expect(before.rows[0]).not.toMatchObject({ sport_submitted_at: null })
    await asUser(basicParticipant, () => db.query(`update public.task_responses set sport_submitted_at='2000-01-01' where task_id=7`))
    await expect(db.query('select sport_submitted_at from public.task_responses where user_id=$1 and task_id=7', [basicParticipant]))
      .resolves.toMatchObject({ rows: before.rows })
  })

  it('limits manual approval to eligible team photos and completes only once', async () => {
    await asUser(participant, async () => {
      await expect(db.query('select public.save_task_progress(7, response, true) from public.task_responses where id=$1', [staged[participant]]))
        .rejects.toMatchObject({ code: '42501' })
    })
    await asUser(manager, async () => {
      for (const user of [advancedParticipant, missingParticipant, futureParticipant, hiddenParticipant]) {
        await expect(approve(user)).rejects.toMatchObject({ code: '22023' })
      }
      await expect(approve(participant)).resolves.toEqual({ already_approved: false, approved_at: expect.any(String) })
    })
    await asUser(administrator, async () => {
      await expect(approve(participant)).resolves.toMatchObject({ already_approved: true })
      await expect(approve(secondTeam)).resolves.toMatchObject({ already_approved: false })
      const row = (await materials(7)).rows.find(item => item.user_id === participant)
      expect(row).toMatchObject({ review: 'approved', status: 'completed', approved_by: 'm@example.test' })
    })
    await expect(db.query("select count(*)::int as count from public.admin_action_log where action='approve_team'"))
      .resolves.toMatchObject({ rows: [{ count: 2 }] })
  })

  it('requires the review RPC even when the reviewer is also the participant', async () => {
    const member = '10000000-0000-4000-8000-000000000011'
    await createUser(member, 'dual@example.test', 'Менеджер и участник')
    await assign(member, 7, 7, 'in_progress')
    await addPhoto(member)
    await stageSport(member, 'team')
    await asUser(administrator, () => db.query("select public.admin_set_role($1,'manager')", [member]))
    await asUser(member, async () => {
      await expect(db.query('select public.save_task_progress(7, response, true) from public.task_responses where id=$1', [staged[member]]))
        .rejects.toMatchObject({ code: '42501' })
      await expect(approve(member)).resolves.toMatchObject({ already_approved: false })
    })
  })

  it('completes advanced only when due and keeps the worker private', async () => {
    const recent = '10000000-0000-4000-8000-000000000010'
    await createUser(recent, 'recent@example.test', 'Новая работа')
    await assign(recent, 7, 7, 'in_progress')
    await addPhoto(recent)
    await stageSport(recent, 'advanced')
    await asUser(manager, async () => {
      await expect(db.query('select admin_dashboard.complete_due_advanced()')).rejects.toMatchObject({ code: '42501' })
      const sport = (await materials(7)).rows
      expect(sport.find(row => row.user_id === advancedParticipant)?.review).toBe('auto_pending')
      expect(sport.find(row => row.user_id === recent)?.review).toBe('auto_pending')
    })
    const completionCount = () => asUser(manager, async () => {
      const { rows } = await db.query<{ stats: { completed: number } }>('select public.admin_task_stats(7) as stats')
      return rows[0]!.stats.completed
    })
    const completedBefore = await completionCount()
    await expect(db.query('select admin_dashboard.complete_due_advanced() as count')).resolves.toMatchObject({ rows: [{ count: 1 }] })
    expect(await completionCount()).toBe(completedBefore + 1)
    await expect(db.query('select admin_dashboard.complete_due_advanced() as count')).resolves.toMatchObject({ rows: [{ count: 0 }] })
    await expect(db.query('select status from public.user_tasks where user_id=$1 and task_id=7', [advancedParticipant]))
      .resolves.toMatchObject({ rows: [{ status: 'completed' }] })
    await expect(db.query('select status from public.user_tasks where user_id=$1 and task_id=7', [recent]))
      .resolves.toMatchObject({ rows: [{ status: 'in_progress' }] })
  })
})
