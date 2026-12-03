/**
 * Real-world feasibility gate (research bundle §18).
 *
 * For each pool: read complete state, reconcile shares, attribute liquidity,
 * then compare engine quotes with the official Meteora SDK on live state and
 * on counterfactual states with the worst k = 1..3 coalitions removed — both
 * sale directions. Writes reports/gate-<timestamp>.{json,md}.
 *
 *   npx tsx scripts/gate.ts [pool ...]
 */
import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { createConnection } from "../src/data/rpc.js";
import { loadPoolSnapshot } from "../src/data/meteora.js";
import { analyzeSnapshot } from "../src/analysis.js";
import { CoinGecko } from "../src/data/coingecko.js";
import { quotePasses } from "../src/validate/sdk.js";

const TOLERANCE = 1e-4; // 1 bp relative quote error

async function main() {
  const { conn, stats } = createConnection(process.env.RPC_URL ?? "https://api.mainnet-beta.solana.com");
  const cg = new CoinGecko();
  let pools = process.argv.slice(2);
  let names: Record<string, string> = {};
  if (!pools.length) {
    const cohort = await cg.discoverCohort({ minReserve: 20_000, maxReserve: 1_000_000, limit: 6 });
    pools = cohort.map((p) => p.address);
    names = Object.fromEntries(cohort.map((p) => [p.address, `${p.name} (CoinGecko reserve $${Math.round(p.reserveUsd ?? 0).toLocaleString()})`]));
  }
  const results: any[] = [];
  for (const pool of pools) {
    const t0 = Date.now();
    try {
      const snap = await loadPoolSnapshot(conn, pool);
      const loadMs = Date.now() - t0;
      for (const side of ["sellX", "sellY"] as const) {
        const t1 = Date.now();
        const a = analyzeSnapshot(snap, { side, eps: 0.05, verify: true });
        const checks = [...a.verification!.baseline.map((c) => ({ state: "live", ...c })), ...a.verification!.counterfactual.flatMap((cf) => cf.checks.map((c) => ({ state: `worst-k${cf.k}`, ...c })))];
        const errs = checks.map((c) => c.relError).filter((x): x is number => x !== null);
        // a dust-sized quote passes within its integer-rounding allowance (src/validate/sdk.ts)
        // every quote is judged by its verdict: fill/no-fill mismatches and SDK errors are failures (TD-02)
        const unexplained = checks.filter((c) => !quotePasses(c) || (c.relError !== null && c.relError > TOLERANCE && c.withinTolerance !== true));
        results.push({
          pool, name: names[pool] ?? "", side, loadMs, analyzeMs: Date.now() - t1,
          positions: snap.positions.length, limitOrders: snap.limitOrders.length, bins: a.binCount, controllers: a.controllers.count,
          lockedPositions: a.coverage.lockedPositions,
          reconciliation: a.coverage.shareReconciliation, attributedFraction: a.coverage.attributedFraction, slotSpread: a.coverage.slotSpread,
          token2022: a.coverage.token2022, transferFee: a.coverage.transferFee,
          baselineDepth: a.baselineDepth, worst1: a.worstDepth[1], worst2: a.worstDepth[2], naive1: a.naiveDepth[1],
          quotes: checks.length, maxRelError: errs.length ? Math.max(...errs) : null, unexplained: unexplained.map((c) => ({ state: c.state, amountIn: c.amountIn, sdkOut: c.sdkOut, engineOut: c.engineOut, relError: c.relError, note: c.note })),
          pass: a.coverage.shareReconciliation.mismatchedBins === 0 && unexplained.length === 0,
        });
        console.log(`${pool} ${side}: quotes=${checks.length} maxErr=${errs.length ? Math.max(...errs).toExponential(2) : "-"} unexplained=${unexplained.length} recon=${a.coverage.shareReconciliation.mismatchedBins} attributed=${(a.coverage.attributedFraction * 100).toFixed(3)}%`);
      }
    } catch (e) {
      results.push({ pool, name: names[pool] ?? "", error: (e as Error).message, pass: false });
      console.log(`${pool}: ERROR ${(e as Error).message}`);
    }
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  fs.mkdirSync("reports", { recursive: true });
  fs.writeFileSync(path.join("reports", `gate-${stamp}.json`), JSON.stringify({ at: new Date().toISOString(), tolerance: TOLERANCE, rpc: stats, results }, null, 2));
  const md = [
    `# Exit Quorum — feasibility gate`,
    ``,
    `Run ${new Date().toISOString()} · tolerance ${TOLERANCE} relative quote error · RPC requests ${stats.requests} (retries ${stats.retries}).`,
    ``,
    `| Pool | Side | Positions | LOs | Bins | Share recon. | Attributed | Quotes | Max rel. error | Unexplained | Gate |`,
    `|---|---|---|---|---|---|---|---|---|---|---|`,
    ...results.map((r) => r.error
      ? `| \`${r.pool}\` ${r.name} | — | — | — | — | — | — | — | — | ${r.error} | FAIL |`
      : `| \`${r.pool.slice(0, 8)}…\` ${r.name} | ${r.side} | ${r.positions} | ${r.limitOrders} | ${r.bins} | ${r.reconciliation.mismatchedBins === 0 ? "exact" : `${r.reconciliation.mismatchedBins} bins off`} | ${(r.attributedFraction * 100).toFixed(4)}% | ${r.quotes} | ${r.maxRelError === null ? "—" : r.maxRelError.toExponential(2)} | ${r.unexplained.length} | ${r.pass ? "PASS" : "FAIL"} |`),
    ``,
    `Live = engine vs SDK \`swapQuote\` on the snapshot. worst-kN = both engine and SDK state with the exact worst N-controller coalition's unlocked liquidity removed (protocol pro-rata rounding).`,
  ].join("\n");
  fs.writeFileSync(path.join("reports", `gate-${stamp}.md`), md);
  fs.writeFileSync(path.join("reports", `GATE_LATEST.md`), md);
  console.log(`\nwrote reports/gate-${stamp}.md — ${results.filter((r) => r.pass).length}/${results.length} passed`);
}

main();
