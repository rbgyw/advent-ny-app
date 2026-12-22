type AuthEndpoint = '/recover' | '/otp' | '/verify' | '/user' | '/token' | '/logout';
type AuthObservationKey = AuthEndpoint | '/token?grant_type=password' | '/verify:recovery' | '/user:recovery';

export interface AuthResponseInfo {
  status?: number;
  requestId?: string;
  retryAfterMs?: number;
  failure?: 'timeout' | 'network' | 'cancelled';
  samePassword?: true;
}

const AUTH_TIMEOUT_MS = 15_000;
const RECOVERY_SAVE_TIMEOUT_MS = 45_000;
const endpoints = new Set<string>(['/recover', '/otp', '/verify', '/user', '/token', '/logout']);
const observers = new Map<AuthObservationKey, Set<AuthResponseInfo>>();

export function observeAuthResponse(endpoint: AuthObservationKey) {
  const response: AuthResponseInfo = {};
  const active = observers.get(endpoint) ?? new Set<AuthResponseInfo>();
  active.add(response);
  observers.set(endpoint, active);
  return {
    response,
    finish() {
      active.delete(response);
      if (!active.size) observers.delete(endpoint);
    },
  };
}

function retryAfterMs(value: string | null) {
  if (!value) return;
  const ms = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
  if (Number.isFinite(ms) && ms >= 0) return ms;
}

function responseInfo(response: Response): AuthResponseInfo {
  const requestId = response.headers.get('sb-request-id') ?? response.headers.get('x-request-id');
  const safeId = requestId && /^(?:[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}|[0-9A-HJKMNP-TV-Z]{26})$/i.test(requestId);
  return {
    status: response.status,
    requestId: safeId ? requestId : undefined,
    retryAfterMs: retryAfterMs(response.headers.get('retry-after')),
  };
}

// updateUser reads shared storage internally. A second tab could change
// accounts between a getSession() check and the SDK dispatching the PUT.
let recoveryGuard: { bearer: string; onSamePassword?: () => void } | undefined;
export async function withRecoverySession<T>(accessToken: string, update: () => Promise<T>, onSamePassword?: () => void) {
  if (!accessToken || recoveryGuard) throw new Error('Recovery unavailable');
  recoveryGuard = { bearer: 'Bearer ' + accessToken, onSamePassword };
  try { return await update(); }
  finally { recoveryGuard = undefined; }
}

export function createAuthFetch(supabaseUrl: string): typeof fetch {
  const root = new URL('auth/v1', supabaseUrl.replace(/\/?$/, '/'));
  return async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, root);
    const endpoint = url.pathname.slice(root.pathname.length) as AuthEndpoint;
    if (url.origin !== root.origin || !url.pathname.startsWith(root.pathname) || !endpoints.has(endpoint)) {
      return globalThis.fetch(input, init);
    }

    const guard = endpoint === '/user' && init?.method === 'PUT' ? recoveryGuard : undefined;
    if (guard && new Headers(init?.headers).get('authorization') !== guard.bearer) {
      return new Response(JSON.stringify({ code: 'session_expired', message: 'Session changed' }), {
        status: 401, headers: { 'Content-Type': 'application/json' },
      });
    }
    let key: AuthObservationKey = endpoint === '/token' && url.searchParams.get('grant_type') === 'password'
      ? '/token?grant_type=password' : endpoint;
    if (endpoint === '/verify' && typeof init?.body === 'string') {
      try { if (JSON.parse(init.body).type === 'recovery') key = '/verify:recovery'; }
      catch { /* Let Auth handle malformed bodies. */ }
    }
    if (guard) key = '/user:recovery';
    const active = observers.get(key);
    const observation = active?.size === 1 ? active.values().next().value : undefined;
    const upstream = init?.signal ?? (input instanceof Request ? input.signal : undefined);
    const controller = new AbortController();
    const cancel = () => controller.abort();
    if (upstream?.aborted) cancel();
    upstream?.addEventListener('abort', cancel, { once: true });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      cancel();
    }, key === '/user:recovery' ? RECOVERY_SAVE_TIMEOUT_MS : AUTH_TIMEOUT_MS);

    try {
      const response = await globalThis.fetch(input, { ...init, signal: controller.signal });
      if (observation) Object.assign(observation, responseInfo(response));
      // The deadline covers the response body, which can be interrupted after a 200.
      const body = await response.arrayBuffer();
      // The SDK can omit the native code if the API version response
      // header is absent or not exposed by CORS. Confirm only the exact
      // Auth 422 body from this guarded PUT; never infer from message text.
      if (guard && response.status === 422 && body.byteLength <= 8192) {
        try {
          const payload = JSON.parse(new TextDecoder().decode(body));
          if (payload?.code === 'same_password' ||
              (payload?.code === undefined && payload?.error_code === 'same_password')) {
            if (observation) observation.samePassword = true;
            guard.onSamePassword?.();
          }
        } catch { /* No confirmation for malformed responses. */ }
      }
      const empty = [204, 205, 304].includes(response.status);
      return new Response(empty ? null : body, {
        status: response.status, statusText: response.statusText, headers: response.headers,
      });
    } catch (error) {
      if (observation) observation.failure = timedOut ? 'timeout' : upstream?.aborted ? 'cancelled' : 'network';
      throw error;
    } finally {
      clearTimeout(timer);
      upstream?.removeEventListener('abort', cancel);
    }
  };
}
