
import http from 'k6/http';
import { check, sleep } from 'k6';

export const options = {
  stages: [
    { duration: '15s', target: 5 },
    { duration: '30s', target: 10 },
    { duration: '15s', target: 0 },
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
  checks: ['rate>0.99'],
},
};

export default function () {
  const response = http.get(
    'https://geropharm-advent.ru/'
  );

  check(response, {
    'status is 200': (r) => r.status === 200,
    'HTML received': (r) =>
      r.headers['Content-Type']?.includes('text/html'),
    'response time < 2s': (r) => r.timings.duration < 2000,
  });

  sleep(3 + Math.random() * 2);
}
