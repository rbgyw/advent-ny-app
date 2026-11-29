import { sleep } from 'k6';
import { SharedArray } from 'k6/data';
import { b64decode, b64encode } from 'k6/encoding';
import exec from 'k6/execution';
import { page } from './lib/assets.js';
import { client, one } from './lib/client.js';
import { assertFixture, belongsToRun, isArrival, makePlan, parseConfig, publicKey,
  getTarget, requireThat, usesWeb } from './lib/config.js';
import { allVisibleTasks, answerTask, calendar, currentUser, getAssignments, getProfileRequest, getTasksRequest,
  ownProfile, photoTask, prepare, saveAnswer, tokenGrant, uploadPhoto, verifyIsolation, visibleTasks } from './lib/flows.js';
import { answerAttempts, arrivalLimitSkips, business, duplicates, integrityVerified, isolationFailures, iterations, journeys, lost,
  metricNames, successful, unverified } from './lib/metrics.js';

const values = { ...parseConfig(open('./.env.local')) };
for (const key of ['PROFILE_VUS', 'ARRIVAL_RATE', 'ARRIVAL_SECONDS', 'LOCAL_QUICK']) {
  if (__ENV[key]) values[key] = __ENV[key];
}
const scenario = __ENV.SCENARIO || 'static';
const profile = __ENV.PROFILE || 'smoke';
const target = getTarget(values);
const plan = makePlan(values, target, scenario, profile);
const hasWrite = ['save', 'idempotency', 'mixed'].includes(scenario);
const hasPhoto = ['photos', 'mixed'].includes(scenario);
const pool = { initialize: 'fresh', 'first-login-burst': 'first' }[scenario] || 'ready';
const fixturePath = './.local/' + target.run + '/inventory.json';
const accounts = scenario === 'static' ? [] : new SharedArray('load accounts', () => {
  const fixture = JSON.parse(open(fixturePath));
  requireThat(fixture.api === target.api && fixture.run === target.run, 'Fixture inventory does not match the target');
  return fixture.accounts;
});

function claims(token) {
  try { return JSON.parse(b64decode(token.split('.')[1], 'rawurl', 's')); } catch { return null; }
}

function validToken(token, account, seconds = 0) {
  const data = claims(token);
  return data?.role === 'authenticated' && data.sub === account.id && data.email === account.email &&
    data.app_metadata?.advent_load_run === target.run && data.iss === target.api + '/auth/v1' &&
    Number.isFinite(data.exp) && data.exp > Date.now() / 1000 + seconds;
}

const mime = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' };
const photo = hasPhoto ? (() => {
  const name = values.PHOTO_FILE || './.local/photo.jpg';
  requireThat(/^\.\/\.local\/[A-Za-z0-9_.-]+$/.test(name), 'PHOTO_FILE must be inside tests/load/.local');
  const extension = name.split('.').at(-1);
  const contents = new SharedArray('photo fixture', () => {
    const bytes = open(name, 'b');
    requireThat(mime[extension] && bytes.byteLength > 0 && bytes.byteLength <= 5 * 1024 * 1024,
      'Use a PNG, JPG or WebP image up to 5 MiB');
    return [b64encode(bytes)];
  });
  return () => ({ bytes: b64decode(contents[0]), extension, mime: mime[extension] });
})() : null;

