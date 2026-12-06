
import http from 'k6/http';
import { check, sleep } from 'k6';
import { parseHTML } from 'k6/html';

const BASE_URL = 'https://geropharm-advent.ru';

export const options = {
noConnectionReuse: false,
hosts: {
  'geropharm-advent.ru': '89.169.148.137',
},  batch: 4,
  batchPerHost: 4,
  summaryTrendStats: [
    'avg', 'min', 'med', 'max',
    'p(90)', 'p(95)', 'p(99)',
  ],
  stages: [
  { duration: '30s', target: 100 },
  { duration: '1m', target: 100 },
  { duration: '30s', target: 250 },
  { duration: '1m', target: 250 },
  { duration: '30s', target: 500 },
  { duration: '2m', target: 500 },
  { duration: '30s', target: 700 },
  { duration: '2m', target: 700 },
  { duration: '30s', target: 1000 },
  { duration: '3m', target: 1000 },
  { duration: '30s', target: 10 },
  { duration: '1m', target: 10 },
  { duration: '30s', target: 0 },
],

  thresholds: {
  http_req_failed: [
    {
      threshold: 'rate<0.02',
      abortOnFail: true,
      delayAbortEval: '30s',
    },
  ],
  http_req_duration: ['p(95)<2000'],
  'http_req_duration{resource:html}': ['p(95)<2000'],
  'http_req_duration{resource:asset}': ['p(95)<2000'],
  checks: ['rate>0.99'],
},
};

export default function () {
  const page = http.get(BASE_URL + '/', {
    tags: { resource: 'html' },
  });

  const pageOk = check(page, {
    'HTML status 200': (r) => r.status === 200,
    'HTML content type': (r) =>
      r.headers['Content-Type']?.includes('text/html'),
  });

  if (!pageOk) {
    sleep(5);
    return;
  }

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
    'static resources discovered': (n) => n > 0,
  });

  const requests = Array.from(assets).map((url) => ({
    method: 'GET',
    url,
    params: {
      tags: { resource: 'asset' },
    },
  }));

  if (requests.length > 0) {
    const responses = http.batch(requests);

    for (const response of responses) {
      check(response, {
        'asset status 200': (r) => r.status === 200,
        'asset is not HTML': (r) =>
          !r.headers['Content-Type']?.includes('text/html'),
        'asset body received': (r) =>
          r.body && r.body.length > 0,
      });
    }
  }

  sleep(5 + Math.random() * 5);
}
