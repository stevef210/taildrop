/**
 * Exit Quorum snapshot collector — data source for test T1 (does Q predict depth loss /
 * price drops?) and T2 (how fast does Q move?).
 *
 * Every CADENCE minutes it reads a fixed panel of CoinGecko-discovered Meteora DLMM
 * pools from chain, computes the worst-case depth curve R_k (k = 0..KMAX) and the
 * Exit Quorum at fixed USD sale sizes, joins CoinGecko price / volume / reserve /
 * composition / buy-sell breakdown, and appends one JSON line per pool to
 * data/collector/YYYY-MM-DD.jsonl. Every 6 h per token it also records CoinGecko token
 * info (GT score, holders), top holders and exchange tickers (±2 % depth) to
 * data/collector/tokens-YYYY-MM-DD.jsonl.
 *
 * The panel is frozen at first start (data/collector/panel.json) so that the
 * outcome cannot influence which pools are observed. Restarting resumes the
 * same panel; the output is append-only.
 *
 * Schema 4 (2026-12-03) adds provenance and quality flags to every new row, without dropping any
 * row for a flag: solverCommit (+ solverDirty), modelVersion, collectorRunId, panelId (hash of the
 * frozen panel), captureStartedAt / captureCompletedAt, and qualityFlags:
 *   share-mismatch           snapshot not consistent: position shares do not reconcile with bins
 *   attribution-below-99pct  less than 99 % of sell-side liquidity attributed to a controller
 *   traversal-violation      net price rises along the swap order (best-first fill ≠ program fill)
 *   transfer-fee-cap-binds   a token's per-transfer fee cap binds at one of the sale sizes
 *   slot-spread-over-150     the accounts were read more than 150 slots apart
 *   missing-usd-price        no CoinGecko USD price for the sold token (USD fields are null)
 *   capture-error            the pool could not be read (row.error says why)
 * Older rows (schema 1–3) stay readable: scripts/lib/collector-dataset.ts loads every schema.
 *
 * Additive fields (2026-12-04, still schema 4; older schema-4 rows simply lack them):
 *   pool rows   cgFetchedAt   when this cycle's batched CoinGecko read returned (row.cg is that read)
 *               eps[].capacityK / eps[].soloK   one-shot baselines (b) in-band capacity and (c) solo
 *                             impact, k ≤ KMAX (scripts/lib/ranked-baselines.ts), for the method study
 *               lpFlow        per-bin LP flow from bin arrays alone (scripts/lib/lp-flow.ts): bin liquidity
 *                             valued at its own price, M_b = p_b x_b + y_b in token-Y units, is unchanged by
 *                             swaps, so ΔM_b against the pool's previous capture in this run is the net LP
 *                             flow per bin (sparse, delta-encoded ids). Summary: in / out / net, W1 between
 *                             profiles, net flow inside the 2/5/10 % sale bands. A full M profile ("anchor")
 *                             is written on the pool's first capture of a run and at 00/06/12/18 UTC. prev
 *                             names the capture the flow is measured from (null: first capture, no flow).
 *   token rows  captureStartedAt / captureCompletedAt   ts is stamped BEFORE the holder, security and
 *                             exchange requests run; captureCompletedAt is when the last one returned
 * Times and quality tiers are read by scripts/lib/collector-dataset.ts (docs/RESEARCH-GATES.md).
 *
 *   npx tsx scripts/collector.ts [--panel 200] [--cadence 30] [--once] [--refresh-panel]
 */
import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createHash, randomUUID } from "node:crypto";
import { createConnection } from "../src/data/rpc.js";
import { loadPoolSnapshot, poolPrograms, DLMM_PROGRAM_ID } from "../src/data/meteora.js";
import { CoinGecko, type PoolSummary } from "../src/data/coingecko.js";
import { buildMarket } from "../src/model/build.js";
import { dualCurve, largestByValueCurve, greedyCurve, quorumFromCurve, hhi } from "../src/engine/quorum.js";
import { marginalDepth } from "../src/context.js";
import { transferFeeCapBinds } from "../src/analysis.js";
import { inBandCapacityCurve, soloImpactCurve } from "./lib/ranked-baselines.js";
import { LP_FLOW_VERSION, lpFlowField, profileOf, type Profile } from "./lib/lp-flow.js";

const args = process.argv.slice(2);
const opt = (name: string, def: number) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? Number(args[i + 1]) : def;
};
const PANEL = opt("panel", 200);
const CADENCE_MIN = opt("cadence", 30);
const ONCE = args.includes("--once");
const REFRESH = args.includes("--refresh-panel");