const early = (threshold, delayAbortEval = '10s') => ({ threshold, abortOnFail: true, delayAbortEval });
const thresholds = {
  valid_requests: [early('rate>=0.99')],
  valid_iterations: [early('rate>=0.99', '30s')],
  request_timeouts: [early('rate<0.005')],
  successful_iterations: ['count>0'],
  isolation_failures: [early('count==0', '0s')],
};
if (scenario !== 'static') {
  thresholds['http_req_duration{kind:read}'] = [early('p(95)<1000')];
}
if (['sessions', 'first-login-burst'].includes(scenario)) thresholds['http_req_duration{kind:auth}'] = [early('p(95)<2000')];
if (usesWeb(scenario)) thresholds['http_req_duration{kind:static}'] = [early('p(95)<3000')];
if (hasWrite) {
  thresholds['http_req_duration{kind:save}'] = [early('p(95)<2000')];
  thresholds.lost_responses = [early('count==0', '0s')];
  thresholds.duplicate_responses = [early('count==0', '0s')];
  thresholds.unverified_responses = [early('count==0', '0s')];
}
if (scenario === 'mixed') {
  for (const action of ['task_view', 'save', 'photo']) thresholds['journey_actions{action:' + action + '}'] = ['count>=0'];
}
if (hasPhoto) thresholds['http_req_duration{kind:storage}'] = [early('p(95)<8000')];
if (isArrival(scenario)) {
  thresholds.dropped_iterations = [early('count==0')];
  thresholds.successful_iterations = ['count>=' + Math.ceil(plan.accounts * 0.99)];
}
if (plan.executor.executor === 'per-vu-iterations') thresholds.iterations = ['count==' + plan.accounts];

export const options = {
  scenarios: { [scenario]: plan.executor },
  thresholds,
  maxRedirects: 0,
  batchPerHost: 6,
  setupTimeout: '90s',
  summaryTrendStats: ['avg', 'min', 'med', 'p(50)', 'p(95)', 'p(99)', 'max'],
  systemTags: ['status', 'method', 'name', 'scenario', 'group', 'check', 'error_code', 'expected_response'],
  ...(target.env === 'production' ? { rps: 10 } : {}),
};

function attest(request) {
  if (target.env !== 'staging') return;
  if (scenario !== 'static') {
    requireThat(one(request('staging_api_marker', 'guard', 'GET', '/rest/v1/rpc/load_test_environment'),
      (data) => data === target.marker).ok, 'Supabase staging marker mismatch');
  }
  if (usesWeb(scenario)) {
    const marker = one(request('staging_web_marker', 'guard', 'GET', '/.well-known/advent-load-staging.txt',
      { auth: false, origin: target.app }), (_, response) => response.body.trim() === target.marker);
    requireThat(marker.ok, 'Web staging marker mismatch');
  }
}

function available(request, account, id, slug) {
  const assignments = getAssignments(request, account);
  if (!assignments.ok) return false;
  return one(getTasksRequest(request, assignments.data, id), (data) =>
    visibleTasks(data, assignments.data) && data.length === 1 && data[0]?.id === id && data[0].slug === slug).ok;
}

export function setup() {
  for (const metric of [answerAttempts, business, lost, duplicates, unverified, integrityVerified, isolationFailures]) metric.add(0);
  requireThat(!__ENV.LOAD_ADMIN_KEY, 'Remove LOAD_ADMIN_KEY before k6');
  const anonymous = client(target);
  if (scenario !== 'static') {
    requireThat(publicKey(target.key, claims), 'SUPABASE_PUBLIC_KEY must be an anon or publishable key');
  }
  attest(anonymous);
  if (scenario === 'static') return { indices: [] };

  const ids = new Set();
  const indices = [];
  const witnessIndices = [];
  for (let index = 0; index < accounts.length; index++) {
    const account = accounts[index];
    if (account.deleted) continue;
    assertFixture(account, target);
    requireThat(!ids.has(account.id), 'Duplicate account in fixture inventory');
    ids.add(account.id);
    if (account.pool === 'witness') witnessIndices.push(index);
    if (account.pool === pool && indices.length < plan.accounts) indices.push(index);
  }
  requireThat(witnessIndices.length === 2 && indices.length === plan.accounts,
    'Expected two witness accounts and enough distinct accounts for this scenario');

  for (const index of [...indices, ...witnessIndices]) {
    const account = accounts[index];
    const passwordLogin = scenario === 'first-login-burst' && account.pool === 'first';
    requireThat(passwordLogin ? typeof account.password === 'string' && account.password.length >= 20
      : validToken(account.access_token, account, plan.seconds + 30), 'Invalid fixture credentials or access token lifetime');
    if (scenario === 'sessions' && account.pool === 'ready') {
      requireThat(account.refresh_token, 'Missing test refresh token');
    }
  }

  const owner = accounts[witnessIndices[0]];
  const observer = accounts[witnessIndices[1]];
  const ownerRequest = client(target, owner.access_token);
  const observerRequest = client(target, observer.access_token);
  requireThat(currentUser(ownerRequest, owner, target) && currentUser(observerRequest, observer, target),
    'Witness authentication failed');
  requireThat(verifyIsolation(ownerRequest, observerRequest, owner), 'RLS witness checks failed');
  if (scenario === 'initialize') {
    const first = accounts[indices[0]];
    requireThat(getAssignments(client(target, first.access_token), first, 0).ok, 'Fresh pool has assignments');
  }
  if (['save', 'idempotency'].includes(scenario)) {
    requireThat(available(ownerRequest, owner, answerTask, 'task-02'), 'Wait for the normal opening of task-02');
  }
  if (scenario === 'photos') {
    requireThat(available(ownerRequest, owner, photoTask, 'task-07'), 'Wait for the normal opening of task-07');
  }
  return { indices, observerIndex: witnessIndices[1] };
}

