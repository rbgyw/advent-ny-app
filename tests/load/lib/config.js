export const productionApp = 'https://geropharm-advent.ru';
export const statuses = [401, 403, 429, 500, 502, 503, 504];
export const scenarios = [
  'static', 'read', 'initialize', 'tasks', 'save', 'idempotency', 'photos', 'sessions',
  'mixed', 'open-burst', 'first-login-burst',
];
export const levels = {
  smoke: { vus: 10, ramp: 10, hold: 60, window: 30 },
  low: { vus: 100, ramp: 30, hold: 180, window: 60 },
  medium: { vus: 500, ramp: 60, hold: 240, window: 90 },
  high: { vus: 1000, ramp: 90, hold: 300, window: 120 },
  peak: { vus: 3000, ramp: 120, hold: 300, window: 180 },
};
export const usesWeb = (scenario) => ['static', 'mixed', 'open-burst'].includes(scenario);
export const isArrival = (scenario) => ['open-burst', 'first-login-burst'].includes(scenario);

export function parseConfig(source) {
  const values = {};
  for (const line of source.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    if (!line.trim() || line.trimStart().startsWith('#')) continue;
    const match = /^([A-Z_][A-Z_0-9]*)=(.*)$/.exec(line.trim());
    if (!match || Object.hasOwn(values, match[1])) throw new Error('Invalid or duplicate .env.local entry');
    values[match[1]] = match[2].trim();
  }
  return values;
}

export function requireThat(condition, message) {
  if (!condition) throw new Error(message);
}

