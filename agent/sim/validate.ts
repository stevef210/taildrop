/**
 * Fill error of the simulator against the Meteora DLMM SDK's swapQuote.
 *
 *   npx tsx agent/sim/validate.ts            recorded + replay sets (offline, deterministic)
 *   npx tsx agent/sim/validate.ts --live     also reads a few pools live (public RPC) and compares
 *                                            with swapQuote on their real BinArray accounts
 *
 * Three sets, from most to least independent of the simulator's own data path:
 *  - live:     simulator on the decoded bins vs swapQuote on the pool's real BinArray accounts, LbPair
 *              (bitmap, stored bin prices) and mints, read in the same snapshot, clock pinned;
 *  - recorded: SDK quotes TailDrop recorded at capture time on the real accounts (tests/fixtures/*.json
 *              and examples/<name>/certificate.json, live state and worst-coalition counterfactuals),
 *              against the simulator on the same decoded snapshot;
 *  - replay:   swapQuote replayed offline (agent/sim/sdk-replay.ts) on every committed snapshot
 *              (baselines/<pool>/<time>.json.gz, fixtures, certificates), both directions, 0.1 % to 300 % of
 *              the side's capacity, and after the worst 1–3 withdrawals.
 * The compared amount is what reaches the user: the SDK's outAmount is net of the output transfer fee.
 * Writes agent/sim/validation/results.json and agent/sim/VALIDATION.md.
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { decodeSnapshot } from "../../src/fixture.js";
import { buildMarket } from "../../src/model/build.js";
import { totalCapacity } from "../../src/engine/quorum.js";
import { buildEnvelope, worstCoalitionForProceeds } from "../../src/engine/envelope.js";
import type { PoolSnapshot } from "../../src/data/meteora.js";
import { fromSnapshot, snapshotSec, withdrawOwners, type SimPool } from "./pool.js";
import { swapExactIn } from "./swap.js";
import { replaySdkQuote, liveSdkQuote, type SdkQuote } from "./sdk-replay.js";

type Set = "live" | "recorded" | "replay";
interface Row {
  set: Set; source: string; pool: string; side: "sellX" | "sellY"; state: string;
  amountIn: string; simOut: string; sdkOut: string; dRaw: string; relErr: number | null;
  simFilled: boolean; sdkFilled: boolean | null; consumedDelta: string | null; bins: number; note?: string;
  /** the Token-2022 per-transfer maximum fee applied to the input / output transfer */
  capIn?: boolean; capOut?: boolean;
}

const rows: Row[] = [];
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const rel = (p: string) => path.relative(root, p).replace(/\\/g, "/");
const toRaw = (x: number, d: number) => BigInt(Math.floor(x * 10 ** d));
const roundRaw = (x: number, d: number) => BigInt(Math.round(x * 10 ** d));

function push(set: Set, source: string, pool: SimPool, side: "sellX" | "sellY", state: string, amountIn: bigint, sim: ReturnType<typeof swapExactIn>, sdkOut: bigint, sdkFilled: boolean | null, sdkConsumed: bigint | null, note?: string) {
  const d = sim.received - sdkOut;
  const inTok = side === "sellX" ? pool.tokenX : pool.tokenY, outTok = side === "sellX" ? pool.tokenY : pool.tokenX;
  const capped = (t: typeof inTok, fee: bigint) => t.hasTransferFee && fee > 0n && fee === t.maxTransferFee;
  const caps = { ...(capped(inTok, sim.transferFeeIn) ? { capIn: true } : {}), ...(capped(outTok, sim.transferFeeOut) ? { capOut: true } : {}) };
  rows.push({ ...caps,
    set, source, pool: pool.pool, side, state, amountIn: amountIn.toString(), simOut: sim.received.toString(), sdkOut: sdkOut.toString(),
    dRaw: d.toString(), relErr: sdkOut > 0n ? Math.abs(Number(d)) / Number(sdkOut) : sim.received === 0n ? 0 : null,
    simFilled: sim.filled, sdkFilled, consumedDelta: sdkConsumed === null ? null : (sim.consumedIn - sdkConsumed).toString(), bins: sim.steps.length, note,
  });
}

