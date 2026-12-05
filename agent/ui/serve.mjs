// Local server for the Undertow control centre. No dependencies; binds 127.0.0.1 only; never deployed.
//   node agent/ui/serve.mjs [port] [--db <store.sqlite>] [--kill-file <path>] [--verify-file <record.json>]
// then open http://localhost:5178/ (Shareware Lab, reading the store). The prototypes stay at /prototypes/.
//
// Static files from agent/ui, plus a read-only JSON API over one Undertow store (agent/ui/api.mjs):
//   /api/state  /api/health  /api/runs  /api/logs?limit=200  /api/pools  /api/registry
//   /api/hypotheses (drafts, lifecycle, trials per family, prereg check)  /api/anomalies?limit=200 (detector hits)
// The store is opened read-only per request (default: the live Phase 1 soak store). Paper only: no keys, no signing.
// The audit view shows "content verified" only from a verify-audit record (agent/observe/verify-audit-record.ts writes
// it, on a copy); default record: agent/data/verify-audit/<store file name>.json in this checkout.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, dirname, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DEFAULT_DB, defaultKillFile, defaultVerifyFile, handleApi } from './api.mjs';

const ROOT = dirname(fileURLToPath(import.meta.url));
const HOME = '/prototypes/d-shareware-lab.html';
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8' };

/**
 * The file a URL path names under root, or null when it does not name one: a malformed %-escape, a NUL, or a path
 * that leaves root (`..`, an encoded `..%5c`, or a sibling folder whose name starts with root's, like ui-other/).
 */
export function resolveStatic(root, pathname) {
  let p;
  try { p = decodeURIComponent(pathname); } catch { return null; }
  if (p.includes('\0')) return null;
  if (p.endsWith('/')) p += 'index.html';
  const file = normalize(join(root, p));
  return file.startsWith(root.endsWith(sep) ? root : root + sep) ? file : null;
}

/**
 * Only requests addressed to this machine by name: localhost, 127.0.0.1 or [::1], any port. A page on another site
 * that rebinds its own DNS name to 127.0.0.1 (DNS rebinding) sends its own name as Host, and is refused.
 */
export function localHost(host) {
  if (!host) return false;
  const h = host.toLowerCase().replace(/:\d+$/, '');
  return h === 'localhost' || h === '127.0.0.1' || h === '[::1]';
}

/** The control centre's HTTP server (not listening yet). opts: { dbFile, killFile, verifyFile, root } */
export function createUiServer({ dbFile, killFile, verifyFile, root = ROOT }) {
  const handle = async (req, res) => {
    if (!localHost(req.headers.host)) { res.writeHead(421, { 'content-type': 'text/plain; charset=utf-8' }).end('this server answers only to localhost'); return; }
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname.startsWith('/api/')) {
      const { status, body } = handleApi(req.method, req.url, { dbFile, killFile, verifyFile });
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
      res.end(req.method === 'HEAD' ? undefined : JSON.stringify(body));
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405).end(); return; }
    if (url.pathname === '/') { res.writeHead(302, { location: HOME }).end(); return; }
    const file = resolveStatic(root, url.pathname);
    if (!file) { res.writeHead(400).end('bad path'); return; }
    let body;
    try { body = await readFile(file); } catch { res.writeHead(404).end('not found'); return; }
    res.writeHead(200, { 'content-type': types[extname(file)] || 'application/octet-stream', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
    res.end(req.method === 'HEAD' ? undefined : body);
  };
  // one bad request never takes the server down: any throw is a 500 for that request only
  return createServer((req, res) => {
    handle(req, res).catch((e) => {
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('server error');
      console.error(`request ${String(req.url).slice(0, 200)} failed: ${e?.message ?? e}`);
    });
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const argv = process.argv.slice(2);
  const flag = (name) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined; };
  const positional = argv.filter((a, i) => !a.startsWith('--') && !(i > 0 && argv[i - 1].startsWith('--')));
  const port = Number(positional[0] || process.env.PORT || 5178);
  const dbFile = resolve(flag('db') || process.env.UNDERTOW_UI_DB || DEFAULT_DB);
  const killFile = resolve(flag('kill-file') || defaultKillFile(dbFile));
  const verifyFile = resolve(flag('verify-file') || defaultVerifyFile(dbFile));
  createUiServer({ dbFile, killFile, verifyFile }).listen(port, '127.0.0.1', () => {
    console.log(`undertow ui on http://localhost:${port}/  (Shareware Lab, live)`);
    console.log(`store (read-only): ${dbFile}`);
    console.log(`kill file watched: ${killFile}`);
    console.log(`verify-audit record: ${verifyFile}`);
  });
}
