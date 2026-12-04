/**
 * Adds the Strengthen tab's resilience cost curve (`curve`, A(k) for k = Q − 1…n) and the +5% capacity
 * buffer (`buffered`: the target budgets re-optimised for a sale 5% larger) to the committed recorded
 * examples' architect.json, computed from each certificate's own snapshot with the recorded sale,
 * tolerance and reference: the same chain read, no RPC or CoinGecko call. The recordings were made
 * before scripts/record-example.ts asked for either.
 *
 * Responses recorded before the Architect returned `targets` (examples/btc-sol) get the whole current
 * design (quorum, targets, curve, scope) in place of the old one, plus `fetchedAt` / `snapshot` from
 * pool.json, so the tab reads them like the others.
 *
 * It refuses to write unless the recomputed threshold and every recorded frontier and target quote
 * match the recorded ones (same read, same model).
 *
 *   npx tsx scripts/recorded-add-curve.ts [dir …]   (default: every examples/<dir>/ with an architect.json)
 */
import fs from "node:fs";
import path from "node:path";
import { decodeSnapshot } from "../src/fixture.js";
import { architectFor } from "../src/offthread.js";

const root = path.resolve("examples");
const dirs = process.argv.slice(2).length ? process.argv.slice(2) : fs.readdirSync(root).filter((d) => fs.existsSync(path.join(root, d, "architect.json")));
const rel = (x: number | null, y: number | null) => (x === null || y === null ? (x === y ? 0 : Infinity) : Math.abs(x - y) / Math.max(Math.abs(y), 1e-300));
const TOL = 1e-9;

let failed = false;
for (const dir of dirs) {
  const file = (n: string) => path.join(root, dir, `${n}.json`);
  const arch = JSON.parse(fs.readFileSync(file("architect"), "utf8"));
  const pool = JSON.parse(fs.readFileSync(file("pool"), "utf8"));
  const cert = JSON.parse(fs.readFileSync(file("certificate"), "utf8"));
  const snap = decodeSnapshot(cert.snapshot);
  const nowSec = arch.snapshot?.evaluatedAtSec ?? pool.params.nowSec;
  const { tau, res } = architectFor(snap, {
    side: arch.side, nowSec, eps: arch.eps, refPrice: arch.refPrice, epsBasis: pool.params.epsBasis, size: arch.size,
    kMax: arch.frontier.length || 5, opts: { ks: [], curve: true, buffer: 0.05 },
  });
  const problems: string[] = [];
  if (rel(tau, arch.tau) > TOL) problems.push(`tau ${tau} vs ${arch.tau}`);
  const cmp = (label: string, rec: Array<{ k: number; quote: number | null; status: string }>, now: Array<{ k: number; quote: number | null; status: string }>) => {
    for (const r of rec) {
      const s = now.find((x) => x.k === r.k);
      if (!s) problems.push(`${label} k=${r.k} missing`);
      else if (s.status !== r.status || rel(s.quote, r.quote) > TOL) problems.push(`${label} k=${r.k}: ${s.status} ${s.quote} vs ${r.status} ${r.quote}`);
    }
  };
  cmp("frontier", arch.frontier, res.frontier);
  if (arch.targets) cmp("target", arch.targets, res.targets);
  if (arch.quorum !== undefined && arch.quorum !== res.quorum) problems.push(`quorum ${res.quorum} vs ${arch.quorum}`);
  if (res.quorum !== pool.quorum) problems.push(`architect quorum ${res.quorum} vs pool ${pool.quorum}`);
  if (!res.curve) problems.push("no curve (Q is ∞ on this model)");
  if (problems.length) {
    console.error(`${dir}: not written, the recomputed design differs:\n  ${problems.join("\n  ")}`);
    failed = true;
    continue;
  }
  const out = arch.targets
    // a curve already recorded is kept (re-solving changes only its timings)
    ? { ...arch, curve: arch.curve ?? res.curve, buffered: res.buffered }
    : { ...arch, fetchedAt: pool.fetchedAt, ...(pool.snapshot ? { snapshot: pool.snapshot } : {}), ...res };
  fs.writeFileSync(file("architect"), JSON.stringify(out));
  console.log(`${dir}: curve added, k = ${res.curve![0].k}…${res.curve![res.curve!.length - 1].k}; +5% buffer: Q ${res.buffered?.quorum ?? "∞"}${arch.targets ? "" : " (targets, scope and quorum added too)"}`);
}
process.exit(failed ? 1 : 0);