function sdkFull(q: SdkQuote, amountIn: bigint) { return !q.noFill && q.consumedIn >= amountIn; }

/** 10 log-spaced sizes over 0.1 %..90 % of the side's capacity, plus 1.2× and 3× (over capacity). */
function sizes(snap: PoolSnapshot, side: "sellX" | "sellY", nowSec: number): bigint[] {
  const b = buildMarket(snap, { side, partition: "address", unknown: "fixed", nowSec });
  const total = totalCapacity(b.market).reduce((a, x) => a + x, 0);
  if (!(total > 0)) return [];
  const lo = Math.log(total * 0.001), hi = Math.log(total * 0.9);
  const xs = Array.from({ length: 10 }, (_, i) => Math.exp(lo + ((hi - lo) * i) / 9)).concat([total * 1.2, total * 3]);
  return xs.map((x) => toRaw(x, b.soldToken.decimals)).filter((x) => x > 0n);
}

/**
 * Sizes on both sides of the point where a Token-2022 fee cap starts to bind (fee = maximum): on the
 * input transfer, and on the output transfer (converted to input at the active-bin price). Empty when
 * no token has a cap reachable within 3x the side's capacity.
 */
function capSizes(snap: PoolSnapshot, side: "sellX" | "sellY", nowSec: number): bigint[] {
  const b = buildMarket(snap, { side, partition: "address", unknown: "fixed", nowSec });
  const total = totalCapacity(b.market).reduce((a, x) => a + x, 0);
  if (!(total > 0)) return [];
  const sfy = side === "sellX";
  const inTok = sfy ? snap.tokenX : snap.tokenY, outTok = sfy ? snap.tokenY : snap.tokenX;
  const bind = (t: typeof inTok) => (t.hasTransferFee && t.transferFeeBps > 0 ? (Number(t.maxTransferFee) * 10_000) / t.transferFeeBps / 10 ** t.decimals : Infinity);
  const out: number[] = [];
  const bi = bind(inTok), bo = bind(outTok) / b.spotPrice; // output UI -> input UI at spot (quote per sold unit)
  for (const t of [bi, bo]) if (Number.isFinite(t)) for (const m of [0.5, 0.9, 1.1, 2, 10]) out.push(t * m);
  return [...new Set(out.filter((x) => x > 0 && x <= total * 3).map((x) => toRaw(x, b.soldToken.decimals)))].filter((x) => x > 0n);
}

function replaySet(source: string, snap: PoolSnapshot, nowSec: number) {
  const pool = fromSnapshot(snap);
  for (const side of ["sellX", "sellY"] as const) {
    const sfy = side === "sellX";
    const xs = [...sizes(snap, side, nowSec), ...capSizes(snap, side, nowSec)];
    for (const x of xs) {
      const sim = swapExactIn(pool, sfy, x, nowSec);
      const q = replaySdkQuote(pool, sfy, x, nowSec);
      push("replay", source, pool, side, "live state", x, sim, q.outAmount, sdkFull(q, x), q.consumedIn);
    }
    // after the worst 1..3 withdrawals for a sale of 30 % of capacity
    const b = buildMarket(snap, { side, partition: "address", unknown: "fixed", nowSec });
    const total = totalCapacity(b.market).reduce((a, v) => a + v, 0);
    const n = b.market.controllers.length;
    if (!(total > 0) || n === 0) continue;
    const env = buildEnvelope(b.market, { maxK: Math.min(3, n) });
    for (let k = 1; k <= Math.min(3, n); k++) {
      const idx = worstCoalitionForProceeds(env, total * 0.3, k);
      const owners = idx.flatMap((i) => b.controllers[i].addresses);
      const st = withdrawOwners(pool, snap.positions, snap.limitOrders, owners);
      for (const f of [0.05, 0.3, 0.8]) {
        const x = toRaw(total * f, b.soldToken.decimals);
        if (x <= 0n) continue;
        const sim = swapExactIn(st, sfy, x, nowSec);
        const q = replaySdkQuote(st, sfy, x, nowSec);
        push("replay", source, pool, side, `worst ${k} withdrawn`, x, sim, q.outAmount, sdkFull(q, x), q.consumedIn);
      }
    }
  }
}