const DIR = path.resolve(process.env.COLLECTOR_DIR ?? "data/collector");
const EPS = [0.02, 0.05, 0.1];
const SIZES_USD = [500, 2_000, 10_000, 50_000];
const KMAX = 10;
const SCHEMA = 4;
/** the bin model and options every row is computed with (bump when the model or its options change) */
const MODEL_VERSION = "dlmm-static-bin/1 partition=address unknown=fixed tau=spot*(1-eps)";
const SLOT_SPREAD_MAX = 150;
const ATTRIBUTION_MIN = 0.99;

/** each pool's last bin-liquidity profile in this run, for lpFlow (lost on restart: the next row is an anchor) */
const lpPrev = new Map<string, { cycle: string; slot: number; profile: Profile }>();

/** Provenance stamped on every row of this collector run. */
type Provenance = { solverCommit: string; solverDirty: boolean | null; modelVersion: string; collectorRunId: string; panelId: string };
function gitInfo() {
  const git = (cmd: string) => execSync(`git ${cmd}`, { cwd: path.dirname(fileURLToPath(import.meta.url)), stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
  let solverCommit = "unknown", solverDirty: boolean | null = null;
  try { solverCommit = git("rev-parse HEAD"); } catch { /* not a git checkout */ }
  try { solverDirty = git("status --porcelain -- ../src ../scripts/collector.ts ../scripts/lib").length > 0; } catch { /* unknown */ }
  return { solverCommit, solverDirty };
}
/** hash of the frozen panel: its pool addresses, sorted (independent of file formatting) */
const panelHash = (pools: PoolSummary[]) => createHash("sha256").update([...pools.map((p) => p.address)].sort().join("\n")).digest("hex").slice(0, 16);
/** token-level CoinGecko data (GT score, holders, top holders, CEX tickers) refresh interval */
const TOKEN_REFRESH_MS = 6 * 3.6e6;

fs.mkdirSync(DIR, { recursive: true });
const logFile = path.join(DIR, "collector.log");
function log(msg: string) {
  const line = `${new Date().toISOString()} ${msg}`;
  console.log(line);
  fs.appendFileSync(logFile, line + "\n");
}
function writeStatus(s: Record<string, unknown>) {
  fs.writeFileSync(path.join(DIR, "status.json"), JSON.stringify({ pid: process.pid, schema: SCHEMA, panel: PANEL, cadenceMin: CADENCE_MIN, ...s }, null, 2));
}

async function loadPanel(cg: CoinGecko): Promise<PoolSummary[]> {
  const file = path.join(DIR, "panel.json");
  if (!REFRESH && fs.existsSync(file)) {
    const p = JSON.parse(fs.readFileSync(file, "utf8"));
    log(`panel: ${p.pools.length} pools (frozen ${p.createdAt})`);
    return p.pools;
  }
  const pools = await cg.discoverCohort({ minReserve: 10_000, maxReserve: 2_000_000, limit: PANEL, maxPages: 25 });
  fs.writeFileSync(file, JSON.stringify({ createdAt: new Date().toISOString(), criteria: { dex: "meteora", minReserve: 10_000, maxReserve: 2_000_000, excludeMajors: true, sort: "h24_volume_usd_desc" }, pools }, null, 2));
  log(`panel: discovered and froze ${pools.length} pools`);
  return pools;
}

const r = (x: number, d = 6) => (Number.isFinite(x) ? Number(x.toPrecision(d)) : null);

async function cycle(cg: CoinGecko, conn: ReturnType<typeof createConnection>["conn"], panel: PoolSummary[], cycleId: string, prov: Provenance) {
  const t0 = Date.now();
  // CoinGecko state first (one batched call per 30 pools), so market data and chain state are close in time.
  const cgNow = new Map<string, PoolSummary>();
  let cgFetchedAt: string | null = null;
  try {
    for (const p of await cg.poolsMulti(panel.map((p) => p.address))) cgNow.set(p.address, p);
    cgFetchedAt = new Date().toISOString();
  } catch (e) {
    log(`coingecko batch failed: ${(e as Error).message.slice(0, 160)}`);
  }
  const outFile = path.join(DIR, `${new Date().toISOString().slice(0, 10)}.jsonl`);
  let ok = 0, failed = 0;
  for (const p of panel) {
    const ts = Date.now();
    const g = cgNow.get(p.address) ?? null;
    const row: any = { schema: SCHEMA, cycle: cycleId, ts: new Date(ts).toISOString(), pool: p.address, name: p.name, baseToken: p.baseToken, ...prov, captureStartedAt: new Date(ts).toISOString() };
    const flags: string[] = [];
    row.cgFetchedAt = g ? cgFetchedAt : null;
    row.cg = g && {
      reserveUsd: g.reserveUsd, volume24hUsd: g.volume24hUsd, baseUsd: g.baseTokenPriceUsd, quoteUsd: g.quoteTokenPriceUsd,
      priceChange24h: g.priceChange24h, tx24h: g.transactions24h, fdvUsd: g.fdvUsd, marketCapUsd: g.marketCapUsd,
      // schema 2: CoinGecko composition, buy/sell breakdown, multi-window activity, locked liquidity
      baseBalance: g.ext?.baseBalance ?? null, quoteBalance: g.ext?.quoteBalance ?? null,
      buyVolume24hUsd: g.ext?.buyVolume24hUsd ?? null, sellVolume24hUsd: g.ext?.sellVolume24hUsd ?? null,
      volumeUsd: g.ext?.volumeUsd ?? null, priceChangePct: g.ext?.priceChangePct ?? null,
      txH1: g.ext?.tx?.h1 ?? null, txH24: g.ext?.tx?.h24 ?? null, lockedLiquidityPct: g.ext?.lockedLiquidityPct ?? null,
    };
    try {
      const snap = await loadPoolSnapshot(conn, p.address);
      // sell the long-tail (CoinGecko base) token
      const side = p.baseToken === snap.tokenY.mint ? "sellY" : "sellX";
      const b = buildMarket(snap, { side, partition: "address", unknown: "fixed", nowSec: ts / 1000 });
      const spot = b.spotPrice;
      // USD per quote unit from CoinGecko; sold-token USD derived through the pool price for consistency
      const quoteUsd = g ? (b.quoteToken.mint === g.quoteToken ? g.quoteTokenPriceUsd : g.baseTokenPriceUsd) : null;
      const soldUsd = quoteUsd !== null ? spot * quoteUsd : null;
      const cov = b.coverage;
      const feeCapBinds = soldUsd !== null && soldUsd > 0 ? SIZES_USD.some((usd) => transferFeeCapBinds(snap, b, usd / soldUsd)) : null;
      if (cov.shareReconciliation.mismatchedBins > 0) flags.push("share-mismatch");
      if (cov.attributedFraction < ATTRIBUTION_MIN) flags.push("attribution-below-99pct");
      if (cov.traversalViolations > 0) flags.push("traversal-violation");
      if (feeCapBinds) flags.push("transfer-fee-cap-binds");
      if (cov.slotSpread > SLOT_SPREAD_MAX) flags.push("slot-spread-over-150");
      if (!(soldUsd !== null && Number.isFinite(soldUsd) && soldUsd > 0)) flags.push("missing-usd-price");
      const vals = b.controllers.filter((c) => c.kind !== "unattributed").map((c) => c.quoteValue).sort((x, y) => y - x);
      const tot = vals.reduce((s, v) => s + v, 0);
      row.chain = {
        slot: snap.slots.binArrays, side, soldMint: b.soldToken.mint, quoteMint: b.quoteToken.mint,
        activeId: snap.activeId, binStep: snap.binStep, spot: r(spot, 10), activeFee: r(b.activeFee), soldUsd: soldUsd === null ? null : r(soldUsd, 8),
        controllers: b.market.controllers.length, positions: snap.positions.length, limitOrders: snap.limitOrders.length,
        quoteTotal: r(b.coverage.quoteTotal), hhi: r(hhi(b.market)),
        top1: tot > 0 ? r(vals[0] / tot) : null, top3: tot > 0 ? r(vals.slice(0, 3).reduce((s, v) => s + v, 0) / tot) : null,
        attributed: r(b.coverage.attributedFraction), locked: r(b.coverage.locked), recon: b.coverage.shareReconciliation.mismatchedBins,
        programOwned: r(b.controllers.filter((c) => c.programOwned).reduce((s, c) => s + c.quoteValue, 0) / Math.max(1e-18, tot)),
        slotSpread: b.coverage.slotSpread,
        // schema 2: chain balances (cross-check vs CoinGecko composition) and −2 % marginal depth (vs CoinGecko ticker depth)
        reserveX: r(Number([...snap.bins.values()].reduce((a, x) => a + x.amountX, 0n)) / 10 ** snap.tokenX.decimals, 8),
        reserveY: r(Number([...snap.bins.values()].reduce((a, x) => a + x.amountY, 0n)) / 10 ** snap.tokenY.decimals, 8),
        down2pct: r(marginalDepth(b, 0.02)), down2pctUsd: soldUsd === null ? null : r(marginalDepth(b, 0.02) * soldUsd, 5),
        // schema 4: the numbers behind the quality flags
        traversalViolations: cov.traversalViolations, transferFeeCapBinds: feeCapBinds,
      };
      row.eps = EPS.map((eps) => {
        const tau = spot * (1 - eps);
        const R = dualCurve(b.market, tau).worstDepth; // sold-token units
        const naive = largestByValueCurve(b.market, tau, KMAX);
        const Rk = Array.from(R.slice(0, KMAX + 1));
        const q = SIZES_USD.map((usd) => {
          if (soldUsd === null || !(soldUsd > 0)) return { usd, Q: null, margin: null };
          const size = usd / soldUsd;
          const Q = quorumFromCurve(R, size); // null = no finite quorum (unattributed liquidity alone suffices)
          const margin = Q === null || Q === 0 ? null : Math.min(Math.abs(R[Q - 1] - size), Math.abs(size - R[Q])) / size;
          return { usd, Q: Q === null ? null : Q, margin: margin === null ? null : r(margin, 4) };
        });
        return {
          eps,
          Rk: Rk.map((x) => r(x)),
          RkUsd: soldUsd === null ? null : Rk.map((x) => r(x * soldUsd, 5)),
          naive1: r(naive[1] ?? NaN), naive2: r(naive[2] ?? NaN),
          // schema 3: full comparison curves for the method study (scripts/panel-study.ts)
          naiveK: Array.from(naive).map((x) => r(x)),
          greedyK: Array.from(greedyCurve(b.market, tau, KMAX)).map((x) => r(x)),
          // one-shot baselines (b) and (c), additive 2026-12-04
          capacityK: Array.from(inBandCapacityCurve(b.market, tau, KMAX)).map((x) => r(x)),
          soloK: Array.from(soloImpactCurve(b.market, tau, KMAX)).map((x) => r(x)),
          floor: r(R[R.length - 1]), // depth left when every controller exits (unattributed/locked only)
          q,
        };
      });
      // per-bin LP flow (additive; a failure here never drops the row's other fields)
      try {
        const prof = profileOf(snap);
        const yUsd = quoteUsd === null ? null : b.quoteToken.mint === snap.tokenY.mint ? quoteUsd : soldUsd;
        row.lpFlow = lpFlowField(prof, lpPrev.get(p.address), { cycleId, activeId: snap.activeId, side, yUsd });
        lpPrev.set(p.address, { cycle: cycleId, slot: snap.slots.binArrays, profile: prof });
      } catch (e) {
        row.lpFlow = { v: LP_FLOW_VERSION, error: (e as Error).message.slice(0, 160) };
      }
      ok++;
    } catch (e) {
      row.error = (e as Error).message.slice(0, 200);
      flags.push("capture-error");
      failed++;
    }
    row.ms = Date.now() - ts;
    row.captureCompletedAt = new Date(ts + row.ms).toISOString();
    row.qualityFlags = flags;
    fs.appendFileSync(outFile, JSON.stringify(row) + "\n");
  }
  const tokens = await refreshTokens(cg, panel, prov);
  return { ok, failed, ms: Date.now() - t0, outFile, tokens };
}

/**
 * Token-level CoinGecko data, refreshed every TOKEN_REFRESH_MS per token:
 * GeckoTerminal token info (GT score, holder count/distribution, authorities, honeypot),
 * top holders (for exit-pressure vs depth), and — for CoinGecko-listed coins — every
 * exchange ticker with CoinGecko's ±2 % depth (exits outside this pool).
 */
const tokenSeen = new Map<string, number>();
async function refreshTokens(cg: CoinGecko, panel: PoolSummary[], prov: Provenance) {
  const file = path.join(DIR, `tokens-${new Date().toISOString().slice(0, 10)}.jsonl`);
  let n = 0;
  for (const mint of new Set(panel.map((p) => p.baseToken))) {
    if (Date.now() - (tokenSeen.get(mint) ?? 0) < TOKEN_REFRESH_MS) continue;
    const startedAt = new Date().toISOString();
    const row: any = { schema: SCHEMA, kind: "token", ts: startedAt, mint, collectorRunId: prov.collectorRunId, solverCommit: prov.solverCommit, panelId: prov.panelId, captureStartedAt: startedAt };
    const grab = async <T>(k: string, f: () => Promise<T>) => { try { row[k] = await f(); } catch (e) { row[k] = { error: (e as Error).message.slice(0, 160) }; } };
    await grab("risk", () => cg.tokenRisk(mint));
    await grab("topHolders", async () => (await cg.topHolders(mint)).holders.map((h) => ({ rank: h.rank, address: h.address, label: h.label, valueUsd: h.valueUsd, pct: h.pct })));
    await grab("exits", async () => {
      const id = await cg.coinIdForMint(mint);
      if (!id) return { listed: false };
      const t = (await cg.coinTickers(id, 2)).filter((k) => !k.stale && !k.anomaly);
      const sum = (a: typeof t) => a.reduce((s, k) => s + (k.costToMoveDownUsd ?? 0), 0);
      return { listed: true, coinId: id, cex: t.filter((k) => !k.isDex).length, dex: t.filter((k) => k.isDex).length, cexDown2pctUsd: sum(t.filter((k) => !k.isDex)), dexDown2pctUsd: sum(t.filter((k) => k.isDex)) };
    });
    row.captureCompletedAt = new Date().toISOString();
    fs.appendFileSync(file, JSON.stringify(row) + "\n");
    tokenSeen.set(mint, Date.now());
    n++;
  }
  return n;
}

async function main() {
  const rpcUrl = process.env.RPC_URL ?? "https://api.mainnet-beta.solana.com";
  const { conn, stats } = createConnection(rpcUrl);
  const cg = new CoinGecko(undefined, undefined, 30_000);
  log(`collector start pid=${process.pid} tier=${await cg.getTier()} rpc=${new URL(rpcUrl).host} cadence=${CADENCE_MIN}m`);
  const fullPanel = await loadPanel(cg);
  const runStartedAt = new Date().toISOString();
  const prov: Provenance = { ...gitInfo(), modelVersion: MODEL_VERSION, collectorRunId: `${runStartedAt.replace(/[-:.]/g, "").slice(0, 15)}Z-${randomUUID().slice(0, 8)}`, panelId: panelHash(fullPanel) };
  log(`run ${prov.collectorRunId}: solver ${prov.solverCommit}${prov.solverDirty ? " (uncommitted changes in src/)" : ""}, model ${prov.modelVersion}, panel ${prov.panelId} (${fullPanel.length} pools), schema ${SCHEMA}`);
  // CoinGecko's "meteora" dex id also covers Meteora Dynamic AMM pools; keep DLMM only (the frozen panel file is unchanged)
  const owners = await poolPrograms(conn, fullPanel.map((p) => p.address));
  const panel = fullPanel.filter((p) => owners.get(p.address) === DLMM_PROGRAM_ID);
  if (panel.length < fullPanel.length) log(`skipping ${fullPanel.length - panel.length} non-DLMM pools (owners: ${[...new Set(fullPanel.filter((p) => owners.get(p.address) !== DLMM_PROGRAM_ID).map((p) => owners.get(p.address)))].join(", ")})`);
  let stop = false;
  process.on("SIGINT", () => { stop = true; log("SIGINT: stopping after this pool"); });
  process.on("SIGTERM", () => { stop = true; });
  const cadenceMs = CADENCE_MIN * 60_000;
  let n = 0;
  while (!stop) {
    const start = Date.now();
    const cycleId = new Date(Math.floor(start / cadenceMs) * cadenceMs).toISOString();
    writeStatus({ state: "running", cycle: cycleId, cycles: n, startedAt: new Date(start).toISOString(), ...prov, runStartedAt });
    try {
      const res = await cycle(cg, conn, panel, cycleId, prov);
      n++;
      log(`cycle ${cycleId}: ok ${res.ok} failed ${res.failed} tokens refreshed ${res.tokens} in ${(res.ms / 1000).toFixed(0)}s; rpc requests ${stats.requests} retries ${stats.retries} rate-limited ${stats.rateLimited} (gPA ${stats.byMethod.getProgramAccounts?.rateLimited ?? 0}) profile ${stats.profile}; cg calls ${cg.calls}`);
      writeStatus({ state: "idle", lastCycle: cycleId, lastOk: res.ok, lastFailed: res.failed, lastMs: res.ms, cycles: n, file: res.outFile, at: new Date().toISOString(), ...prov, runStartedAt });
    } catch (e) {
      log(`cycle ${cycleId} crashed: ${(e as Error).stack?.slice(0, 400)}`);
    }
    if (ONCE) break;
    // next aligned boundary; if the cycle overran, start immediately
    const next = Math.ceil((Date.now() + 1) / cadenceMs) * cadenceMs;
    const wait = Math.max(0, next - Date.now());
    if (Date.now() - start > cadenceMs) log(`warning: cycle took longer than cadence (${((Date.now() - start) / 60000).toFixed(1)} min)`);
    await new Promise((res) => setTimeout(res, wait));
  }
  writeStatus({ state: "stopped", cycles: n, at: new Date().toISOString(), ...prov, runStartedAt });
}

main().catch((e) => { log(`fatal: ${(e as Error).stack}`); process.exit(1); });
