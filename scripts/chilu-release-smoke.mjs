import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import worker from '../cloudflare/worker.mjs';

const options = () => ({ method: 'GET', redirect: 'error', cache: 'no-store',
  headers: { 'Cache-Control': 'no-cache', 'Accept-Encoding': 'identity' },
  signal: AbortSignal.timeout(15000) });
async function compareResponse(fetchImpl, url, expected, status, contentType) {
  const response = await fetchImpl(url.href, options());
  if (response.status !== status || response.ok !== (status >= 200 && status < 300) ||
      !contentType.test(response.headers.get('content-type') || '')) {
    throw new Error('Unexpected deployed status/content type: ' + url.origin + url.pathname);
  }
  const body = Buffer.from(await response.arrayBuffer());
  if (!expected.equals(body)) throw new Error('Deployed response bytes differ from this checkout: ' + url.origin + url.pathname);
  return body;
}
async function retry(fn) {
  let error;
  for (let attempt = 1; attempt <= 8; attempt++) {
    try { return await fn(); } catch (e) {
      error = e;
      if (attempt === 8) break;
      console.log('Live endpoint not yet verified; waiting before retry (' + attempt + '/8)');
      await new Promise(resolve => setTimeout(resolve, 10000));
    }
  }
  throw error;
}

const adminOrigin = 'https://site-uploader.chilu.dev';
const contentOrigin = 'https://site-uploader-content.chilu.dev';
export async function verifyContent(fetchImpl = fetch) {
  // Root and a random, nonexistent site are read-only. The latter executes the
  // bound KV read path. The local fixture permits get only, never a write.
  const missingUrl = new URL('/s/' + randomUUID().replaceAll('-', '') + '/', contentOrigin);
  for (const url of [new URL('/', contentOrigin), missingUrl]) {
    const local = await worker.fetch(new Request(url.href), {
      MODE: 'content', ADMIN_BASE: adminOrigin + '/', CONTENT_BASE: contentOrigin,
      SITES: { async get() { return null; } },
    });
    const expected = Buffer.from(await local.arrayBuffer());
    if (local.status !== 404 || !expected.toString().includes('href="' + adminOrigin + '/"')) {
      throw new Error('Local expected missing-site response/back link invalid');
    }
    await compareResponse(fetchImpl, url, expected, 404, /^text\/html\b/i);
  }
}
export async function verifyAdmin(fetchImpl = fetch) {
  // These are the exact assets produced by ui's build, not a title/substring
  // which can also occur in stale production content.
  const built = readFileSync(new URL('../web/index.html', import.meta.url));
  const html = built.toString();
  const assets = [
    ['/style.css', /^text\/css\b/i],
    ['/app.js', /^(?:text|application)\/javascript\b/i],
    ['/favicon-9a962838b5.svg', /^image\/svg\+xml\b/i],
  ];
  const iconLinks = [
    ['/favicon-9a962838b5.ico', /^image\/(?:x-icon|vnd\.microsoft\.icon)\b/i],
    ['/favicon-9a962838b5-16.png', /^image\/png\b/i],
    ['/favicon-9a962838b5-32.png', /^image\/png\b/i],
    ['/favicon-9a962838b5-64.png', /^image\/png\b/i],
    ['/favicon-9a962838b5-128.png', /^image\/png\b/i],
    ['/apple-touch-icon-9a962838b5.png', /^image\/png\b/i],
  ];
  for (const [asset] of [...assets,...iconLinks]) {
    if (!html.includes('"' + asset + '"')) throw new Error('Required asset link missing from built home: ' + asset);
  }
  // Old fingerprinted PNGs remain valid for persisted Safari tabs and home-screen caches.
  const legacyPngs = [16,32,64,128].map(size => ['/favicon-3e256e4c7d-' + size + '.png', /^image\/png\b/i]);
  const checks = [...assets,...iconLinks,...legacyPngs,['/favicon.svg', /^image\/svg\+xml\b/i],['/favicon.ico', /^image\/(?:x-icon|vnd\.microsoft\.icon)\b/i],['/apple-touch-icon.png', /^image\/png\b/i]];
  await compareResponse(fetchImpl, new URL('/', adminOrigin), built, 200, /^text\/html\b/i);
  for (const [path, type] of checks) {
    const expected = readFileSync(new URL('../web' + new URL(path, adminOrigin).pathname, import.meta.url));
    if (!expected.length) throw new Error('Empty required build asset: ' + path);
    await compareResponse(fetchImpl, new URL(path, adminOrigin), expected, 200, type);
  }
}
export async function verifyAll(fetchImpl = fetch) {
  await verifyContent(fetchImpl);
  await verifyAdmin(fetchImpl);
}
if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const mode = process.argv[2];
  if (!['content','all'].includes(mode)) throw new Error('Choose content or all verification');
  await retry(() => mode === 'content' ? verifyContent() : verifyAll());
  console.log('Verified ' + (mode === 'content' ? 'content missing-site response bytes and administrative return link before admin publication' : 'content 404 and administrative build HTML, JS, CSS and favicon bytes') + ' (GET only).');
}