function recordedQuote(source: string, pool: SimPool, side: "sellX" | "sellY", state: string, st: SimPool, nowSec: number, q: { amountIn: number; sdkOut: number | null; sdkConsumedIn?: number | null }) {
  if (q.sdkOut === null) return;
  const sfy = side === "sellX";
  const dIn = sfy ? pool.tokenX.decimals : pool.tokenY.decimals, dOut = sfy ? pool.tokenY.decimals : pool.tokenX.decimals;
  const x = toRaw(q.amountIn, dIn);
  const sim = swapExactIn(st, sfy, x, nowSec);
  const consumed = q.sdkConsumedIn === undefined || q.sdkConsumedIn === null ? null : roundRaw(q.sdkConsumedIn, dIn);
  push("recorded", source, pool, side, state, x, sim, roundRaw(q.sdkOut, dOut), consumed === null ? null : consumed >= x - 1n, consumed);
}

// ── committed snapshots ──
const sources: Array<{ source: string; snap: PoolSnapshot; nowSec: number; recorded?: (pool: SimPool, snap: PoolSnapshot) => void }> = [];
for (const d of fs.readdirSync(path.join(root, "baselines"))) {
  for (const f of fs.readdirSync(path.join(root, "baselines", d)).filter((f) => f.endsWith(".json.gz"))) {
    const p = path.join(root, "baselines", d, f);
    const snap = decodeSnapshot(JSON.parse(zlib.gunzipSync(fs.readFileSync(p)).toString("utf8")));
    sources.push({ source: rel(p), snap, nowSec: snapshotSec(snap) });
  }
}
for (const f of fs.readdirSync(path.join(root, "tests/fixtures")).filter((f) => f.endsWith(".json"))) {
  const p = path.join(root, "tests/fixtures", f);
  const j = JSON.parse(fs.readFileSync(p, "utf8"));
  const snap = decodeSnapshot(j);
  sources.push({
    source: rel(p), snap, nowSec: j.nowSec,
    recorded: (pool) => { for (const side of ["sellX", "sellY"] as const) for (const q of j.sides?.[side]?.quotes ?? []) recordedQuote(rel(p), pool, side, side + " live state", pool, j.nowSec, q); },
  });
}
for (const d of fs.readdirSync(path.join(root, "examples"))) {
  const p = path.join(root, "examples", d, "certificate.json");
  if (!fs.existsSync(p)) continue;
  const c = JSON.parse(fs.readFileSync(p, "utf8"));
  const snap = decodeSnapshot(c.snapshot);
  const nowSec = c.snapshotRead.nowSec;
  sources.push({
    source: rel(p), snap, nowSec,
    recorded: (pool, s) => {
      const side = c.claim.side as "sellX" | "sellY";
      for (const q of c.evidence.sdkQuotes.baseline ?? []) recordedQuote(rel(p), pool, side, "live state", pool, nowSec, q);
      for (const cf of c.evidence.sdkQuotes.counterfactual ?? []) {
        const st = withdrawOwners(pool, s.positions, s.limitOrders, cf.removed);
        for (const q of cf.checks ?? []) recordedQuote(rel(p), pool, side, `k=${cf.k} withdrawn (${cf.removed.length} controllers)`, st, nowSec, q);
      }
      for (const dc of c.evidence.sdkQuotes.decisive ?? []) {
        const st = withdrawOwners(pool, s.positions, s.limitOrders, dc.removed);
        if (dc.sale) recordedQuote(rel(p), pool, side, `decisive k=${dc.k} withdrawn`, st, nowSec, dc.sale);
      }
    },
  });
}

for (const s of sources) {
  const pool = fromSnapshot(s.snap);
  s.recorded?.(pool, s.snap);
  replaySet(s.source, s.snap, s.nowSec);
}

