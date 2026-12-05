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
import { extname, join, normalize, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_DB, defaultKillFile, defaultVerifyFile, handleApi } from './api.mjs';

const root = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const flag = (name) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined; };
const positional = argv.filter((a, i) => !a.startsWith('--') && !(i > 0 && argv[i - 1].startsWith('--')));
const port = Number(positional[0] || process.env.PORT || 5178);
const dbFile = resolve(flag('db') || process.env.UNDERTOW_UI_DB || DEFAULT_DB);
const killFile = resolve(flag('kill-file') || defaultKillFile(dbFile));
const verifyFile = resolve(flag('verify-file') || defaultVerifyFile(dbFile));
const HOME = '/prototypes/d-shareware-lab.html';
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8' };

createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  if (url.pathname.startsWith('/api/')) {
    const { status, body } = handleApi(req.method, req.url, { dbFile, killFile, verifyFile });
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
    res.end(req.method === 'HEAD' ? undefined : JSON.stringify(body));
    return;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405).end(); return; }
  if (url.pathname === '/') { res.writeHead(302, { location: HOME }).end(); return; }
  let p = decodeURIComponent(url.pathname);
  if (p.endsWith('/')) p += 'index.html';
  const file = normalize(join(root, p));
  if (!file.startsWith(root)) { res.writeHead(403).end(); return; }
  try {
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': types[extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' }).end(body);
  } catch { res.writeHead(404).end('not found'); }
}).listen(port, '127.0.0.1', () => {
  console.log(`undertow ui on http://localhost:${port}/  (Shareware Lab, live)`);
  console.log(`store (read-only): ${dbFile}`);
  console.log(`kill file watched: ${killFile}`);
  console.log(`verify-audit record: ${verifyFile}`);
});
