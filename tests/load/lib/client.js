import http from 'k6/http';
import { statusOf, record } from './metrics.js';

export function client(target, token) {
  return (name, kind, method, path, { body = null, headers = {}, type = 'text', auth = true,
    origin = target.api, expected = http.expectedStatuses({ min: 200, max: 299 }) } = {}) => {
    const credentialHeaders = auth ? { apikey: target.key, ...(token ? { Authorization: 'Bearer ' + token } : {}) } : {};
    return {
      method, url: origin + path, body, params: {
        redirects: 0, timeout: kind === 'storage' ? '30s' : '10s', responseType: type,
        headers: { ...credentialHeaders, ...headers }, responseCallback: expected, tags: { name, kind },
      },
    };
  };
}

export function json(response) {
  try { return response.json(); } catch { return undefined; }
}

export function one(request, accept = () => true) {
  const response = http.request(request.method, request.url, request.body, request.params);
  return unpack(request, response, accept);
}

export function batch(entries) {
  return http.batch(entries.map(([request]) => request))
    .map((response, index) => unpack(entries[index][0], response, entries[index][1]));
}

function unpack(request, response, accept = () => true) {
  const data = request.params.responseType === 'text' && request.params.tags.kind !== 'static' ? json(response) : undefined;
  const ok = response.status >= 200 && response.status < 300 && accept(data, response);
  return { ok: record(response, request.params.tags, ok), data, response };
}

export function probe(request, type) {
  request.params.responseCallback = http.expectedStatuses(200, 400, 403, 404);
  const response = http.request(request.method, request.url, request.body, request.params);
  const data = json(response);
  const status = statusOf(response);
  const denied = status === 403 || (type === 'object' && status === 404);
  const ok = denied || (type === 'rows' && response.status === 200 && Array.isArray(data) && data.length === 0);
  record(response, request.params.tags, ok, true);
  return {
    ok, exposed: response.status === 200 && (type === 'object' || (Array.isArray(data) && data.length > 0)),
  };
}

export function rpc(request, name, args) {
  return request(name, name === 'save_task_progress' ? 'save' : 'rpc', 'POST', '/rest/v1/rpc/' + name,
    { body: JSON.stringify(args), headers: { 'Content-Type': 'application/json' } });
}

export function rows(request, table, query, name = table, single = false) {
  return request(name, 'read', 'GET', '/rest/v1/' + table + '?select=*' + query,
    single ? { headers: { Accept: 'application/vnd.pgrst.object+json' } } : {});
}
