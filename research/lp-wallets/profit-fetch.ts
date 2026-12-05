/**
 * LP wallets, part 4a: fetch each LP wallet's own DLMM profit record from Meteora's public data API
 * (https://dlmm.datapi.meteora.ag, OpenAPI at /api-docs/openapi.json). Read-only GET requests; nothing is signed.
 *
 *   npx tsx research/lp-wallets/wallets.ts          (first; writes out/wallets.json)
 *   npx tsx research/lp-wallets/profit-fetch.ts     (writes out/profit-raw/<wallet>.json, gitignored; resumable)
 *
 * Wallets: every owner in reports/nexus-owners.json and in the baseline reads (out/wallets.json) that is not
 * program-owned (a program's vault aggregates many depositors, so its record is not one LP's decisions).
 * Per wallet: GET /portfolio (pools with closed positions, all-time deposits / withdrawals / claimed fees / PnL,
 * last 365 days of closes) and GET /portfolio/open (pools with open positions, live balances, unclaimed fees),
 * up to MAX_PAGES pages of 50 pools each. The API's rate-limit headers are obeyed.
 */
import fs from "node:fs";
import path from "node:path";

const BASE = "https://dlmm.datapi.meteora.ag";
const OUT = "research/lp-wallets/out/profit-raw";
const MAX_PAGES = 8;
const CONCURRENCY = 3;
const J = (f: string) => JSON.parse(fs.readFileSync(f, "utf8"));

const nexus = J("reports/nexus-owners.json").index as Array<{ owner: string; programOwned: boolean }>;
const W = J("research/lp-wallets/out/wallets.json") as { reads: Array<{ owners: Array<{ owner: string; programOwned: boolean }> }> };
const wallets = [...new Set([
  ...nexus.filter((o) => !o.programOwned).map((o) => o.owner),
  ...W.reads.flatMap((r) => r.owners.filter((o) => !o.programOwned).map((o) => o.owner)),
])];

let remaining = 300, resetAt = 0, calls = 0;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function get(p: string): Promise<any> {
  for (let attempt = 0; attempt < 6; attempt++) {
    if (remaining < 8 && resetAt) { const wait = resetAt * 1000 - Date.now() + 1500; if (wait > 0) await sleep(Math.min(wait, 120_000)); remaining = 300; }
    const res = await fetch(BASE + p, { headers: { "user-agent": "taildrop-research" } });
    calls++;
    const rem = Number(res.headers.get("x-ratelimit-remaining")), rst = Number(res.headers.get("x-ratelimit-reset"));
    if (Number.isFinite(rem)) remaining = rem;
    if (Number.isFinite(rst) && rst > 0) resetAt = rst;
    if (res.status === 429 || res.status >= 500) { await sleep(2000 * (attempt + 1)); remaining = 0; continue; }
    if (!res.ok) return { error: res.status, body: (await res.text()).slice(0, 300) };
    return res.json();
  }
  return { error: "retries" };
}

async function pages(p: string) {
  const pools: unknown[] = [];
  let meta: Record<string, unknown> = {};
  for (let page = 1; page <= MAX_PAGES; page++) {
    const r = await get(`${p}&page=${page}&page_size=50`);
    if (r.error) return { error: r.error, pools, meta };
    const { pools: ps, ...rest } = r;
    pools.push(...(ps ?? []));
    meta = rest;
    if (!r.hasNext) return { pools, meta, truncated: false };
  }
  return { pools, meta, truncated: true };
}

async function one(w: string) {
  const file = path.join(OUT, `${w}.json`);
  if (fs.existsSync(file)) return "cached";
  const closed = await pages(`/portfolio?user=${w}`);
  const open = await pages(`/portfolio/open?user=${w}`);
  fs.writeFileSync(file, JSON.stringify({ wallet: w, fetchedAt: new Date().toISOString(), closed, open }));
  return closed.error || open.error ? "error" : "ok";
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  console.log(`${wallets.length} wallets`);
  const t0 = Date.now();
  const tally: Record<string, number> = {};
  let next = 0;
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    while (next < wallets.length) {
      const w = wallets[next++];
      const s = await one(w);
      tally[s] = (tally[s] ?? 0) + 1;
      const done = Object.values(tally).reduce((a, b) => a + b, 0);
      if (done % 50 === 0) console.log(`${done}/${wallets.length} ${JSON.stringify(tally)} calls=${calls} ${((Date.now() - t0) / 1000).toFixed(0)} s`);
    }
  }));
  console.log(`done ${JSON.stringify(tally)} calls=${calls} ${((Date.now() - t0) / 1000).toFixed(0)} s`);
}

main().catch((e) => { console.error(e); process.exit(1); });
