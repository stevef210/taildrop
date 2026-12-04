/**
 * Record a pool the web app can open without Solana RPC or CoinGecko: one chain read, every
 * pool-page response computed from it, written to examples/<dir>/ (default: BTC/SOL in examples/btc-sol).
 *
 *   npx tsx scripts/record-example.ts [--pool <address> --dir <name>] [--sizeUsd 2000] [--eps 0.05] [--note "<text>"]
 *   (RPC_URL and the CoinGecko key from .env)
 *
 * --note sets the one-line note shown with the recording, e.g. what the token is. BTC/SOL gets its
 * own note by default; other pools get none unless one is given.
 *
 * The server serves every examples/<dir>/ at /api/recorded/…, and a pool page reads them when its
 * link carries recorded=1. The certificate verifies offline:
 *   npx tsx scripts/verify-certificate.ts examples/<dir>/certificate.json
 *
 * Every response is computed from the same snapshot (the service keeps it for the whole run);
 * the script stops without writing anything if they disagree on the read or the prices. It also
 * prints whether the read shows the demo's contrast: the usual stress test (remove the LPs with the
 * most sell-side liquidity) still holds at the exact Exit Quorum. The market moves, so re-record
 * when it does not.
 */
import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { ExitQuorumService } from "../src/service.js";

const BTC_SOL = "2tFYCTqYJ2pyrb7CeA824o2Ybq3jq7agvr3Qpv2uVDmL"; // BTC / SOL ("BTC" is the Solana token C5xph2…pump, not Bitcoin)
const arg = (name: string, d: number) => { const i = process.argv.indexOf(`--${name}`); const v = i > 0 ? Number(process.argv[i + 1]) : d; if (!(v > 0)) throw new Error(`--${name} must be a positive number`); return v; };
const str = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  if (i < 0) return undefined;
  const v = process.argv[i + 1];
  if (v === undefined || v.startsWith("--") || !v.trim()) throw new Error(`--${name} needs a value`);
  return v.trim();
};
const POOL = str("pool") ?? BTC_SOL;
if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(POOL)) throw new Error("--pool must be a pool address");
const DIR = str("dir") ?? (POOL === BTC_SOL ? "btc-sol" : undefined);
if (!DIR || !/^[a-z0-9-]+$/.test(DIR)) throw new Error("--dir <name> (lowercase letters, digits, dashes) is required with --pool");
const NOTE = str("note") ?? (POOL === BTC_SOL ? "\"BTC\" here is the Solana token C5xph2…pump, not Bitcoin." : undefined);
const SCENARIO = { sizeUsd: arg("sizeUsd", 2000), eps: arg("eps", 0.05) };
const OUT = path.resolve("examples", DIR);

