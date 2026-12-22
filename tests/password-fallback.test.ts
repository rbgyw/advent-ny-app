import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import type { User } from '@supabase/supabase-js';
import { classifyAuthError } from '../src/utils/auth-errors';
import { createAuthFetch, observeAuthResponse } from '../src/lib/auth-transport';
import { useAuthStore } from '../src/stores/auth';

const mock = vi.hoisted(() => ({ loginWithPassword: vi.fn(), login: vi.fn(), register: vi.fn(), verifyEmailCode: vi.fn() }));
vi.mock('../src/services/auth.service', () => ({ authService: mock }));
const email = 'password-test@geropharm.com';
const user = { id: '00000000-0000-4000-8000-000000000001', email } as User;
const password = 'Synthetic-password-42';

beforeEach(() => {
  setActivePinia(createPinia());
  sessionStorage.clear();
  vi.resetAllMocks();
});

describe('password login', () => {
  it('uses the existing account and leaves OTP context unchanged, rejecting concurrent requests', async () => {
    const store = useAuthStore();
    store.otp.cooldowns[email] = Date.now() + 60_000;
    const otp = JSON.stringify(store.otp);
    let complete!: (value: unknown) => void;
    mock.loginWithPassword.mockReturnValue(new Promise(resolve => { complete = resolve; }));
    const first = store.loginWithPassword(` ${email.toUpperCase()} `, password);
    expect(await store.loginWithPassword(email, password)).toBe(false);
    expect(await store.requestEmailCode('login', email)).toBe(false);
    complete({ data: { session: { user } }, error: null });
    expect(await first).toBe(true);
    expect(store.user?.id).toBe(user.id);
    expect(JSON.stringify(store.otp)).toBe(otp);
    expect(mock.loginWithPassword).toHaveBeenCalledExactlyOnceWith(email, password);
    expect(mock.login).not.toHaveBeenCalled();
    expect(mock.register).not.toHaveBeenCalled();
    expect(JSON.stringify(store.$state)).not.toContain(password);
  });

  it('rejects invalid credentials without signup or OTP and does not log the password', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mock.loginWithPassword.mockResolvedValue({ data: { session: null }, error: { status: 400, code: 'user_not_found', message: password } });
    const store = useAuthStore();
    expect(await store.loginWithPassword(email, password)).toBe(false);
    expect(store.passwordError).toBe('Неверная почта или пароль.');
    expect(store.user).toBeNull();
    expect(mock.login).not.toHaveBeenCalled();
    expect(mock.register).not.toHaveBeenCalled();
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/Synthetic-password-42|user_not_found|password-test@/);
    expect(store.operation).toBeNull();
  });

  it('keeps rate limiting separate from OTP', async () => {
    mock.loginWithPassword.mockResolvedValue({ error: { status: 429 }, data: { session: null } });
    const store = useAuthStore();
    const otp = JSON.stringify(store.otp);
    await store.loginWithPassword(email, password);
    expect(store.passwordLimitUntil).toBeGreaterThan(Date.now());
    expect(await store.loginWithPassword(email, password)).toBe(false);
    expect(mock.loginWithPassword).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(store.otp)).toBe(otp);
  });
});

describe('password error classification', () => {
  it.each(['invalid_credentials', 'user_not_found', 'email_not_confirmed'])('masks %s', code => {
    expect(classifyAuthError({ code, status: 400 }, 'password')).toEqual({ category: 'invalid_credentials', message: 'Неверная почта или пароль.' });
  });
  it('distinguishes timeout, network, server, hook and rate limit', () => {
    expect(classifyAuthError({}, 'password', { failure: 'timeout', status: 200 }).category).toBe('timeout');
    expect(classifyAuthError({}, 'password', { failure: 'network' }).category).toBe('network');
    expect(classifyAuthError({ status: 503 }, 'password').category).toBe('server');
    expect(classifyAuthError({ code: 'hook_timeout', status: 422 }, 'password').category).toBe('hook');
    expect(classifyAuthError({ status: 429 }, 'password', { retryAfterMs: 120_000 }).retryAfterMs).toBe(120_000);
    expect(classifyAuthError({ code: 'otp_expired', status: 403 }, 'verify').category).toBe('invalid_code');
  });
});

describe('token transport', () => {
  it('does not mix refresh and password observations', async () => {
    const url = 'http://127.0.0.1:54321';
    const refresh = observeAuthResponse('/token');
    const login = observeAuthResponse('/token?grant_type=password');
    vi.stubGlobal('fetch', vi.fn(async (input: string) => new Response('{}', { status: input.includes('password') ? 429 : 200 })));
    try {
      const fetchAuth = createAuthFetch(url);
      await Promise.all([fetchAuth(`${url}/auth/v1/token?grant_type=password`), fetchAuth(`${url}/auth/v1/token?grant_type=refresh_token`)]);
      expect(login.response.status).toBe(429);
      expect(refresh.response.status).toBe(200);
      expect(fetch).toHaveBeenCalledTimes(2);
    } finally { refresh.finish(); login.finish(); }
  });
});
