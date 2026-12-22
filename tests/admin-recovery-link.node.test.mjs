import test from 'node:test';
import assert from 'node:assert/strict';
import { createAdminRecoveryLinkHandler } from '../supabase/functions/admin-recovery-link/index.ts';

const url = 'https://spgwnckgkziiqvgmrxbm.supabase.co';
const target = 'https://geropharm-advent.ru/auth/password/setup';
const key = 'synthetic-service-role-key';
const secret = 'sb_secret_synthetic_test_only';
const email = 'participant@example.com';
const token = 'synthetic_recovery_hash_12345678901234567890';
const goodResponse = {
  id: '00000000-0000-4000-8000-000000000001',
  email, email_confirmed_at: '2026-12-01T10:00:00Z', is_anonymous: false,
  verification_type: 'recovery', redirect_to: target, hashed_token: token,
  action_link: 'https://not-returned.invalid', email_otp: '123456',
};
function fixture(response = Response.json(goodResponse), overrides = {}) {
  const calls = [];
  const env = { SUPABASE_URL: url, SUPABASE_SERVICE_ROLE_KEY: key,
    SUPABASE_SECRET_KEYS: JSON.stringify({ default: secret }), ...overrides };
  const handler = createAdminRecoveryLinkHandler(name => env[name], async (input, init) => {
    calls.push({ input, init });
    if (response instanceof Error) throw response;
    return response;
  });
  const call = (body = { email }, authorization = `Bearer ${key}`, method = 'POST', apikey = '') =>
    handler(new Request('https://test.invalid', {
      method, headers: { authorization, apikey, 'content-type': 'application/json' },
      ...(method === 'POST' && { body: JSON.stringify(body) }),
    }));
  return { calls, call };
}

test('generates only a native recovery link and returns only email and custom link', async () => {
  const { calls, call } = fixture();
  const response = await call({ email: '  PARTICIPANT@example.com ' });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('cache-control'), /no-store/);
  assert.deepEqual(await response.json(), { email, link: `${target}#token_hash=${token}` });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].input.origin + calls[0].input.pathname, url + '/auth/v1/admin/generate_link');
  assert.equal(calls[0].input.searchParams.get('redirect_to'), target);
  assert.deepEqual(JSON.parse(calls[0].init.body), { type: 'recovery', email, redirect_to: target });
  assert.equal(calls[0].init.redirect, 'error');
  assert.equal(calls[0].init.headers.authorization, `Bearer ${key}`);
});

test('rejects anonymous, normal user, forged privileged JWT and empty credentials before calling Auth', async () => {
  for (const header of ['', 'Bearer anon-key', 'Bearer user-jwt', 'Bearer forged.service_role.jwt']) {
    const { call, calls } = fixture();
    assert.equal((await call({ email }, header)).status, 403);
    assert.equal(calls.length, 0);
  }
});

test('requires POST and exact project configuration', async () => {
  const wrongProject = fixture(Response.json(goodResponse), { SUPABASE_URL: 'https://other.invalid' });
  assert.equal((await wrongProject.call()).status, 503);
  assert.equal(wrongProject.calls.length, 0);
  const missingKey = fixture(Response.json(goodResponse), { SUPABASE_SERVICE_ROLE_KEY: '' });
  assert.equal((await missingKey.call()).status, 503);
  const { call, calls } = fixture();
  assert.equal((await call({ email }, `Bearer ${key}`, 'GET')).status, 405);
  assert.equal(calls.length, 0);
});

test('rejects malformed or extra fields and redirect/type injection', async () => {
  for (const body of [null, [], {}, { email: 'bad' }, { email: 'a@b.c\r\n' },
    { email: 'a..b@example.com' }, { email, type: 'magiclink' },
    { email, redirect_to: 'https://evil.invalid' }, { email: [email] }]) {
    const { call, calls } = fixture();
    assert.equal((await call(body)).status, 400);
    assert.equal(calls.length, 0);
  }
});

test('unknown user and rate limit are returned without creating accounts or retrying', async () => {
  for (const [status, code] of [[404, 'user_not_found'], [429, 'rate_limited']]) {
    const { call, calls } = fixture(Response.json({ message: 'do not reveal details' }, { status }));
    const response = await call();
    assert.equal(response.status, status);
    assert.deepEqual(await response.json(), { error: code });
    assert.equal(calls.length, 1);
  }
});

test('never releases links for mismatched, unconfirmed, anonymous or banned users', async () => {
  for (const overrides of [{ email: 'other@example.com' }, { email_confirmed_at: null },
    { is_anonymous: true }, { banned_until: '2099-01-01T00:00:00Z' }, { id: '' }]) {
    const { call } = fixture(Response.json({ ...goodResponse, ...overrides }));
    const response = await call();
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { error: 'account_not_eligible' });
  }
});

test('requires expected recovery type, redirect and token format', async () => {
  for (const overrides of [{ verification_type: 'magiclink' },
    { redirect_to: 'https://evil.invalid' }, { hashed_token: 'bad#hash' },
    { hashed_token: undefined }]) {
    const { call } = fixture(Response.json({ ...goodResponse, ...overrides }));
    const response = await call();
    assert.equal(response.status, 502);
    assert.deepEqual(await response.json(), { error: 'unexpected_auth_response' });
  }
});

test('does not expose server errors or retry an uncertain Auth request', async () => {
  const { call, calls } = fixture(new Error('private data: ' + key + ' ' + token));
  const response = await call();
  assert.equal(response.status, 502);
  assert.deepEqual(await response.json(), { error: 'recovery_unavailable' });
  assert.equal(calls.length, 1);
});

test('new Dashboard authenticates the exact default secret on apikey without a JWT', async () => {
  const { call, calls } = fixture();
  const response = await call({ email }, '', 'POST', secret);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { email, link: `${target}#token_hash=${token}` });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.headers.authorization, `Bearer ${key}`);
});

test('secret authentication fails closed for wrong keys, wrong headers or malformed configuration', async () => {
  for (const apiKey of ['', 'sb_publishable_example', 'sb_secret_wrong', key]) {
    const { call, calls } = fixture();
    assert.equal((await call({ email }, '', 'POST', apiKey)).status, 403);
    assert.equal(calls.length, 0);
  }
  const wrongHeader = fixture();
  assert.equal((await wrongHeader.call({ email }, `Bearer ${secret}`, 'POST')).status, 403);
  for (const config of ['', 'not json', 'null', '[]', '{"default":""}',
    '{"default":"sb_publishable_example"}', '{"other":"sb_secret_synthetic_test_only"}']) {
    const { call, calls } = fixture(Response.json(goodResponse), { SUPABASE_SECRET_KEYS: config });
    assert.equal((await call({ email }, '', 'POST', secret)).status, 403);
    assert.equal(calls.length, 0);
  }
});
