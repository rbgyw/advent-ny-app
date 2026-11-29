import { check } from 'k6';
import exec from 'k6/execution';
import { Counter, Rate } from 'k6/metrics';
import { statuses } from './config.js';

const httpStatus = Object.fromEntries(statuses.map((status) => [status, new Counter('http_' + status)]));
export const requests = new Rate('valid_requests');
export const iterations = new Rate('valid_iterations');
export const successful = new Counter('successful_iterations');
export const timeouts = new Rate('request_timeouts');
export const business = new Counter('business_errors');
export const lost = new Counter('lost_responses');
export const duplicates = new Counter('duplicate_responses');
export const unverified = new Counter('unverified_responses');
export const answerAttempts = new Counter('answer_write_attempts');
export const integrityVerified = new Counter('verified_responses');
export const isolationFailures = new Counter('isolation_failures');
export const isolationChecks = new Counter('isolation_checks');
export const arrivalLimitSkips = new Counter('arrival_limit_skips');
export const journeys = new Counter('journey_actions');
export const metricNames = [
  'http_reqs', 'iterations', 'successful_iterations', 'valid_requests', 'valid_iterations',
  'request_timeouts', 'business_errors', 'lost_responses', 'duplicate_responses',
  'unverified_responses', 'answer_write_attempts', 'verified_responses', 'isolation_failures', 'isolation_checks',
  'journey_actions', 'dropped_iterations', 'arrival_limit_skips', ...statuses.map((status) => 'http_' + status),
];

export function statusOf(response) {
  // Storage may wrap an underlying error status in its JSON response.
  if (response.status !== 400 || typeof response.body !== 'string') return response.status;
  try {
    const status = Number(JSON.parse(response.body)?.statusCode);
    return status >= 400 && status <= 599 ? status : response.status;
  } catch {
    return response.status;
  }
}

function domainError(response) {
  if (![400, 409, 422].includes(response.status) || typeof response.body !== 'string') return false;
  try { return ['P0001', '23503', '23505', '23514'].includes(JSON.parse(response.body)?.code); }
  catch { return false; }
}

export function record(response, tags, valid, expectedDenial = false) {
  const status = statusOf(response);
  const timedOut = response.error_code === 1050 ||
    (response.status === 0 && /timeout|deadline exceeded/i.test(response.error || ''));
  httpStatus[status]?.add(1, tags);
  timeouts.add(timedOut, tags);
  if (!expectedDenial) {
    requests.add(valid, tags);
    if (!valid && ((response.status >= 200 && response.status < 300) || domainError(response))) {
      business.add(1, tags);
    }
  }
  check(valid, { 'expected HTTP and response contract': (ok) => ok }, tags);
  return valid;
}

export function isolation(ok, name, exposed = false) {
  const tags = { probe: name };
  isolationChecks.add(1, tags);
  if (!ok) isolationFailures.add(1, tags);
  check(ok, { 'isolation probe passed': (value) => value }, tags);
  if (exposed) exec.test.abort('Isolation probe exposed another test account: ' + name);
  return ok;
}
