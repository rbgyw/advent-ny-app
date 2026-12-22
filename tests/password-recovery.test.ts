import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { generatePassword } from '../src/utils/generate-password';
import { captureRecoveryLink, takeRecoveryHash } from '../src/lib/recovery-link';
import { createAuthFetch, observeAuthResponse, withRecoverySession } from '../src/lib/auth-transport';
import { useAuthStore } from '../src/stores/auth';

const mocks = vi.hoisted(() => ({ requestPassword: vi.fn() }));
vi.mock('../src/services/auth.service', () => ({ authService: mocks }));

beforeEach(() => {
  setActivePinia(createPinia());
  sessionStorage.clear();
  history.replaceState(null, '', '/');
  vi.resetAllMocks();
});
const hash = 'pkce_' + 'a'.repeat(64);

describe('recovery link', () => {
  it('removes fragment and returns hash only once', () => {
    history.replaceState(null, '', '/auth/password/setup#token_hash=' + hash);
    captureRecoveryLink();
    expect(location.href).not.toContain(hash);
    expect(takeRecoveryHash()).toBe(hash);
    expect(takeRecoveryHash()).toBe('');
  });
  it.each(['?token_hash=' + hash, '#access_token=fake&refresh_token=fake&type=recovery', '#token_hash=broken', '?code=fake'])('rejects URL session or unexpected credential: %s', part => {
    history.replaceState(null, '', '/auth/password/setup' + part);
    captureRecoveryLink();
    expect(location.pathname).toBe('/auth/password/setup');
    expect(location.search + location.hash).toBe('');
    expect(takeRecoveryHash()).toBe('');
  });
});

describe('password generation', () => {
  it('generates exactly eight characters with required classes using Web Crypto', () => {
    const spy = vi.spyOn(crypto, 'getRandomValues');
    const random = Array.from({ length: 64 }, () => generatePassword());
    expect(spy).toHaveBeenCalled();
    for (const password of random) {
      expect(password).toMatch(/^[a-zA-Z0-9!@]{8}$/);
      expect(password).toMatch(/[A-Z]/);
      expect(password).toMatch(/[a-z]/);
      expect(password).toMatch(/[0-9]/);
      expect(password).toMatch(/[!@]/);
    }
    expect(new Set(random).size).toBe(64);
  });
});

describe('request link', () => {
  it('normalizes email and blocks concurrent / repeated requests without touching OTP', async () => {
    const store = useAuthStore();
    store.emailDraft = ' AUDIT@GEROPHARM.COM ';
    const otp = JSON.stringify(store.otp);
    let resolve!: (value: unknown) => void;
    mocks.requestPassword.mockReturnValue(new Promise(r => { resolve = r; }));
    const first = store.requestPassword();
    expect(await store.requestPassword()).toBeUndefined();
    resolve({ error: null });
    expect(await first).toEqual({ error: null });
    expect(mocks.requestPassword).toHaveBeenCalledExactlyOnceWith('audit@geropharm.com');
    expect(store.recoveryLimitUntil).toBeGreaterThanOrEqual(Date.now() + 59_000);
    expect(JSON.stringify(store.otp)).toBe(otp);
    setActivePinia(createPinia());
    expect(useAuthStore().recoveryLimitUntil).toBe(store.recoveryLimitUntil);
  });
  it.each([{ code: 'user_not_found', status: 404 }, { status: 400 }])('returns neutral acceptance for account-specific denials', async error => {
    const store = useAuthStore();
    store.emailDraft = 'audit@geropharm.com';
    mocks.requestPassword.mockResolvedValue({ error });
    expect(await store.requestPassword()).toEqual({ error: null });
  });
  it('rejects invalid addresses and respects longer rate limits', async () => {
    const store = useAuthStore();
    store.emailDraft = 'outside@example.org';
    expect((await store.requestPassword())?.error).toContain('@geropharm.com');
    expect(mocks.requestPassword).not.toHaveBeenCalled();
    store.emailDraft = 'audit@geropharm.com';
    mocks.requestPassword.mockResolvedValue({ error: { status: 429, message: 'you can only request this after 120 seconds' } });
    expect((await store.requestPassword())?.error).toContain('Слишком много');
    expect(store.recoveryLimitUntil).toBeGreaterThan(Date.now() + 119_000);
  });
});