const pause = (min, max) => { if (values.LOCAL_QUICK !== '1') sleep(min + Math.random() * (max - min)); };
let saveAttempted = false;
let photoAttempted = false;

function fresh(request, account, firstLogin) {
  if (!getAssignments(request, account, 0).ok) return false;
  if (!firstLogin) return prepare(request) && getAssignments(request, account).ok;
  return Boolean(calendar(request, account, { initialize: true, target }));
}

function freshAnswer(request, account) {
  return one(getTasksRequest(request, [], answerTask), (data) =>
    Array.isArray(data) && data.length === 1 && data[0]?.id === answerTask && data[0].slug === 'task-02').ok &&
    one(request('answer_before', 'read', 'GET',
      '/rest/v1/task_responses?select=id&user_id=eq.' + account.id + '&task_id=eq.' + answerTask),
    (data) => Array.isArray(data) && data.length === 0).ok;
}

function session(request, account) {
  if (!currentUser(request, account, target)) return false;
  pause(1, 3);
  const newSession = tokenGrant(client(target), 'refresh_token', { refresh_token: account.refresh_token },
    (data) => belongsToRun(data?.user, account, target) && validToken(data.access_token, account) &&
      typeof data.refresh_token === 'string' && data.refresh_token !== account.refresh_token);
  if (!newSession) return false;
  const refreshed = client(target, newSession.access_token);
  return currentUser(refreshed, account, target) &&
    one(getProfileRequest(refreshed, account), (data) => ownProfile(data, account)).ok;
}

function mixed(request, account, observer, vu, iteration) {
  const cold = iteration === 0 || Math.random() < 0.2;
  if (cold && (vu % 5 === 0 || iteration > 0) && !page(request, target, '/calendar')) return false;
  const loaded = calendar(request, account, { initialize: cold, auth: cold, target });
  if (!loaded) return false;
  const task = loaded.tasks[vu % (loaded.tasks.length || 1)];
  if (task && Math.random() < 0.7) {
    pause(4, 12);
    journeys.add(1, { action: 'task_view' });
    if (!one(getTasksRequest(request, loaded.assignments, task.id), (data) =>
      visibleTasks(data, loaded.assignments) && data.length === 1).ok) return false;
  }
  if (!saveAttempted && loaded.tasks.some((item) => item.id === answerTask && item.slug === 'task-02') &&
    (vu === 1 || Math.random() < 0.35)) {
    saveAttempted = true;
    pause(8, 20);
    journeys.add(1, { action: 'save' });
    if (!freshAnswer(request, account) || !saveAnswer(request, account, false)) return false;
  }
  if (!photoAttempted && loaded.tasks.some((item) => item.id === photoTask && item.slug === 'task-07') &&
    (vu === 1 || Math.random() < 0.05)) {
    photoAttempted = true;
    pause(5, 15);
    journeys.add(1, { action: 'photo' });
    if (!uploadPhoto(request, observer, target, photo(), vu === 1)) return false;
  }
  return true;
}

