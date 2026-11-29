import http from 'k6/http';
import { batch, one, probe, rows, rpc } from './client.js';
import { belongsToRun } from './config.js';
import { answerAttempts, business, duplicates, integrityVerified, isolation, lost, unverified } from './metrics.js';

export const answerTask = 2;
export const photoTask = 7;
export const bucket = 'task-attachments';
export const campaignDay = () => new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);
const own = (data, account) => Array.isArray(data) && data.every((row) => row?.user_id === account.id);
const assignmentFilter = (account) => '&user_id=eq.' + account.id;
const taskFilter = (taskId) => '&task_id=eq.' + taskId;
const responseFilter = (account) => assignmentFilter(account) + taskFilter(answerTask);

export function currentUser(request, account, target) {
  return one(request('auth_user', 'read', 'GET', '/auth/v1/user'),
    (user) => belongsToRun(user, account, target)).ok;
}

export function tokenGrant(request, grant, payload, accept) {
  const name = grant === 'password' ? 'auth_password' : 'auth_refresh';
  const result = one(request(name, 'auth', 'POST', '/auth/v1/token?grant_type=' + grant, {
    body: JSON.stringify(payload), headers: { 'Content-Type': 'application/json' },
  }), accept);
  return result.ok ? result.data : null;
}

export function getAssignments(request, account, count = 25) {
  return one(rows(request, 'user_tasks', assignmentFilter(account) + '&order=position.asc'), (assignments) => {
    if (!own(assignments, account) || assignments.length !== count) return false;
    const positions = assignments.map((row) => row.calendar_position ?? row.position).sort((a, b) => a - b);
    return new Set(assignments.map((row) => row.task_id)).size === count &&
      positions.every((position, index) => position === index + 1);
  });
}

export function getTasksRequest(request, assignments, taskId) {
  const ids = taskId ? [taskId] : assignments.map((row) => row.task_id);
  return rows(request, 'tasks', '&id=in.(' + ids.join(',') + ')', 'available_tasks');
}

export function visibleTasks(data, assignments) {
  const allowed = new Set(assignments.filter((row) => row.available_date <= campaignDay()).map((row) => row.task_id));
  if (!Array.isArray(data) || data.some((task) => !Number.isSafeInteger(task?.id))) return false;
  if (data.some((task) => !allowed.has(task.id))) {
    isolation(false, 'locked_task', true);
    return false;
  }
  return new Set(data.map((task) => task.id)).size === data.length;
}

export function allVisibleTasks(data, assignments) {
  return visibleTasks(data, assignments) &&
    data.length === assignments.filter((row) => row.available_date <= campaignDay()).length;
}

export function getProfileRequest(request, account) {
  return rows(request, 'profiles', '&id=eq.' + account.id);
}

export function ownProfile(data, account) {
  return Array.isArray(data) && data.length === 1 && data[0]?.id === account.id && data[0].role === 'user';
}

export function prepare(request) {
  return one(rpc(request, 'prepare_advent_calendar', {}),
    (data, response) => response.status === 204 || data === null || response.body === '').ok;
}

export function calendar(request, account, { initialize = false, profile = true, auth = false, target } = {}) {
  if (auth && !currentUser(request, account, target)) return null;
  if (initialize && !prepare(request)) return null;
  const assignments = getAssignments(request, account);
  if (!assignments.ok) return null;
  const reads = [
    [getTasksRequest(request, assignments.data), (data) => allVisibleTasks(data, assignments.data)],
    [rows(request, 'task_responses', assignmentFilter(account)), (data) => own(data, account)],
  ];
  if (profile) reads.push([getProfileRequest(request, account), (data) => ownProfile(data, account)]);
  const results = batch(reads);
  return results.every(({ ok }) => ok) ? { assignments: assignments.data, tasks: results[0].data } : null;
}

function completion(data) {
  return data?.task_id === answerTask && data.status === 'completed' && data.response?.solved === true &&
    Object.keys(data.response).length === 1 && Number.isFinite(Date.parse(data.completed_at));
}

function readProgress(request, account) {
  const [assignment, response] = batch([
    [rows(request, 'user_tasks', responseFilter(account), 'saved_assignment', true),
      (data) => data?.user_id === account.id && data.task_id === answerTask],
    [rows(request, 'task_responses', responseFilter(account), 'saved_response'), (data) => own(data, account)],
  ]);
  if (!assignment.ok || !response.ok) {
    unverified.add(1);
    return null;
  }
  if (response.data.length > 1) {
    duplicates.add(response.data.length - 1);
    return null;
  }
  const stored = response.data[0];
  if (!stored || !completion({ ...stored, status: assignment.data.status }) ||
    Date.parse(assignment.data.completed_at) !== Date.parse(stored.completed_at) || !stored.id || !stored.updated_at) {
    lost.add(1);
    return null;
  }
  return stored;
}

