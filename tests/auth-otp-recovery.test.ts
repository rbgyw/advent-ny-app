import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session, User } from '@supabase/supabase-js';
import { createAuthFetch, observeAuthResponse } from '../src/lib/auth-transport';
import { createAuthStorage } from '../src/lib/auth-storage';
import { authService } from '../src/services/auth.service';
import { useAuthStore } from '../src/stores/auth';
import { classifyAuthError, uncertainOtpMessage } from '../src/utils/auth-errors';

vi.mock('../src/services/auth.service', () => ({ authService: {
  register: vi.fn(), login: vi.fn(), resendEmailCode: vi.fn(), verifyEmailCode: vi.fn(),
  waitForInitialization: vi.fn(), getCurrentUser: vi.fn(), onAuthStateChange: vi.fn(),
} }));

const email = 'qa+auth@geropharm.com';
const nextEmail = 'qa+next@geropharm.com';
const code = '736491';
const user = { id: 'unit-test', email } as User;
const session = { user } as Session;
const sent = { data: { session: null, user: null }, error: null };
const signupDetails = { fullName: 'Тест', workplace: 'Другое', consent: true };

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

beforeEach(() => {
  sessionStorage.clear();
  vi.resetAllMocks();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  setActivePinia(createPinia());
});

describe('OTP state and single-flight requests', () => {
  it('opens the code form after initial success with null session and user', async () => {
    vi.mocked(authService.register).mockResolvedValue(sent);
    const store = useAuthStore();
    expect(await store.requestEmailCode('register', email, signupDetails)).toBe(true);
    expect(authService.register).toHaveBeenCalledWith(email, signupDetails);
    expect(store.otp.pending).toMatchObject({ email, mode: 'register', result: 'sent', screen: 'code' });
    expect(store.user).toBeNull();
    expect(store.operation).toBeNull();
  });

  it('keeps an uncertain attempt and verifies the original recipient without resending', async () => {
    vi.mocked(authService.register).mockRejectedValue(new TypeError('Failed to fetch'));
    vi.mocked(authService.verifyEmailCode).mockResolvedValue({ data: { user, session }, error: null });
    const store = useAuthStore();
    store.registrationDraft = { email, ...signupDetails };
    await store.requestEmailCode('register', email, signupDetails);
    expect(store.error).toBe(uncertainOtpMessage);
    expect(store.registrationDraft).toEqual({ email, ...signupDetails });
    expect(store.otp.pending).toMatchObject({ email, result: 'uncertain', screen: 'form' });
    store.openOtp();
    expect(store.otp.pending).toMatchObject({ email, result: 'uncertain', screen: 'code' });
    expect(store.error).toBeNull();
    expect(await store.verifyEmailCode(nextEmail, code)).toEqual({ success: false, invalidCode: false });
    expect((await store.verifyEmailCode(email, code)).success).toBe(true);
    expect(authService.register).toHaveBeenCalledTimes(1);
    expect(authService.resendEmailCode).not.toHaveBeenCalled();
    expect(authService.verifyEmailCode).toHaveBeenCalledExactlyOnceWith(email, code);
    expect(store.otp.pending).toBeNull();
  });

  it('blocks concurrent attempts and a late completion after the old context is cleared', async () => {
    const inflight = deferred<typeof sent>();
    vi.mocked(authService.register).mockReturnValueOnce(inflight.promise);
    vi.mocked(authService.login).mockResolvedValue(sent);
    const store = useAuthStore();
    const first = store.requestEmailCode('register', email, signupDetails);
    expect(await store.requestEmailCode('register', email, signupDetails)).toBe(false);
    expect(await store.requestEmailCode('login', nextEmail)).toBe(false);
    expect(await store.resendEmailCode(email)).toBe(false);
    expect((await store.verifyEmailCode(email, code)).success).toBe(false);
    store.clearOtp();
    inflight.resolve(sent);
    expect(await first).toBe(false);
    expect(store.otp.pending).toBeNull();
    expect(await store.requestEmailCode('login', nextEmail)).toBe(true);
    expect(store.otp.pending?.email).toBe(nextEmail);
    expect(authService.register).toHaveBeenCalledTimes(1);
    expect(authService.login).toHaveBeenCalledTimes(1);
  });

  it('restores a pending request as uncertain along with the cooldown without new requests', async () => {
    vi.useFakeTimers();
    const inflight = deferred<typeof sent>();
    vi.mocked(authService.login).mockReturnValue(inflight.promise);
    const store = useAuthStore();
    const outgoing = store.requestEmailCode('login', email);
    const retryAt = store.otpCooldownUntil(email);
    setActivePinia(createPinia());
    const restored = useAuthStore();
    expect(restored.error).toBe(uncertainOtpMessage);
    expect(restored.otp.pending).toMatchObject({ email, result: 'uncertain', screen: 'form' });
    expect(restored.otpCooldownUntil(email)).toBe(retryAt);
    restored.openOtp();
    setActivePinia(createPinia());
    const restoredCode = useAuthStore();
    expect(restoredCode.otp.pending).toMatchObject({ email, result: 'uncertain', screen: 'code' });
    expect(restoredCode.error).toBeNull();
    expect(await restoredCode.resendEmailCode(email)).toBe(false);
    expect(authService.login).toHaveBeenCalledTimes(1);
    expect(authService.resendEmailCode).not.toHaveBeenCalled();
    inflight.resolve(sent);
    await outgoing;
  });

  it('uses server cooldown and blocks requests across addresses when a gateway returns 429', async () => {
    vi.useFakeTimers();
    vi.mocked(authService.login).mockRejectedValue({ status: 429, message: 'proxy body' });
    const store = useAuthStore();
    const fetcher = createAuthFetch('https://auth.example');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('not JSON', { status: 429, headers: { 'Retry-After': '95' } })));
    vi.mocked(authService.login).mockImplementationOnce(async () => {
      await fetcher('https://auth.example/auth/v1/otp');
      throw new Error('invalid JSON');
    });
    await store.requestEmailCode('login', email);
    expect(store.error).toBe('Слишком много запросов кода.');
    expect(store.otpCooldownUntil(nextEmail)).toBe(Date.now() + 95_000);
    expect(await store.requestEmailCode('login', nextEmail)).toBe(false);
    vi.advanceTimersByTime(95_000);
    vi.mocked(authService.login).mockResolvedValue(sent);
    expect(await store.requestEmailCode('login', nextEmail)).toBe(true);
  });

  it('retains the previous code after a failed resend and permits only one resend at a time', async () => {
    vi.useFakeTimers();
    vi.mocked(authService.login).mockResolvedValue(sent);
    const store = useAuthStore();
    await store.requestEmailCode('login', email);
    expect(await store.resendEmailCode(email)).toBe(false);
    vi.advanceTimersByTime(60_000);
    const inflight = deferred<typeof sent>();
    vi.mocked(authService.resendEmailCode).mockReturnValueOnce(inflight.promise);
    const resend = store.resendEmailCode(email);
    expect(await store.resendEmailCode(email)).toBe(false);
    inflight.resolve(sent);
    expect(await resend).toBe(true);
    vi.advanceTimersByTime(60_000);
    vi.mocked(authService.resendEmailCode).mockRejectedValueOnce({ status: 422, code: 'otp_disabled' });
    expect(await store.resendEmailCode(email)).toBe(false);
    expect(store.otp.pending).toMatchObject({ email, result: 'sent', screen: 'code' });
    expect(store.error).toContain('Проверьте адрес');
    expect(authService.resendEmailCode).toHaveBeenCalledTimes(2);
  });

  it('keeps the form open when Supabase expires a previously issued code', async () => {
    vi.mocked(authService.login).mockResolvedValue(sent);
    vi.mocked(authService.verifyEmailCode).mockRejectedValue({ code: 'otp_expired', status: 403 });
    const store = useAuthStore();
    await store.requestEmailCode('login', email);
    expect(await store.verifyEmailCode(email, code)).toEqual({ success: false, invalidCode: true });
    expect(store.error).toContain('срок его действия истёк');
    expect(store.otp.pending).toMatchObject({ email, screen: 'code' });
    expect(store.user).toBeNull();
  });

  it('blocks verification attempts for the server rate-limit window', async () => {
    vi.useFakeTimers();
    vi.mocked(authService.verifyEmailCode)
      .mockRejectedValueOnce({ code: 'over_request_rate_limit', status: 429 })
      .mockResolvedValueOnce({ data: { user, session }, error: null });
    const store = useAuthStore();
    expect((await store.verifyEmailCode(email, code)).success).toBe(false);
    expect((await store.verifyEmailCode(email, code)).success).toBe(false);
    expect(authService.verifyEmailCode).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(60_000);
    expect((await store.verifyEmailCode(email, code)).success).toBe(true);
  });

  it('preserves the context in memory when sessionStorage is unavailable', async () => {
    vi.spyOn(window, 'sessionStorage', 'get').mockImplementation(() => { throw new DOMException('Denied', 'SecurityError'); });
    vi.mocked(authService.login).mockResolvedValue(sent);
    const store = useAuthStore();
    expect(await store.requestEmailCode('login', email)).toBe(true);
    store.editOtpEmail();
    store.openOtp();
    expect(store.otp.pending?.screen).toBe('code');
    store.clearOtp();
    expect(store.otp.pending).toBeNull();
  });
});

