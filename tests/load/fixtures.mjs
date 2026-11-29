import { chmod, mkdir, open, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { assertFixture, belongsToRun, fixtureEmail, getTarget, parseConfig, publicKey, requireThat } from './lib/config.js';

const here = import.meta.dirname;
const values = parseConfig(await readFile(join(here, '.env.local'), 'utf8'));
const target = getTarget(values);
const mode = process.argv[2];
const pool = process.argv[3];
const count = Number(process.argv[4]);
const ledger = join(here, '.local', target.run, 'inventory.json');
const delay = Number(process.env.LOAD_FIXTURE_INTERVAL_MS || 300);
const admin = process.env.LOAD_ADMIN_KEY;
const decode = (token) => {
  try { return JSON.parse(Buffer.from(token.split('.')[1], 'base64url')); } catch { return null; }
};

function api(method, path, { token, body, privileged = false } = {}) {
  const key = privileged ? admin : target.key;
  const bearer = privileged ? (key.startsWith('sb_secret_') ? null : key) : token;
  return fetch(target.api + path, {
    method, redirect: 'error', signal: AbortSignal.timeout(15000),
    headers: {
      apikey: key, ...(bearer ? { Authorization: 'Bearer ' + bearer } : {}),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function data(response, label) {
  requireThat(response.ok, label + ': HTTP ' + response.status);
  const body = await response.text();
  return body ? JSON.parse(body) : null;
}

const request = async (method, path, options, label) => data(await api(method, path, options), label);

async function attest() {
  requireThat(['staging', 'local'].includes(target.env), 'Fixture management is disabled on production');
  requireThat(publicKey(target.key, decode), 'A public API key is required');
  const expected = target.env === 'staging' ? target.marker : values.LOCAL_DB_MARKER;
  requireThat(/^[a-f0-9]{32}$/.test(expected), 'Install a staging/local database marker before using fixture management');
  const marker = await request('GET', '/rest/v1/rpc/load_test_environment', {}, 'Database marker');
  requireThat(marker === expected, 'Database marker mismatch');
}

async function load() {
  let result;
  try {
    result = JSON.parse(await readFile(ledger, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT' || mode !== 'prepare') throw error;
    result = { api: target.api, run: target.run, accounts: [] };
  }
  requireThat(result.api === target.api && result.run === target.run && Array.isArray(result.accounts),
    'Inventory is bound to another project or run');
  const ids = new Set();
  for (const account of result.accounts) {
    requireThat(account.email === fixtureEmail(target, account.index), 'Inventory email mismatch');
    if (!account.id) continue;
    assertFixture(account, target);
    requireThat(!ids.has(account.id), 'Duplicate inventory ID');
    ids.add(account.id);
  }
  return result;
}

async function persist(inventory) {
  await mkdir(dirname(ledger), { recursive: true, mode: 0o700 });
  const temporary = ledger + '.tmp';
  await writeFile(temporary, JSON.stringify(inventory) + '\n', { mode: 0o600 });
  await chmod(temporary, 0o600);
  await rename(temporary, ledger);
}

async function recover(account) {
  // A previously interrupted admin POST may have created the account.
  for (let page = 1; ; page++) {
    const result = await request('GET', '/auth/v1/admin/users?page=' + page + '&per_page=100',
      { privileged: true }, 'Recover interrupted fixture');
    requireThat(Array.isArray(result?.users), 'Unexpected Auth admin user list');
    const match = result.users.find((item) => item.email === account.email);
    if (match) {
      requireThat(belongsToRun(match, { ...account, id: match.id }, target), 'Email belongs to an unrelated account');
      return match;
    }
    if (result.users.length < 100) return null;
  }
}

async function signIn(account) {
  const session = await request('POST', '/auth/v1/token?grant_type=password',
    { body: { email: account.email, password: account.password } }, 'Test password grant');
  requireThat(belongsToRun(session?.user, account, target) && session.access_token && session.refresh_token,
    'Auth returned an unexpected fixture identity');
  account.access_token = session.access_token;
  account.refresh_token = session.refresh_token;
}

async function prepare(inventory) {
  requireThat(['ready', 'fresh', 'first', 'witness'].includes(pool) && Number.isInteger(count) &&
    count >= 1 && count <= 3000 && (pool !== 'witness' || count === 2), 'Use prepare <ready|fresh|first|witness> <count>');
  requireThat(target.passwordAuth, 'Confirm the isolated test password mechanism before provisioning');
  requireThat(!inventory.accounts.some((account) => account.deleted), 'Choose a new RUN_ID after cleanup');
  const selected = inventory.accounts.filter((account) => account.pool === pool);
  requireThat(selected.length <= count, 'Refusing to shrink a fixture pool');
  for (let slot = 0; slot < count; slot++) {
    let account = selected[slot];
    const interrupted = Boolean(account && !account.id);
    if (!account) {
      const index = Math.max(-1, ...inventory.accounts.map((item) => item.index)) + 1;
      account = { index, pool, email: fixtureEmail(target, index), password: randomBytes(30).toString('base64url') };
      inventory.accounts.push(account);
      await persist(inventory);
    }
    if (!account.id) {
      const recovered = interrupted ? await recover(account) : null;
      const result = recovered || await request('POST', '/auth/v1/admin/users', {
        privileged: true,
        body: {
          email: account.email, password: account.password, email_confirm: true,
          app_metadata: { advent_load_run: target.run },
          user_metadata: { full_name: 'Advent load test', workplace: 'Test' },
        },
      }, 'Create confirmed fixture');
      const user = result.user || result;
      requireThat(belongsToRun(user, { ...account, id: user.id }, target), 'Auth created an unexpected fixture identity');
      account.id = user.id;
      await persist(inventory);
    }
    if (pool !== 'first' && !(decode(account.access_token)?.exp > Date.now() / 1000 + 60)) {
      await signIn(account);
      await persist(inventory);
    }
    if (['ready', 'witness'].includes(pool) && !account.prepared) {
      await request('POST', '/rest/v1/rpc/prepare_advent_calendar',
        { token: account.access_token, body: {} }, 'Prepare fixture calendar');
      account.prepared = true;
      await persist(inventory);
    }
    if ((slot + 1) % 100 === 0 || slot + 1 === count) console.log(pool + ': ' + (slot + 1) + '/' + count);
    await wait(delay);
  }
}

async function renew(inventory) {
  requireThat(target.passwordAuth && ['all', 'ready', 'fresh', 'witness'].includes(pool), 'Use renew <all|ready|fresh|witness>');
  for (const account of inventory.accounts) {
    if (account.deleted || !account.id || account.pool === 'first' || (pool !== 'all' && pool !== account.pool)) continue;
    await signIn(account);
    await persist(inventory);
    await wait(delay);
  }
  console.log('Renewed selected test sessions');
}

async function seed(inventory) {
  const owner = inventory.accounts.find((account) => account.pool === 'witness' && account.prepared && !account.deleted);
  requireThat(owner, 'Prepare the two witness accounts first');
  const token = owner.access_token;
  const tasks = await request('GET', '/rest/v1/tasks?select=id,slug&id=eq.2', { token }, 'Read witness task');
  requireThat(tasks.length === 1 && tasks[0].slug === 'task-02', 'Wait until task-02 opens normally');
  const saved = await request('POST', '/rest/v1/rpc/save_task_progress',
    { token, body: { p_task_id: 2, p_response: { solved: true }, p_complete: true } }, 'Seed witness answer');
  requireThat(saved?.task_id === 2 && saved.status === 'completed' && saved.response?.solved === true, 'Witness answer failed');
  console.log('Seeded positive control for response RLS');
}

async function cleanup(inventory, apply) {
  requireThat(!apply || pool === target.run, 'Confirm cleanup with the exact RUN_ID');
  for (const account of inventory.accounts) {
    if (account.deleted) continue;
    if (!account.id) {
      const recovered = await recover(account);
      if (!recovered) continue;
      account.id = recovered.id;
      if (apply) await persist(inventory);
    }
    assertFixture(account, target);
    const path = '/auth/v1/admin/users/' + account.id;
    const response = await api('GET', path, { privileged: true });
    if (response.status === 404) {
      // The account may have been deleted before a previous cleanup checkpoint.
      if (apply) {
        account.deleted = true;
        await persist(inventory);
      }
      continue;
    }
    const result = await data(response, 'Verify fixture before cleanup');
    requireThat(belongsToRun(result.user || result, account, target), 'Cleanup refused for an unrelated account');
    const objects = await request('POST', '/rest/v1/rpc/load_test_attachment_paths', {
      privileged: true, body: { p_user_id: account.id, p_run_id: target.run, p_email: account.email },
    }, 'Inventory fixture attachments');
    requireThat(Array.isArray(objects) && objects.every((object) => object.expected_name === true &&
      typeof object.storage_path === 'string' && object.storage_path.length > 0), 'Found an attachment without the run marker');
    console.log((apply ? 'Cleanup' : 'Preview') + ' fixture #' + account.index + ', objects: ' + objects.length);
    if (!apply) {
      await wait(delay);
      continue;
    }
    if (objects.length) {
      await request('DELETE', '/storage/v1/object/task-attachments', {
        privileged: true, body: { prefixes: objects.map((item) => item.storage_path) },
      }, 'Delete exact fixture storage paths');
    }
    await request('DELETE', path, { privileged: true }, 'Delete verified fixture');
    account.deleted = true;
    delete account.access_token;
    delete account.refresh_token;
    delete account.password;
    await persist(inventory);
    await wait(delay);
  }
}

let lock;
try {
  requireThat(Number.isInteger(delay) && delay >= 100 && delay <= 60_000, 'Invalid LOAD_FIXTURE_INTERVAL_MS');
  requireThat(['prepare', 'renew', 'seed-witness', 'preview-cleanup', 'cleanup'].includes(mode), 'Unknown fixture command');
  if (['prepare', 'preview-cleanup', 'cleanup'].includes(mode)) {
    requireThat(typeof admin === 'string' && (admin.startsWith('sb_secret_') || decode(admin)?.role === 'service_role'),
      'Use a staging-only LOAD_ADMIN_KEY for fixture administration');
  }
  await attest();
  await mkdir(dirname(ledger), { recursive: true, mode: 0o700 });
  lock = await open(ledger + '.lock', 'wx', 0o600);
  const inventory = await load();
  if (mode === 'prepare') await prepare(inventory);
  if (mode === 'renew') await renew(inventory);
  if (mode === 'seed-witness') await seed(inventory);
  if (mode === 'preview-cleanup' || mode === 'cleanup') await cleanup(inventory, mode === 'cleanup');
} catch (error) {
  console.error('Fixture operation stopped. ' + error.message);
  process.exitCode = 1;
}
finally {
  if (lock) {
    await lock.close();
    await unlink(ledger + '.lock');
  }
}