function origin(value, local) {
  const valid = local
    ? /^http:\/\/127\.0\.0\.1:[1-9][0-9]{1,4}$/.test(value) && Number(value.split(':').at(-1)) <= 65535
    : /^https:\/\/[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(value);
  requireThat(valid, 'Use an exact HTTPS origin, or http://127.0.0.1:PORT for local');
  return value;
}

export function assetPath(path) {
  return /^\/(?!\/)[A-Za-z0-9._/-]+$/.test(path) &&
    !path.split('/').some((part) => part === '..' || part === '.');
}

export function getTarget(values) {
  const env = values.TARGET || 'local';
  requireThat(['local', 'staging', 'production'].includes(env), 'Unknown TARGET');
  const app = origin(values.APP_ORIGIN, env === 'local');
  const api = origin(values.SUPABASE_ORIGIN, env === 'local');
  const productionApi = values.PRODUCTION_SUPABASE_ORIGIN;
  const marker = values.STAGING_MARKER;
  if (env !== 'local') origin(productionApi, false);
  if (env === 'staging') {
    requireThat(app !== productionApp && !app.endsWith('.geropharm-advent.ru') &&
      api !== productionApi && api !== productionApp && app !== productionApi &&
      /^[a-f0-9]{32}$/.test(marker), 'Staging requires separate origins and a 32-hex staging marker');
  }
  if (env === 'production') {
    requireThat(app === productionApp && api === productionApi && values.ALLOW_PRODUCTION_READ_SMOKE === '1',
      'Production is disabled unless explicitly enabled for the registered origins');
  }
  const run = values.RUN_ID;
  requireThat(/^[a-z0-9]{8,24}$/.test(run), 'RUN_ID must contain 8–24 lowercase ASCII letters or digits');
  const domain = values.TEST_EMAIL_DOMAIN || 'geropharm.com';
  requireThat(/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(domain), 'Invalid TEST_EMAIL_DOMAIN');
  const parsePaths = (field) => {
    const paths = (values[field] || '').split(',').filter(Boolean);
    requireThat(paths.length <= 64 && paths.every(assetPath), 'Invalid ' + field);
    return paths;
  };
  return {
    env, app, api, marker, run, domain, extraAssets: parsePaths('STATIC_PATHS'),
    calendarAssets: parsePaths('STATIC_CALENDAR_PATHS'), key: values.SUPABASE_PUBLIC_KEY,
    passwordAuth: values.ALLOW_TEST_PASSWORD_AUTH === '1',
  };
}

export function publicKey(key, decode) {
  return typeof key === 'string' && (/^sb_publishable_[a-zA-Z0-9_-]+$/.test(key) ||
    decode(key)?.role === 'anon');
}

export function fixtureEmail(target, index) {
  return `advent-load-${target.run}-${index}@${target.domain}`;
}

export function assertFixture(account, target) {
  requireThat(account && Number.isInteger(account.index) && account.index >= 0 &&
    account.email === fixtureEmail(target, account.index) &&
    /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(account.id), 'Invalid fixture account');
}

export function belongsToRun(user, account, target) {
  return user?.id === account.id && user.email === account.email && user.role === 'authenticated' &&
    user.app_metadata?.advent_load_run === target.run;
}

export function makePlan(values, target, scenario, profile) {
  requireThat(scenarios.includes(scenario) && Object.hasOwn(levels, profile), 'Unknown SCENARIO or PROFILE');
  const level = levels[profile];
  const choice = values.PROFILE_VUS;
  const allowed = profile === 'medium' ? [300, 400, 500] : profile === 'peak' ? [2000, 2500, 3000] : [level.vus];
  const quick = values.LOCAL_QUICK === '1';
  requireThat(!quick || target.env === 'local', 'LOCAL_QUICK requires loopback origins');
  requireThat(!choice || allowed.includes(Number(choice)), 'PROFILE_VUS is outside the profile');
  requireThat(target.env === 'staging' || quick || ['smoke', 'low'].includes(profile),
    'Medium, high and peak require attested staging');
  if (target.env === 'production') {
    requireThat(profile === 'smoke' && ['static', 'read', 'tasks'].includes(scenario),
      'Production only allows static, read and tasks with the smoke profile');
  }
  if (scenario === 'first-login-burst') {
    requireThat(target.passwordAuth, 'First login requires the isolated test password mechanism');
  }

  const vus = quick ? 1 : Number(choice || level.vus);
  const grace = scenario === 'mixed' ? 120 : 45;
  const base = { exec: 'run', gracefulStop: grace + 's' };
  if (isArrival(scenario)) {
    requireThat(target.env === 'staging' || quick, 'Arrival-rate requires attested staging');
    const login = scenario === 'first-login-burst';
    const defaultRate = login ? 25 : 50;
    const seconds = quick ? 1 : Number(values.ARRIVAL_SECONDS || (login ? 120 : 60));
    const rate = quick ? 1 : Number(values.ARRIVAL_RATE || defaultRate);
    requireThat(Number.isInteger(seconds) && seconds >= 1 && seconds <= 300 &&
      Number.isInteger(rate) && rate >= 1 && rate <= defaultRate && rate * seconds <= 3000,
      'Arrival-rate exceeds the scenario bounds');
    const preAllocatedVUs = quick ? 1 : Math.min(rate * seconds, Math.max(4, rate * (login ? 5 : 4)));
    return {
      executor: { ...base, executor: 'constant-arrival-rate', rate, timeUnit: '1s',
        duration: `${seconds}s`, preAllocatedVUs, maxVUs: Math.min(rate * seconds, preAllocatedVUs * 2) },
      accounts: rate * seconds, seconds: seconds + 45, window: 0,
    };
  }
  if (quick || ['initialize', 'save', 'idempotency', 'photos', 'sessions'].includes(scenario)) {
    const window = quick ? 0 : level.window;
    return {
      executor: { ...base, executor: 'per-vu-iterations', vus, iterations: 1, maxDuration: `${window + 120}s` },
      accounts: vus, seconds: window + 120, window,
    };
  }
  return {
    executor: { ...base, executor: 'ramping-vus', startVUs: 0,
      stages: [{ duration: `${level.ramp}s`, target: vus }, { duration: `${level.hold}s`, target: vus },
        { duration: '15s', target: 0 }], gracefulRampDown: grace + 's' },
    accounts: vus, seconds: level.ramp + level.hold + 15 + grace, window: 0,
  };
}