describe('session restoration', () => {
  it('does not classify a truncated gateway denial or hook timeout as a revoked session', () => {
    expect(classifyAuthError(new Error('interrupted body'), 'restore', { status: 401, failure: 'network' }).category).toBe('network');
    expect(classifyAuthError({ code: 'hook_timeout', status: 403 }, 'restore').category).toBe('hook');
    expect(classifyAuthError({ status: 500 }, 'restore').category).toBe('server');
    expect(classifyAuthError({ code: 'session_not_found', status: 403 }, 'restore').category).toBe('invalid_session');
  });

  it('does not reuse a verified OTP or send another code while authenticated', async () => {
    vi.mocked(authService.verifyEmailCode).mockResolvedValue({ data: { user, session }, error: null });
    const store = useAuthStore();
    expect((await store.verifyEmailCode(email, code)).success).toBe(true);
    expect((await store.verifyEmailCode(email, code)).success).toBe(true);
    expect(await store.requestEmailCode('login', email)).toBe(false);
    expect(authService.verifyEmailCode).toHaveBeenCalledTimes(1);
    expect(authService.login).not.toHaveBeenCalled();
  });

  it('does not let an old getUser response replace a newer verified Auth event', async () => {
    const inflight = deferred<Awaited<ReturnType<typeof authService.getCurrentUser>>>();
    vi.mocked(authService.getCurrentUser).mockReturnValue(inflight.promise);
    const store = useAuthStore();
    const first = store.initialize();
    const second = store.initialize();
    await vi.waitFor(() => expect(authService.getCurrentUser).toHaveBeenCalledTimes(1));
    vi.mocked(authService.onAuthStateChange).mock.calls[0]![0]('SIGNED_IN', session);
    inflight.resolve({ data: { user: null }, error: Object.assign(new Error(), { name: 'AuthSessionMissingError' }) });
    await Promise.all([first, second]);
    expect(store.user).toEqual(user);
    expect(store.error).toBeNull();
    expect(authService.onAuthStateChange).toHaveBeenCalledTimes(1);
  });

  it('retries a temporary read on reconnection without a second SDK subscriber', async () => {
    vi.mocked(authService.getCurrentUser).mockRejectedValueOnce(new TypeError('Load failed'))
      .mockResolvedValueOnce({ data: { user }, error: null });
    const store = useAuthStore();
    await store.initialize();
    expect(store.sessionUnavailable).toBe(true);
    await store.initialize();
    expect(store.user).toEqual(user);
    expect(store.sessionUnavailable).toBe(false);
    expect(authService.onAuthStateChange).toHaveBeenCalledTimes(1);
  });

  it('releases the auth route during a stalled restore without losing a later verified session', async () => {
    vi.useFakeTimers();
    const inflight = deferred<Awaited<ReturnType<typeof authService.getCurrentUser>>>();
    vi.mocked(authService.getCurrentUser).mockReturnValue(inflight.promise);
    vi.mocked(authService.login).mockResolvedValue(sent);
    vi.mocked(authService.verifyEmailCode).mockResolvedValue({ data: { user, session }, error: null });
    const store = useAuthStore();
    const initial = store.initialize();
    await vi.advanceTimersByTimeAsync(12_000);
    await initial;
    expect(store.initialized).toBe(true);
    expect(store.restoring).toBe(true);
    expect(store.sessionUnavailable).toBe(true);
    await store.initialize();
    expect(authService.getCurrentUser).toHaveBeenCalledTimes(1);
    await store.requestEmailCode('login', email);
    expect((await store.verifyEmailCode(email, code)).success).toBe(true);
    inflight.resolve({ data: { user: null }, error: Object.assign(new Error(), { name: 'AuthSessionMissingError' }) });
    await vi.advanceTimersByTimeAsync(1);
    expect(store.user).toEqual(user);
    expect(store.restoring).toBe(false);
    expect(store.sessionUnavailable).toBe(false);
    expect(store.error).toBeNull();
  });

  it('handles an invalid refresh token as a finished session', async () => {
    vi.mocked(authService.getCurrentUser).mockRejectedValue({ code: 'refresh_token_not_found', status: 400 });
    const store = useAuthStore();
    await store.initialize();
    expect(store.user).toBeNull();
    expect(store.sessionUnavailable).toBe(false);
    expect(store.error).toContain('Сеанс завершился');
    expect(store.initialized).toBe(true);
  });
});

