import { readFile } from 'node:fs/promises';
import { assetPath, requireThat } from './lib/config.js';

const screens = { splash: 'src/views/SplashView.vue', calendar: 'src/views/CalendarView.vue' };
const route = screens[process.argv[2]];
requireThat(route, 'Use assets.mjs <splash|calendar> [path/to/manifest.json]');
const manifest = JSON.parse(await readFile(process.argv[3] || 'dist/.vite/manifest.json', 'utf8'));
const paths = new Set();
const seen = new Set();

function collect(key) {
  if (seen.has(key)) return;
  seen.add(key);
  const entry = manifest[key];
  requireThat(entry, 'Missing Vite manifest entry: ' + key);
  const files = [entry.file, ...(entry.css ?? []), ...(entry.assets ?? [])];
  for (const file of files) {
    const path = '/' + file;
    if (/\.(?:js|css|svg|png|jpe?g|webp|ico|woff2?)$/.test(path)) {
      requireThat(assetPath(path), 'Invalid Vite asset path');
      paths.add(path);
    }
  }
  for (const dependency of entry.imports ?? []) collect(dependency);
}

collect(route);
requireThat(paths.size <= 64, 'Route exceeds 64 resources; use critical first-view paths from the browser network panel');
console.log([...paths].join(','));
