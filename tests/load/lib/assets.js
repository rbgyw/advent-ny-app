import { assetPath } from './config.js';
import { batch, one } from './client.js';
import { business } from './metrics.js';

const types = {
  js: /(?:java|ecma)script/i, css: /text\/css/i, svg: /image\/svg\+xml/i, png: /image\/png/i,
  webp: /image\/webp/i, jpg: /image\/jpeg/i, jpeg: /image\/jpeg/i, ico: /image\//i,
  woff2: /font|octet-stream/i, woff: /font|octet-stream/i,
};

function attributes(tag) {
  const fields = {};
  for (const [, key, double, single] of tag.matchAll(/([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
    fields[key] = double ?? single;
  }
  return fields;
}

export function page(request, target, route) {
  const result = one(request('spa_html', 'static', 'GET', route, { auth: false, origin: target.app }),
    (_, response) => /text\/html/i.test(response.headers['Content-Type'] || '') && response.body.includes('id="app"'));
  if (!result.ok) return false;
  const paths = new Set(route === '/calendar' ? target.calendarAssets : target.extraAssets);
  let entry = false;
  let css = false;
  for (const [tag] of result.response.body.matchAll(/<(?:script|link|img)\b[^>]*>/gi)) {
    const { src, href, rel, type, class: className } = attributes(tag);
    if (tag.startsWith('<script') && type === 'module' && src) {
      paths.add(src);
      entry = true;
    }
    if (tag.startsWith('<link') && ['stylesheet', 'modulepreload', 'preload', 'icon'].includes(rel) && href) {
      paths.add(href);
      if (rel === 'stylesheet') css = true;
    }
    if (className === 'screen-loader-snowflake' && src && !src.startsWith('data:')) paths.add(src);
  }
  if (!entry || !css || paths.size > 96 ||
    [...paths].some((path) => !assetPath(path) || !types[path.split('.').at(-1)])) {
    business.add(1, { name: 'spa_assets' });
    return false;
  }
  const requests = [...paths].map((path) => {
    const extension = path.split('.').at(-1);
    return [
      request('asset_' + extension, 'static', 'GET', path, { origin: target.app, auth: false, type: 'none' }),
      (_, response) => types[extension].test(response.headers['Content-Type'] || '') &&
        response.headers['Content-Length'] !== '0',
    ];
  });
  return batch(requests).every(({ ok }) => ok);
}
