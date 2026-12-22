// Dashboard-only support tool. Authenticate the exact project secret independently
// of the platform JWT check. The new Dashboard sends its secret on apikey.
const projectUrl = 'https://spgwnckgkziiqvgmrxbm.supabase.co';
const redirectTo = 'https://geropharm-advent.ru/auth/password/setup';
const tokenPattern = /^[a-zA-Z0-9_-]{32,256}$/;
const uuidPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

type Env = (name: string) => string | undefined;
type AuthReply = {
  id?: unknown;
  email?: unknown;
  email_confirmed_at?: unknown;
  is_anonymous?: unknown;
  banned_until?: unknown;
  hashed_token?: unknown;
  verification_type?: unknown;
  redirect_to?: unknown;
};

async function sameSecret(left: string, right: string) {
  const digest = async (value: string) => new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)),
  );
  const [a, b] = await Promise.all([digest(left), digest(right)]);
  let mismatch = 0;
  for (let i = 0; i < a.length; i++) mismatch |= a[i]! ^ b[i]!;
  return mismatch === 0;
}

// Supabase supplies the new named secret keys as a JSON object. Accept only
// the default project secret (not publishable keys or unverified JWT claims).
function defaultSecret(env: Env): string | null {
  try {
    const keys: unknown = JSON.parse(env('SUPABASE_SECRET_KEYS') ?? '{}');
    if (!keys || typeof keys !== 'object' || Array.isArray(keys) ||
      !Object.hasOwn(keys, 'default') || !('default' in keys) ||
      typeof keys.default !== 'string' || !/^sb_secret_[a-zA-Z0-9_-]+$/.test(keys.default)) {
      return null;
    }
    return keys.default;
  } catch {
    return null;
  }
}

function normalizeEmail(value: unknown): string | null {
  if (typeof value !== 'string' || /[\r\n\0]/.test(value)) return null;
  const email = value.trim().toLowerCase();
  if (email.length > 254) return null;
  const parts = email.split('@');
  if (parts.length !== 2) return null;
  const [local, domain] = parts;
  if (!local || local.length > 64 || local.startsWith('.') || local.endsWith('.') ||
    local.includes('..') || !/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$/i.test(local)) return null;
  const labels = domain.split('.');
  if (labels.length < 2 || !labels.every(label =>
    /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))) return null;
  return email;
}

export function createAdminRecoveryLinkHandler(env: Env, backend: typeof fetch = fetch) {
  const reply = (body: object, status = 200) => new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store, private',
      'X-Content-Type-Options': 'nosniff',
    },
  });
  return async (request: Request): Promise<Response> => {
    if (request.method !== 'POST') return reply({ error: 'method_not_allowed' }, 405);

    const serviceKey = env('SUPABASE_SERVICE_ROLE_KEY');
    if (!serviceKey || env('SUPABASE_URL')?.replace(/\/$/, '') !== projectUrl) {
      return reply({ error: 'not_configured' }, 503);
    }
    const authorization = request.headers.get('authorization') ?? '';
    const apiKey = request.headers.get('apikey') ?? '';
    const secret = defaultSecret(env);
    const legacyAuthorized = await sameSecret(authorization, `Bearer ${serviceKey}`);
    const secretAuthorized = secret !== null && await sameSecret(apiKey, secret);
    if (!legacyAuthorized && !secretAuthorized) {
      return reply({ error: 'access_denied' }, 403);
    }

    let email: string;
    try {
      const body = await request.text();
      if (body.length > 1024) return reply({ error: 'invalid_email' }, 400);
      const input: unknown = JSON.parse(body);
      if (!input || typeof input !== 'object' || Array.isArray(input) ||
        Object.keys(input).length !== 1 || !('email' in input)) {
        return reply({ error: 'invalid_email' }, 400);
      }
      const normalized = normalizeEmail(input.email);
      if (!normalized) return reply({ error: 'invalid_email' }, 400);
      email = normalized;
    } catch {
      return reply({ error: 'invalid_email' }, 400);
    }

    try {
      // Only recovery is allowed. Unlike magiclink/signup, it cannot create
      // an Auth user. Native Auth issues and expires the token; no SQL writes.
      const endpoint = new URL('/auth/v1/admin/generate_link', projectUrl);
      endpoint.searchParams.set('redirect_to', redirectTo);
      const response = await backend(endpoint, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
        headers: {
          authorization: `Bearer ${serviceKey}`,
          apikey: serviceKey,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ type: 'recovery', email, redirect_to: redirectTo }),
      });
      if (response.status === 404) return reply({ error: 'user_not_found' }, 404);
      if (response.status === 429) return reply({ error: 'rate_limited' }, 429);
      if (!response.ok) return reply({ error: 'recovery_unavailable' }, 502);
      const data = await response.json() as AuthReply;
      if (!data || typeof data.id !== 'string' || !uuidPattern.test(data.id) ||
        normalizeEmail(data.email) !== email ||
        typeof data.email_confirmed_at !== 'string' || !data.email_confirmed_at ||
        data.is_anonymous === true ||
        (typeof data.banned_until === 'string' && Date.parse(data.banned_until) > Date.now())) {
        return reply({ error: 'account_not_eligible' }, 403);
      }
      if (data.verification_type !== 'recovery' || data.redirect_to !== redirectTo ||
        typeof data.hashed_token !== 'string' || !tokenPattern.test(data.hashed_token)) {
        return reply({ error: 'unexpected_auth_response' }, 502);
      }
      // Never return the raw OTP, SDK action_link, service key, or user object.
      // The fragment is compatible with our explicit-confirmation setup screen.
      return reply({ email, link: `${redirectTo}#token_hash=${data.hashed_token}` });
    } catch {
      // No logging of the request, response, email or credentials; do not retry
      // automatically because the first request may have issued a token.
      return reply({ error: 'recovery_unavailable' }, 502);
    }
  };
}

// A single file can be pasted unchanged into the Dashboard function editor.
// In Node tests no Deno runtime is present, and no server is started.
const runtime = (globalThis as typeof globalThis & {
  Deno?: {
    env: { get(name: string): string | undefined };
    serve(handler: (request: Request) => Promise<Response>): unknown;
  };
}).Deno;
if (runtime) runtime.serve(createAdminRecoveryLinkHandler(name => runtime.env.get(name)));