describe('recovery transport', () => {
  const url = 'http://127.0.0.1:54321';
  it('rejects a switched bearer without sending a password update', async () => {
    const network = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', network);
    const authFetch = createAuthFetch(url);
    const call = (token: string) => authFetch(url + '/auth/v1/user', { method: 'PUT', headers: { Authorization: 'Bearer ' + token } });
    const blocked = await withRecoverySession('confirmed', () => call('other'));
    expect(blocked.status).toBe(401);
    expect(network).not.toHaveBeenCalled();
    const allowed = await withRecoverySession('confirmed', () => call('confirmed'));
    expect(allowed.status).toBe(200);
    expect(network).toHaveBeenCalledTimes(1);
    // Guard is only active during the verified password update.
    await call('later');
    expect(network).toHaveBeenCalledTimes(2);
  });
  it('allows a slow verified password PUT to finish after the normal 15 second timeout', async () => {
    vi.useFakeTimers();
    try {
      vi.stubGlobal('fetch', vi.fn((_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((resolve, reject) => {
          const timer = setTimeout(() => resolve(new Response('{}', { status: 200 })), 20_000);
          init?.signal?.addEventListener('abort', () => {
            clearTimeout(timer);
            reject(new DOMException('aborted', 'AbortError'));
          }, { once: true });
        })));
      const authFetch = createAuthFetch(url);
      const recovery = withRecoverySession('confirmed', () => authFetch(url + '/auth/v1/user', {
        method: 'PUT', headers: { Authorization: 'Bearer confirmed' },
      }));
      await vi.advanceTimersByTimeAsync(20_000);
      expect((await recovery).status).toBe(200);
      const ordinary = authFetch(url + '/auth/v1/otp', { method: 'POST' });
      const rejection = expect(ordinary).rejects.toMatchObject({ name: 'AbortError' });
      await vi.advanceTimersByTimeAsync(15_000);
      await rejection;
    } finally { vi.useRealTimers(); vi.unstubAllGlobals(); }
  });
  it('recognizes same_password only from an authorized recovery PUT with exact native code and 422 status', async () => {
    const authFetch = createAuthFetch(url);
    for (const [status, body, expected] of [
      [422, { code: 'same_password' }, true],
      [422, { error_code: 'same_password' }, true],
      [422, { code: 'weak_password', error_code: 'same_password' }, false],
      [422, { code: 'weak_password', message: 'same_password' }, false],
      [400, { code: 'same_password' }, false],
    ] as const) {
      vi.stubGlobal('fetch', vi.fn(async () => Response.json(body, { status })));
      const observation = observeAuthResponse('/user:recovery');
      const callback = vi.fn();
      try {
        await withRecoverySession('confirmed', () => authFetch(url + '/auth/v1/user', {
          method: 'PUT', headers: { Authorization: 'Bearer confirmed' },
        }), callback);
        expect(Boolean(observation.response.samePassword)).toBe(expected);
        expect(callback).toHaveBeenCalledTimes(expected ? 1 : 0);
      } finally { observation.finish(); vi.unstubAllGlobals(); }
    }
  });
  it('keeps recovery and OTP verification observations separate', async () => {
    vi.stubGlobal('fetch', vi.fn(async (_: string, init: RequestInit) =>
      new Response('{}', { status: JSON.parse(init.body as string).type === 'recovery' ? 429 : 200 })));
    const authFetch = createAuthFetch(url);
    const otp = observeAuthResponse('/verify');
    const recovery = observeAuthResponse('/verify:recovery');
    try {
      await authFetch(url + '/auth/v1/verify', { method: 'POST', body: JSON.stringify({ type: 'recovery' }) });
      await authFetch(url + '/auth/v1/verify', { method: 'POST', body: JSON.stringify({ type: 'email' }) });
      expect(otp.response.status).toBe(200);
      expect(recovery.response.status).toBe(429);
    } finally { otp.finish(); recovery.finish(); }
  });
});
