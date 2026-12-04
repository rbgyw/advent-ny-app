import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'

const name = `advent-admin-test-${process.pid}`
const owner = '10000000-0000-4000-8000-000000000001'
const firstManager = '10000000-0000-4000-8000-000000000002'
const secondManager = '10000000-0000-4000-8000-000000000003'
const response = '10000000-0000-4000-8000-000000000004'
const photo = '10000000-0000-4000-8000-000000000005'
const existingRepeatPhoto = '10000000-0000-4000-8000-000000000017'
const currentRepeatPhoto = '10000000-0000-4000-8000-000000000018'
const oldClientRepeatPhoto = '10000000-0000-4000-8000-000000000019'
function docker(...args) {
  return execFileSync('docker', args, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] })
}
function query(sql, marker) {
  const client = spawn('docker', ['exec', '-i', name, 'psql', '-h', '127.0.0.1', '-U', 'postgres', '-qAt',
    '-v', 'ON_ERROR_STOP=1'], { stdio: ['pipe', 'pipe', 'pipe'] })
  let stdout = ''
  let stderr = ''
  let notify
  const ready = new Promise(resolve => { notify = resolve })
  client.stdout.on('data', data => {
    stdout += data
    if (marker && stdout.includes(marker)) notify()
  })
  client.stderr.on('data', data => { stderr += data })
  const done = new Promise((resolve, reject) => {
    client.on('error', reject)
    client.on('close', code => code === 0 ? resolve(stdout.trim()) : reject(new Error(stderr)))
  })
  client.stdin.end(sql)
  return {
    done,
    ready: marker ? Promise.race([ready, done.then(() => {
      if (!stdout.includes(marker)) throw new Error(`Session ended before ${marker}`)
    })]) : ready,
  }
}
const file = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8')
const migration = name => file(`supabase/migrations/${name}.sql`)
const approve = caller => `
    set local role authenticated;
    set local request.jwt.claim.sub='${caller}';
    select public.admin_approve_team(7,'${response}');
`