// ── live pools ──
const LIVE_POOLS = (process.env.UNDERTOW_LIVE_POOLS ?? [
  "2ZWxT3niYjyudmDMDVar9ajNE42RkwYdzZBh6TiMuKQY", // Token-2022, 0.2 % transfer fee
  "4HTy7aTjPm5PTSEws2yWRDPX6gjWM6sC2dV5mv9u8JsH", // Token-2022, 1 % transfer fee
  "8uwFMFCUDi61rgT1e6bUuDEfaUcN6roSoL7qHkp2NtHk", // fee mode OnlyY (fee on output when selling X), 1 % transfer fee, limit orders
  "9ToMYnmEeYKc1AWYAFo8yjPKM1bt3vPhgw1U6qh9RxBd", // limit orders
  "CcXK5ixHDZ4uxCYqrgKx6VBUR4wACu6fw7KfKUvaZdMY", // 3 positions
  "Diy8bJcVUqwEtXaRXBADEKBYSpH8MJNwmJ9vodMsHyKv", // KLED/SOL
  "FJs4LN9SpSUW5gdePMbBitncsLfh7ZvE7r4XaVUQ7LXt", // bin step 2, many bins
  // Token-2022 per-transfer cap that binds at ordinary sizes (found by scanning all ~138k DLMM pools'
  // fee mints on 2026-12-04; 13 pool sides of 2,887 with a transfer fee had a cap below the reserve)
  "DzTF9ZRoxngabYgXCrsNiuwTy4imkmrW6mQ621mUoZPi", // LAUNCHCOIN/SOL: 2 % capped at 0.02 LAUNCHCOIN (binds above 1 token)
  "8ZhY8wxxr3AsGCmzrNYy34shZHid6spM4U2x59otWWx7", // SHADOW/SOL: 0.5 % capped at 0.000003 SHADOW, fee mode OnlyY
].join(",")).split(",");
if (process.argv.includes("--live")) {
  const { createConnection } = await import("../../src/data/rpc.js");
  const { loadPoolSnapshot } = await import("../../src/data/meteora.js");
  const { conn } = createConnection(process.env.UNDERTOW_RPC_URL ?? "https://api.mainnet-beta.solana.com") as any;
  for (const addr of LIVE_POOLS) {
    try {
      const snap = await loadPoolSnapshot(conn, addr);
      const nowSec = snapshotSec(snap);
      const pool = fromSnapshot(snap);
      for (const side of ["sellX", "sellY"] as const) {
        const sfy = side === "sellX";
        for (const x of [...sizes(snap, side, nowSec), ...capSizes(snap, side, nowSec)]) {
          const sim = swapExactIn(pool, sfy, x, nowSec);
          const q = liveSdkQuote(snap.dlmm, snap.binArrayAccounts, sfy, x, nowSec);
          push("live", `live ${snap.fetchedAt}`, pool, side, "live state", x, sim, q.outAmount, sdkFull(q, x), q.consumedIn, snap.attempts > 1 ? `read in ${snap.attempts} attempts` : undefined);
        }
      }
      console.error(`live ${addr}: ok`);
    } catch (e) {
      console.error(`live ${addr}: ${(e as Error).message}`);
    }
  }
}

// ── summary ──
// live rows are kept in their own file, so an offline rerun keeps the last live comparison
const outDir = path.join(root, "agent/sim/validation");
fs.mkdirSync(outDir, { recursive: true });
const livePath = path.join(outDir, "live.json");
if (process.argv.includes("--live")) fs.writeFileSync(livePath, JSON.stringify({ generatedBy: "agent/sim/validate.ts --live", at: new Date().toISOString(), pools: LIVE_POOLS, rows: rows.filter((r) => r.set === "live") }));
else if (fs.existsSync(livePath)) rows.push(...JSON.parse(fs.readFileSync(livePath, "utf8")).rows);

