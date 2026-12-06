
import http from 'k6/http';
import { check, sleep } from 'k6';
import { parseHTML } from 'k6/html';
import { Rate } from 'k6/metrics';

const BASE_URL = (__ENV.BASE_URL || '').replace(/\/$/, '');
const PROFILE = __ENV.PROFILE || 'diagnostic';

const production = BASE_URL.includes('geropharm-advent.ru');

const pageErrors = new Rate('page_errors');
const scriptErrors = new Rate('script_errors');

const profiles = {
  diagnostic: [
    { duration: '30s', target: 1 },
    { duration: '30s', target: 5 },
    { duration: '1m', target: 5 },
    { duration: '30s', target: 10 },
    { duration: '1m', target: 10 },
    { duration: '30s', target: 1 },
    { duration: '1m', target: 1 },
    { duration: '15s', target: 0 },
  ],

  full: [
    { duration: '1m', target: 10 },
    { duration: '2m', target: 10 },

    { duration: '1m', target: 50 },
    { duration: '2m', target: 50 },

    { duration: '1m', target: 100 },
    { duration: '2m', target: 100 },

    { duration: '2m', target: 300 },
    { duration: '3m', target: 300 },

    { duration: '2m', target: 500 },
    { duration: '3m', target: 500 },

    { duration: '2m', target: 1000 },
    { duration: '3m', target: 1000 },

    { duration: '2m', target: 2000 },
    { duration: '3m', target: 2000 },

    { duration: '2m', target: 3000 },
    { duration: '5m', target: 3000 },

    // Recovery
    { duration: '2m', target: 1000 },
    { duration: '2m', target: 300 },
    { duration: '2m', target: 10 },
    { duration: '3m', target: 10 },
    { duration: '1m', target: 0 },
  ],

  spike: [
    { duration: '1m', target: 100 },
    { duration: '1m', target: 100 },
    { duration: '10s', target: 3000 },
    { duration: '2m', target: 3000 },
    { duration: '30s', target: 100 },
    { duration: '3m', target: 100 },
    { duration: '30s', target: 0 },
  ],

  soak: [
    { duration: '2m', target: 300 },
    { duration: '30m', target: 300 },
    { duration: '2m', target: 10 },
    { duration: '3m', target: 10 },
    { duration: '30s', target: 0 },
  ],

  recovery: [
    { duration: '30s', target: 1 },
    { duration: '3m', target: 1 },
    { duration: '15s', target: 0 },
  ],
};

if (!BASE_URL) {
  throw new Error('BASE_URL is required');
}

if (!profiles[PROFILE]) {
  throw new Error('Unknown test profile');
}

// Protection against accidental production overload.
if (
  production &&
  !['diagnostic', 'recovery'].includes(PROFILE)
) {
  throw new Error(
    'High-load profiles require an isolated test environment'
  );
}

export const options = {
  stages: profiles[PROFILE],

  gracefulRampDown: '15s',
  gracefulStop: '15s',

  batch: 4,
  batchPerHost: 4,

  summaryTrendStats: [
    'avg', 'min', 'med', 'max',
    'p(90)', 'p(95)', 'p(99)',
  ],

  thresholds: {
    http_req_failed: [{
      threshold: 'rate<0.01',
      abortOnFail: true,
      delayAbortEval: '10s',
    }],

    http_req_duration: [{
      threshold: 'p(95)<2000',
      abortOnFail: true,
      delayAbortEval: '10s',
    }],

    page_errors: [{
      threshold: 'rate<0.01',
      abortOnFail: true,
      delayAbortEval: '10s',
    }],

    script_errors: [{
      threshold: 'rate==0',
      abortOnFail: true,
    }],

    checks: ['rate>0.99'],
  },
};

export default function () {
  try {
    const page = http.get(BASE_URL + '/', {
      tags: { resource: 'html' },
      timeout: '10s',
    });

    const pageOk = check(page, {
      'HTML status 200': (r) => r.status === 200,
      'HTML content type': (r) =>
        (r.headers['Content-Type'] || '')
          .includes('text/html'),
    });

    pageErrors.add(!pageOk);

    if (!pageOk) return;

    const doc = parseHTML(page.body);
    const assets = new Set();

    function addAsset(path) {
      if (!path) return;

      if (path.startsWith(BASE_URL + '/')) {
        assets.add(path);
      } else if (
        path.startsWith('/') &&
        !path.startsWith('//')
      ) {
        assets.add(BASE_URL + path);
      }
    }

    doc.find('script[src]').each((i, el) => {
      addAsset(el.selection().attr('src'));
    });

    doc.find(
      'link[rel="stylesheet"], link[rel="modulepreload"]'
    ).each((i, el) => {
      addAsset(el.selection().attr('href'));
    });

    check(assets.size, {
      'static assets discovered': (n) => n > 0,
    });

    if (assets.size === 0) {
      scriptErrors.add(true);
      return;
    }

    const requests = Array.from(assets).map((url) => ({
      method: 'GET',
      url,
      params: {
        tags: { resource: 'asset' },
        timeout: '10s',
      },
    }));

    const responses = http.batch(requests);

    for (const response of responses) {
      check(response, {
        'asset status 200': (r) => r.status === 200,
        'asset is not HTML': (r) =>
          !(r.headers['Content-Type'] || '')
            .includes('text/html'),
        'asset body received': (r) =>
          Boolean(r.body && r.body.length > 0),
      });
    }

    scriptErrors.add(false);
  } catch (error) {
    scriptErrors.add(true);
    console.error(String(error));
  } finally {
    // Always sleep, even after a script exception.
    sleep(5 + Math.random() * 10);
  }
}