describe('transport, storage and diagnostics', () => {
  it.each(['Failed to fetch', 'NetworkError when attempting to fetch resource', 'Load failed'])(
    'classifies browser network text %s as uncertain', message => {
      expect(classifyAuthError(new TypeError(message), 'login')).toMatchObject({ category: 'network', message: uncertainOtpMessage });
    },
  );
  it('distinguishes an intentional abort, an expired code, a hook timeout and a server error', () => {
    expect(classifyAuthError(new DOMException('Aborted', 'AbortError'), 'login', { failure: 'cancelled' })).toMatchObject({ category: 'cancelled', message: null });
    expect(classifyAuthError({ code: 'otp_expired', status: 403 }, 'verify').category).toBe('invalid_code');
    expect(classifyAuthError({ code: 'hook_timeout', status: 422 }, 'register').category).toBe('hook');
    expect(classifyAuthError({ code: 'unexpected_failure', status: 500 }, 'register').category).toBe('server');
    expect(classifyAuthError({ status: 504 }, 'register').category).toBe('server');
    expect(classifyAuthError({ code: 'email_address_invalid', status: 422 }, 'register').category).toBe('validation');
  });

  it('bounds time spent reading a response body after HTTP 200 with a single outbound fetch', async () => {
    vi.useFakeTimers();
    const local = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array([123]));
        init?.signal?.addEventListener('abort', () => controller.error(new DOMException('Aborted', 'AbortError')));
      },
    })));
    vi.stubGlobal('fetch', local);
    const fetcher = createAuthFetch('https://auth.example');
    const request = observeAuthResponse('/otp');
    try {
      const rejected = expect(fetcher('https://auth.example/auth/v1/otp', { method: 'POST' })).rejects.toMatchObject({ name: 'AbortError' });
      await vi.advanceTimersByTimeAsync(15_000);
      await rejected;
      expect(request.response).toMatchObject({ status: 200, failure: 'timeout' });
      expect(classifyAuthError(new Error(), 'register', request.response)).toMatchObject({ category: 'timeout', message: uncertainOtpMessage });
      expect(local).toHaveBeenCalledTimes(1);
    } finally { request.finish(); }
  });

  it('keeps recent auth storage writes and removals in memory even after storage rejects them', () => {
    localStorage.setItem('legacy-session-key', 'previous-session');
    const storage = createAuthStorage();
    expect(storage.getItem('legacy-session-key')).toBe('previous-session');
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('Denied', 'QuotaExceededError'); });
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => { throw new DOMException('Denied', 'SecurityError'); });
    storage.setItem('legacy-session-key', 'current-session');
    expect(storage.getItem('legacy-session-key')).toBe('current-session');
    storage.removeItem('legacy-session-key');
    expect(storage.getItem('legacy-session-key')).toBeNull();
  });

  it('reports allow-listed metadata and excludes raw messages, payloads, email and credentials', async () => {
    const requestId = '01a232e5-2d6e-75db-b48b-6fa39942d724';
    const fetcher = createAuthFetch('https://auth.example');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', {
      status: 500,
      headers: { 'sb-request-id': requestId, 'x-secret': 'secret-header' },
    })));
    vi.mocked(authService.verifyEmailCode).mockImplementation(async () => {
      await fetcher('https://auth.example/auth/v1/verify');
      throw { code: 'unexpected_failure', message: `${email} ${code} access-token refresh-token password api-secret` };
    });
    const store = useAuthStore();
    await store.verifyEmailCode(email, code);
    await store.verifyEmailCode(email, code);
    expect(console.warn).toHaveBeenCalledWith('[advent] auth', expect.objectContaining({
      correlationId: expect.any(String), timestamp: expect.any(String), build: expect.any(String),
      operation: 'verify', stage: 'code', formState: 'verifying', browser: expect.any(String), os: expect.any(String),
      durationMs: expect.any(Number), status: 500, code: 'unexpected_failure', category: 'server',
      online: expect.any(Boolean), requestId,
    }));
    const calls = vi.mocked(console.warn).mock.calls;
    expect(calls[0]?.[1].correlationId).not.toBe(calls[1]?.[1].correlationId);
    expect(JSON.stringify(calls)).not.toMatch(/qa\+auth|736491|secret-header|access-token|refresh-token|api-secret|password/);
  });
});