try {
  docker('run', '--detach', '--name', name, '--network', 'none', '--tmpfs', '/var/lib/postgresql/data',
    '--env', 'POSTGRES_HOST_AUTH_METHOD=trust', 'postgres:17')
  let available = false
  for (let attempt = 0; attempt < 60; attempt++) {
    try {
      docker('exec', name, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres')
      available = true
      break
    } catch { await delay(250) }
  }
  assert.equal(available, true, 'PostgreSQL container did not start')
  const productionGuard = await file('tests/sql/production-guard-sport-submission.sql')
  await query(`
    create role anon;
    create role authenticated;
    create role service_role;
    create schema auth;
    create schema storage;
    create table auth.users(id uuid primary key, email text, raw_user_meta_data jsonb);
    create table storage.objects(bucket_id text, name text, primary key (bucket_id,name));
    create function auth.uid() returns uuid language sql stable
    as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    create function public.is_admin() returns boolean language sql as $$ select false $$;
    ${await migration('001_init_schema')}
    alter table public.user_tasks add column status text default 'not_started', add column completed_at timestamptz;
    create table public.attachments(id uuid primary key,user_id uuid,task_id bigint,status text,storage_path text,
      file_name text,mime_type text,file_size bigint);
    ${await migration('003_rls_policies')}
    ${await migration('005_guard_sport_submission')}
    ${await migration('012_validate_basic_sport_submission')}
    ${await file('tests/sql/production-save-task-progress.sql')}
    insert into auth.users values ('${owner}','user@example.test','{}'), ('${firstManager}','first@example.test','{}'),
      ('${secondManager}','second@example.test','{}');
    insert into public.tasks(id,slug,title,task_type) values (7,'task-07','Sport','quiz');
    insert into public.user_tasks(user_id,task_id,position,available_date,status)
      values ('${owner}',7,7,'2020-12-01','in_progress');
    insert into public.attachments values ('${photo}','${owner}',7,'ready','photo.jpg','photo.jpg','image/jpeg',4);
    insert into storage.objects values ('task-attachments','photo.jpg');
    insert into public.task_responses(id,user_id,task_id,response,updated_at)
      values ('${response}','${owner}',7,'{"level":"team","team_pose":"01","submitted_for_review":true,"attachment_id":"${photo}"}','2020-12-01');
    ${await migration('017_manager_dashboard')}
    ${await migration('018_retire_admin_publication_selection')}
    select public.admin_set_role('${firstManager}','manager'), public.admin_set_role('${secondManager}','admin');
    ${productionGuard}
    drop trigger guard_sport_submission on public.task_responses;
    create trigger guard_sport_submission before insert or update on public.task_responses
      for each row execute function public.guard_sport_submission();
  `).done

  const waitingForReview = /Задание с фотографией ожидает проверки/
  await assert.rejects(query(`begin; ${approve(firstManager)} commit;`).done, waitingForReview)
  assert.equal(await query("select count(*) from public.admin_action_log where action='approve_team'").done, '0')
  assert.equal(await query("select status from public.user_tasks").done, 'in_progress')

  const patch = await migration('019_allow_audited_team_photo_approval')
  await query(patch + '\n' + patch).done

  const previousGate = productionGuard.match(/    if approving and not \([^;]*?\) then/)?.[0]
  assert.ok(previousGate)
  const reformattedGate = '\t' + previousGate.trim().replace(/\s+/g, ' ').replace(/, /g, ',').replace(") in (", ")in(")
  const changedGate = reformattedGate.replace("session_user = 'postgres'", "session_user = 'different_role'")
  await query(productionGuard.replace(previousGate, changedGate)).done
  await assert.rejects(query(patch).done, /differs from the reviewed definitions/)
  await query(productionGuard.replace(previousGate, reformattedGate)).done
  await query(patch + '\n' + patch).done

  await assert.rejects(query(`begin;
    set local role authenticated;
    set local request.jwt.claim.sub='${owner}';
    update public.task_responses set completed_at=statement_timestamp() where id='${response}';
    commit;`).done, waitingForReview)
  await query(`begin;
    update public.task_responses set completed_at=statement_timestamp() where id='${response}';
    rollback;`).done

  const repeatResponse = attachmentId => JSON.stringify({
    attachment_id: attachmentId, reference_id: 'photo-1', submitted_for_review: true,
  })
  const repeatMigration = await migration('020_complete_repeat_photo_on_submission')
  await query(`
    insert into public.tasks(id,slug,title,task_type) values (17,'task-17','Repeat photo','photo');
    insert into public.user_tasks(user_id,task_id,position,available_date,status) values
      ('${firstManager}',17,17,'2020-12-17','in_progress'),
      ('${owner}',17,17,'2020-12-17','not_started'),
      ('${secondManager}',17,17,'2020-12-17','not_started');
    insert into public.attachments values
      ('${existingRepeatPhoto}','${firstManager}',17,'ready','repeat-existing.jpg','repeat.jpg','image/jpeg',4),
      ('${currentRepeatPhoto}','${owner}',17,'ready','repeat-current.jpg','repeat.jpg','image/jpeg',4),
      ('${oldClientRepeatPhoto}','${secondManager}',17,'ready','repeat-old-client.jpg','repeat.jpg','image/jpeg',4);
    insert into storage.objects values ('task-attachments','repeat-existing.jpg'),
      ('task-attachments','repeat-current.jpg'),('task-attachments','repeat-old-client.jpg');
    insert into public.task_responses(user_id,task_id,response)
      values ('${firstManager}',17,'${repeatResponse(existingRepeatPhoto)}');
    ${repeatMigration}
    ${repeatMigration}
  `).done

  const submitRepeat = (caller, attachmentId, complete) => query(`begin;
    set local role authenticated;
    set local request.jwt.claim.sub='${caller}';
    select public.save_task_progress(17,'${repeatResponse(attachmentId)}',${complete});
    commit;`).done
  await assert.rejects(submitRepeat(owner, existingRepeatPhoto, true), /Загрузите фотографию/)
  assert.equal(JSON.parse(await submitRepeat(owner, currentRepeatPhoto, true)).status, 'completed')
  await submitRepeat(secondManager, oldClientRepeatPhoto, false)
  assert.equal(await query(`
    select count(*) from public.user_tasks a join public.task_responses r using(user_id,task_id)
    where a.task_id=17 and a.status='completed' and a.completed_at=r.completed_at`).done, '3')

  const first = query(`begin; ${approve(firstManager)} \\echo APPROVAL_LOCK_HELD
    select pg_sleep(2); commit;`, 'APPROVAL_LOCK_HELD')
  await first.ready
  const second = query(`begin; ${approve(secondManager)} commit;`)
  assert.equal(JSON.parse((await first.done).split('\n')[0]).already_approved, false)
  assert.equal(JSON.parse(await second.done).already_approved, true)
  assert.equal(await query("select actor_id from public.admin_action_log where action='approve_team'").done, firstManager)
  assert.equal(await query(`
    select a.status || ':' || (a.completed_at = r.completed_at)::text
    from public.user_tasks a join public.task_responses r using(user_id,task_id) where a.task_id=7`).done, 'completed:true')
  console.log('PASS: photo repeat backfill and both client flows, foreign photo blocked, and one audited concurrent team approval (PostgreSQL 17).')
} finally {
  try { docker('rm', '--force', '--volumes', name) } catch { /* It may have failed before container creation. */ }
}