export function saveAnswer(request, account, repeat, pause = () => {}) {
  const command = rpc(request, 'save_task_progress', { p_task_id: answerTask, p_response: { solved: true }, p_complete: true });
  answerAttempts.add(1);
  const first = one(command, completion);
  const before = readProgress(request, account);
  const firstMatches = before && first.ok && Date.parse(before.completed_at) === Date.parse(first.data.completed_at);
  if (before && first.ok && !firstMatches) lost.add(1);
  if (!repeat) {
    if (before && (!first.ok || firstMatches)) integrityVerified.add(1);
    return Boolean(firstMatches);
  }
  // Never turn an unsuccessful original write into an apparent idempotency pass.
  if (!firstMatches) return false;

  pause();
  const second = one(command, completion);
  const after = readProgress(request, account);
  const unchanged = after && after.id === before.id && after.completed_at === before.completed_at &&
    after.updated_at === before.updated_at;
  if (after && !unchanged) {
    business.add(1, { name: 'idempotency' });
    if (after.id !== before.id) duplicates.add(1);
    else lost.add(1);
  }
  if (unchanged) integrityVerified.add(1);
  if (unchanged && second.ok && Date.parse(second.data.completed_at) !== Date.parse(before.completed_at)) {
    business.add(1, { name: 'idempotency_receipt' });
    return false;
  }
  return Boolean(unchanged && second.ok);
}

const photosQuery = '?select=id,task_id,storage_path,file_name,mime_type,file_size&task_id=eq.' +
  photoTask + '&status=eq.ready&order=created_at.asc';

export function storageObject(path) {
  return '/storage/v1/object/' + bucket + '/' + path.split('/').map(encodeURIComponent).join('/');
}

export function uploadPhoto(request, observer, target, photo, checkStorage) {
  const name = 'advent-load-' + target.run + '.' + photo.extension;
  const reserve = one(rpc(request, 'reserve_task_attachment', {
    p_task_id: photoTask, p_file_name: name, p_mime_type: photo.mime, p_file_size: photo.bytes.byteLength,
  }), (data) => /^[a-f0-9-]{36}$/i.test(data?.attachment_id) && typeof data.storage_path === 'string' &&
    /^[A-Za-z0-9_.\/-]+$/.test(data.storage_path) &&
    data.storage_path.split('/').every((part) => part && part !== '..' && part !== '.'));
  if (!reserve.ok) return false;
  const object = storageObject(reserve.data.storage_path);
  const uploaded = one(request('storage_upload', 'storage', 'POST', object, {
    headers: { 'x-upsert': 'false' },
    body: { cacheControl: '3600', '': http.file(photo.bytes, name, photo.mime) },
  }), (data) => data?.Key === bucket + '/' + reserve.data.storage_path);
  if (!uploaded.ok) return false;
  const confirm = rpc(request, 'confirm_task_attachment', { p_attachment_id: reserve.data.attachment_id });
  const confirmed = () => one(confirm, (data, response) => data === true || data === null ||
    typeof data === 'object' || response.status === 204 || response.body === '').ok;
  if (!confirmed() && !confirmed()) return false;
  const ready = one(request('attachments_ready', 'read', 'GET', '/rest/v1/attachments' + photosQuery), (data) =>
    Array.isArray(data) && data.filter((row) => row?.id === reserve.data.attachment_id &&
      row.storage_path === reserve.data.storage_path && row.file_name === name &&
      row.task_id === photoTask && row.file_size === photo.bytes.byteLength && row.mime_type === photo.mime).length === 1);
  if (!ready.ok || !checkStorage) return ready.ok;

  const [owned, metadata] = batch([
    [request('storage_download_owner', 'storage', 'GET', object, { type: 'binary' }),
      (_, response) => response.body?.byteLength === photo.bytes.byteLength],
    [request('attachment_owner', 'read', 'GET', '/rest/v1/attachments?select=id&id=eq.' + reserve.data.attachment_id),
      (data) => Array.isArray(data) && data.length === 1 && data[0]?.id === reserve.data.attachment_id],
  ]);
  const privateRow = probe(observer('rls_attachment', 'isolation', 'GET',
    '/rest/v1/attachments?select=id&id=eq.' + reserve.data.attachment_id), 'rows');
  const privateObject = probe(observer('rls_storage', 'isolation', 'GET', object), 'object');
  return [
    isolation(metadata.ok && privateRow.ok, 'attachments', privateRow.exposed),
    isolation(owned.ok && privateObject.ok, 'storage', privateObject.exposed),
  ].every(Boolean);
}

export function verifyIsolation(ownerRequest, observerRequest, owner) {
  const filter = assignmentFilter(owner);
  const cases = [
    ['profiles', '&id=eq.' + owner.id, (data) => ownProfile(data, owner)],
    ['user_tasks', filter, (data) => own(data, owner) && data.length === 25],
    ['task_responses', filter, (data) => own(data, owner)],
  ];
  let ok = true;
  for (const [table, query, accept] of cases) {
    const baseline = one(rows(ownerRequest, table, query, 'rls_owner_' + table), accept);
    const foreign = probe(rows(observerRequest, table, query, 'rls_foreign_' + table), 'rows');
    const covered = table !== 'task_responses' || baseline.data?.length > 0;
    if (covered || !foreign.ok || !baseline.ok) {
      ok = isolation(baseline.ok && foreign.ok, table, foreign.exposed) && ok;
    } else {
      console.warn('RLS responses: no positive control in the witness account');
    }
  }
  return ok;
}