const q = (xs: number[], p: number) => { if (!xs.length) return NaN; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * (s.length - 1)))]; };
function summarize(rs: Row[]) {
  const bothFull = rs.filter((r) => r.simFilled && r.sdkFilled === true);
  const fillDisagree = rs.filter((r) => r.sdkFilled !== null && r.simFilled !== r.sdkFilled);
  const errs = rs.filter((r) => r.relErr !== null).map((r) => r.relErr!);
  const absRaw = rs.map((r) => Math.abs(Number(r.dRaw)));
  return {
    quotes: rs.length,
    pools: new Set(rs.map((r) => r.pool)).size,
    exactRaw: rs.filter((r) => r.dRaw === "0").length,
    within1Raw: absRaw.filter((x) => x <= 1).length,
    maxAbsRaw: Math.max(0, ...absRaw),
    bothFull: bothFull.length,
    partialOrNoFill: rs.length - bothFull.length,
    fillStatusDisagree: fillDisagree.length,
    relErr: { median: q(errs, 0.5), p95: q(errs, 0.95), p99: q(errs, 0.99), max: errs.length ? Math.max(...errs) : NaN },
    consumedMismatch: rs.filter((r) => r.consumedDelta !== null && r.consumedDelta !== "0").length,
    capApplied: rs.filter((r) => r.capIn || r.capOut).length,
    capAppliedExact: rs.filter((r) => (r.capIn || r.capOut) && r.dRaw === "0").length,
  };
}
const sets: Set[] = ["live", "recorded", "replay"];
const summary = Object.fromEntries(sets.map((s) => [s, summarize(rows.filter((r) => r.set === s))]));
const worst = [...rows].filter((r) => r.dRaw !== "0").sort((a, b) => Math.abs(Number(b.dRaw)) - Math.abs(Number(a.dRaw))).slice(0, 15);
/** one row per line: readable diffs between runs */
const dump = (head: object, rs: Row[]) => JSON.stringify(head, null, 1).replace(/\n}$/, `,\n "rows": [\n${rs.map((r) => "  " + JSON.stringify(r)).join(",\n")}\n ]
}
`);
fs.writeFileSync(path.join(outDir, "results.json"), dump({ generatedBy: "agent/sim/validate.ts", summary, worst }, rows.filter((r) => r.set !== "live")));

const liveAt: string | null = fs.existsSync(livePath) ? JSON.parse(fs.readFileSync(livePath, "utf8")).at : null;
const fmt = (x: number) => (Number.isNaN(x) ? "–" : x === 0 ? "0" : x.toExponential(1));
let md = `# Undertow simulator vs Meteora SDK swapQuote\n\nGenerated by \`npx tsx agent/sim/validate.ts\` (live set: \`--live\`, last run ${liveAt ?? "never"}). Raw rows: \`agent/sim/validation/results.json\` and \`live.json\`.\n\n`;
md += `Compared amount: what reaches the user (SDK \`outAmount\`, net of the output transfer fee), raw integer units. Δ = simulator − SDK.\n\n`;
md += `| set | quotes | pools | Δ = 0 raw | max abs Δ raw | rel. error median / p95 / max | fill status disagrees | consumed-in differs | transfer-fee cap applied (exact) |\n|---|---|---|---|---|---|---|---|---|\n`;
for (const s of sets) {
  const m = summary[s];
  if (!m.quotes) { md += `| ${s} | 0 | – | – | – | – | – | – | – |\n`; continue; }
  md += `| ${s} | ${m.quotes} | ${m.pools} | ${m.exactRaw} (${((100 * m.exactRaw) / m.quotes).toFixed(1)} %) | ${m.maxAbsRaw} | ${fmt(m.relErr.median)} / ${fmt(m.relErr.p95)} / ${fmt(m.relErr.max)} | ${m.fillStatusDisagree} | ${m.consumedMismatch} | ${m.capApplied} (${m.capAppliedExact}) |\n`;
}
md += `\nSets: **live** = simulator on the decoded bins vs swapQuote on the pool's real BinArray accounts read in the same snapshot; **recorded** = SDK quotes recorded at capture time (fixtures and certificates, including worst-coalition counterfactuals); **replay** = swapQuote replayed offline on every committed snapshot, 0.1 %–300 % of side capacity and after the worst 1–3 withdrawals (shares the simulator's bin data, so it checks traversal, fees and transfer fees, not the decoding).\n`;
if (worst.length) {
  md += `\n## Largest differences\n\n| set | source | side | state | amount in | sim | SDK | Δ raw |\n|---|---|---|---|---|---|---|---|\n`;
  for (const r of worst) md += `| ${r.set} | ${r.source} | ${r.side} | ${r.state} | ${r.amountIn} | ${r.simOut} | ${r.sdkOut} | ${r.dRaw} |\n`;
} else md += `\nEvery compared quote matched to the raw unit.\n`;
fs.writeFileSync(path.join(root, "agent/sim/VALIDATION.md"), md);
console.log(md);