const svc = new ExitQuorumService(undefined, 3_600_000); // one snapshot for the whole recording
const req = { pool: POOL, eps: SCENARIO.eps, sizeUsd: SCENARIO.sizeUsd, reference: "pool" as const, epsBasis: "all-in" as const };
const step = async <T>(name: string, f: () => Promise<T>): Promise<T> => {
  const t0 = Date.now();
  const r = await f();
  console.log(`${name.padEnd(12)} ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  return r;
};

const pool = await step("pool", () => svc.analyze({ ...req, verify: true }));
const soldMint = pool.tokens.sold.mint;
const { passport, certificate } = await step("passport", () => svc.passportWithCertificate(req));
const architect = await step("architect", () => svc.architect({ ...req, kMax: 5 }));
const changes = await step("changes", () => svc.changes({ ...req, sell: soldMint }));
const context = await step("context", () => svc.context(POOL, soldMint));
const venues = await step("venues", () => svc.venues(soldMint));
const token = await step("token", () => svc.token(soldMint, SCENARIO.eps, SCENARIO.sizeUsd, 5, POOL));

// One chain read and one set of prices behind every file, or nothing is written.
const problems: string[] = [];
// the same CoinGecko price can come back rounded differently by two endpoints
const same = (x: number | null, y: number | null) => x === y || (x !== null && y !== null && Math.abs(x - y) <= 1e-9 * Math.abs(y));
if (certificate.snapshotRead.fetchedAt !== pool.fetchedAt) problems.push(`certificate read ${certificate.snapshotRead.fetchedAt} vs pool ${pool.fetchedAt}`);
if (!same(architect.soldUsd, pool.market.soldUsd)) problems.push(`architect price ${architect.soldUsd} vs pool ${pool.market.soldUsd}`);
if (!same(changes.soldUsd, pool.market.soldUsd)) problems.push(`changes price ${changes.soldUsd} vs pool ${pool.market.soldUsd}`);
if (!same(certificate.tokens.sold.usd, pool.market.soldUsd)) problems.push(`certificate price ${certificate.tokens.sold.usd} vs pool ${pool.market.soldUsd}`);
if (passport.verification.certificate.digest !== certificate.digest) problems.push("passport does not carry this certificate's digest");
if (problems.length) { console.error(`Not written, the responses disagree:\n  ${problems.join("\n  ")}\nRun it again.`); process.exit(1); }

// The demo's contrast: the largest-LP stress test against the exact worst case, at this sale.
const size = pool.params.size!;
const breaksAt = (R: number[]) => { const k = R.findIndex((x) => x < size * (1 - 1e-12)); return k < 0 ? null : k; };
const contrast = { exactQ: pool.quorum, largestLpQ: breaksAt(pool.naiveDepth), kMax: pool.naiveDepth.length - 1 };
// same test as the pool page's "The usual stress test gives the opposite answer" box
const q = pool.quorum;
const opposite = q !== null && q >= 1 && q < pool.naiveDepth.length && pool.naiveDepth[q] >= size;

const status = await svc.status();
const manifest = {
  format: "taildrop-recorded-example/1",
  name: pool.market.coingecko?.name ?? (POOL === BTC_SOL ? "BTC / SOL" : `${pool.tokens.sold.symbol ?? "?"} / ${pool.tokens.quote.symbol ?? "?"}`),
  ...(NOTE ? { note: NOTE } : {}),
  dir: DIR,
  pool: POOL,
  soldMint,
  quoteMint: pool.tokens.quote.mint,
  scenario: { sizeUsd: SCENARIO.sizeUsd, eps: SCENARIO.eps, sell: soldMint, ref: "pool", basis: "all-in" },
  read: { fetchedAt: pool.fetchedAt, slot: certificate.snapshotRead.slots.pair },
  recordedAt: new Date().toISOString(),
  build: { release: status.release, gitCommit: status.gitCommit, certificateVersion: status.certificateVersion, passportFormat: status.passportFormat },
  certificateDigest: certificate.digest,
  quorum: pool.quorum,
  /** largestLpQ: withdrawals of the LPs with the most sell-side liquidity that break the sale (null: none within kMax) */
  contrast: { ...contrast, opposite },
  files: ["pool", "architect", "changes", "context", "venues", "token", "passport", "certificate"],
};

fs.mkdirSync(OUT, { recursive: true });
const write = (name: string, body: unknown) => fs.writeFileSync(path.join(OUT, `${name}.json`), JSON.stringify(body));
for (const [name, body] of Object.entries({ pool, architect, changes, context, venues, token, passport, certificate })) write(name, body);
fs.writeFileSync(path.join(OUT, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
console.log(`\nWrote ${OUT}: ${manifest.name}, Exit Quorum ${pool.quorum ?? "none within the budget"}, read ${pool.fetchedAt}, slot ${manifest.read.slot}`);
console.log(opposite
  ? `Contrast present: the usual stress test still holds after ${q} exits; the exact worst ${q} break the sale (largest-LP Q ${contrast.largestLpQ ?? `> ${contrast.kMax}`}).`
  : `No contrast in this read: the usual stress test gives the same answer (exact Q ${q ?? "none"}, largest-LP Q ${contrast.largestLpQ ?? `> ${contrast.kMax}`}). Re-record later or pick another pool.`);
console.log(`Open it at #/pool/${POOL}?recorded=1`);
process.exit(0);