export function run(data) {
  const vu = exec.vu.idInTest;
  const iteration = exec.scenario.iterationInTest;
  const arrival = isArrival(scenario);
  // k6 may schedule a last tick at the exact end of a constant-rate window.
  if (arrival && iteration >= data.indices.length) {
    arrivalLimitSkips.add(1);
    return;
  }
  const account = accounts[data.indices[arrival ? iteration : vu - 1]];
  requireThat(scenario === 'static' || account, 'No distinct fixture for this VU or iteration');
  const request = client(target, account?.access_token);
  const observer = client(target, accounts[data.observerIndex]?.access_token);
  if (plan.window) pause(0, plan.window);
  let ok;
  switch (scenario) {
    case 'static':
      ok = page(request, target, '/');
      pause(20, 40);
      break;
    case 'read':
      ok = Boolean(calendar(request, account, { target }));
      pause(20, 40);
      break;
    case 'tasks': {
      const assignments = getAssignments(request, account);
      if (assignments.ok) pause(4, 12);
      ok = assignments.ok && one(getTasksRequest(request, assignments.data), (data) =>
        allVisibleTasks(data, assignments.data)).ok;
      pause(16, 28);
      break;
    }
    case 'initialize':
      ok = fresh(request, account, false);
      break;
    case 'save':
    case 'idempotency':
      pause(8, 20);
      ok = freshAnswer(request, account) && saveAnswer(request, account, scenario === 'idempotency', () => pause(1, 3));
      break;
    case 'photos':
      pause(5, 15);
      ok = available(request, account, photoTask, 'task-07') && uploadPhoto(request, observer, target, photo(), vu <= 10);
      break;
    case 'sessions':
      ok = session(request, account);
      break;
    case 'mixed':
      ok = mixed(request, account, observer, vu, exec.vu.iterationInScenario);
      pause(23, 42);
      break;
    case 'open-burst':
      ok = (iteration % 5 !== 0 || page(request, target, '/calendar')) &&
        Boolean(calendar(request, account, { initialize: true, auth: true, target }));
      break;
    case 'first-login-burst': {
      const login = tokenGrant(client(target), 'password', { email: account.email, password: account.password },
        (data) => belongsToRun(data?.user, account, target) && validToken(data.access_token, account));
      ok = login && fresh(client(target, login.access_token), account, true);
      break;
    }
  }
  if (ok) successful.add(1);
  iterations.add(Boolean(ok));
}

export function handleSummary(data) {
  const { metrics } = data;
  const durations = Object.fromEntries(Object.entries(metrics).filter(([name]) => name.startsWith('http_req_duration'))
    .map(([name, metric]) => [name, metric.values]));
  const endedAt = Date.now();
  const summary = {
    startedAt: new Date(endedAt - data.state.testRunDurationMs).toISOString(),
    endedAt: new Date(endedAt).toISOString(),
    target: target.env, scenario, profile, planned: plan.executor, expectedAccounts: scenario === 'static' ? 0 : plan.accounts,
    elapsedMs: data.state.testRunDurationMs, durations,
    metrics: Object.fromEntries(metricNames.map((name) => [name, metrics[name]?.values ?? { count: 0 }])),
    actions: Object.fromEntries(Object.entries(metrics).filter(([name]) => name.startsWith('journey_actions{'))
      .map(([name, metric]) => [name, metric.values.count || 0])),
    thresholds: Object.fromEntries(Object.entries(metrics).filter(([, metric]) => metric.thresholds)
      .map(([name, metric]) => [name, metric.thresholds])),
  };
  const result = JSON.stringify(summary, null, 2) + '\n';
  return { stdout: result, ['tests/load/.local/' + target.run + '/' + scenario + '-' + profile + '.summary.json']: result };
}
