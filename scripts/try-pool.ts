import "dotenv/config";
import { Connection } from "@solana/web3.js";
import { loadPoolSnapshot } from "../src/data/meteora.js";
import { analyzeSnapshot } from "../src/analysis.js";

const pool = process.argv[2] ?? "FJs4LN9SpSUW5gdePMbBitncsLfh7ZvE7r4XaVUQ7LXt";
const side = (process.argv[3] ?? "sellX") as "sellX" | "sellY";
const conn = new Connection(process.env.RPC_URL ?? "https://api.mainnet-beta.solana.com", "confirmed");
const t0 = Date.now();
const snap = await loadPoolSnapshot(conn, pool);
console.log("snapshot ms", Date.now() - t0, "positions", snap.positions.length, "LOs", snap.limitOrders.length, "bins", snap.bins.size, "attempts", snap.attempts, snap.slots);
const t1 = Date.now();
const a = analyzeSnapshot(snap, { side, eps: 0.05, verify: true });
console.log("analysis ms", Date.now() - t1);
const fmt = (x: number) => x.toPrecision(6);
console.log("spot", a.params.spotPrice, "fee", a.params.activeFee, "baselineDepth", fmt(a.baselineDepth));
console.log("worst", a.worstDepth.slice(0, 8).map(fmt).join(" "));
console.log("naive", a.naiveDepth.slice(0, 8).map(fmt).join(" "));
console.log("coverage", JSON.stringify(a.coverage));
console.log("scenarios", a.scenarios.map((s) => `${s.key}: n=${s.controllers} R1=${fmt(s.worstDepth[1] ?? 0)}`).join(" | "));
console.log("top", a.controllers.top.slice(0, 5).map((c) => `${c.id.slice(0, 6)} ${(c.share * 100).toFixed(1)}% ${c.kind}${c.programOwned ? " PDA" : ""}`).join(", "));
console.log("baseline checks");
for (const c of a.verification!.baseline) console.log("  ", fmt(c.amountIn), c.sdkOut === null ? "-" : fmt(c.sdkOut), c.engineOut === null ? "-" : fmt(c.engineOut), c.relError === null ? "n/a" : c.relError.toExponential(2), c.note ?? "");
for (const cf of a.verification!.counterfactual) {
  console.log("counterfactual k=", cf.k);
  for (const c of cf.checks) console.log("  ", fmt(c.amountIn), c.sdkOut === null ? "-" : fmt(c.sdkOut), c.engineOut === null ? "-" : fmt(c.engineOut), c.relError === null ? "n/a" : c.relError.toExponential(2), c.note ?? "");
}
