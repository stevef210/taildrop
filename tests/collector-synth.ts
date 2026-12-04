/**
 * Synthetic collector panel for tests of scripts/lib/collector-dataset.ts and scripts/collector-eval.ts.
 * Never real data: the evaluator's T1 path is exercised only on panels generated here.
 *
 * Each pool has a fixed exact quorum Q (1, 2, 3, 5 or ∞) at $2K and a per-cycle crash hazard that
 * falls with Q, so the generated outcomes carry a planted signal in Q. Depth curves are built so that
 * the stored Rk curve agrees with Q.
 */
const CYCLE = 30 * 60_000;

export function rng(seed: number) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

export type SynthOpts = {
  pools: number;
  hours: number;
  start?: number;
  seed?: number;
  /** [fromHour, toHour) ranges with no collection at all */
  gaps?: Array<[number, number]>;
  /** schema written on rows (default: 3 for the first half of the time range, 4 after) */
  schemaAt?: (hour: number) => number;
  /** HHI and top-1 share follow Q (default true); false leaves Q as the only feature that carries the hazard */
  concentrationTracksQ?: boolean;
};

export function synthPanel(o: SynthOpts) {
  const start = o.start ?? Date.parse("2026-12-01T00:00:00Z");
  const rnd = rng(o.seed ?? 7);
  const normal = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
  const Qs = [1, 2, 3, 5, null] as const;
  const pools = Array.from({ length: o.pools }, (_, p) => {
    const Q = Qs[p % Qs.length];
    return {
      pool: `POOL${String(p).padStart(3, "0")}`,
      token: `TOK${String(p % Math.ceil(o.pools / 2)).padStart(3, "0")}`,
      Q,
      hazard: Q === 1 ? 0.03 : Q === 2 ? 0.015 : Q === 3 ? 0.008 : 0.003,
      price: 0.5 + rnd(),
      R0usd: 30_000 * Math.exp(normal() * 0.3),
      gt: 30 + 50 * rnd(),
    };
  });
  const rows: any[] = [];
  const tokens: any[] = [];
  const nCycles = Math.floor((o.hours * 3.6e6) / CYCLE);
  const inGap = (h: number) => (o.gaps ?? []).some(([a, b]) => h >= a && h < b);
  const tokenSeen = new Map<string, number>();
  for (let c = 0; c < nCycles; c++) {
    const cycleT = start + c * CYCLE;
    const hour = (c * CYCLE) / 3.6e6;
    // the market moves whether or not we collect
    for (const p of pools) {
      p.price *= Math.exp(0.01 * normal());
      p.R0usd *= Math.exp(0.02 * normal());
      if (rnd() < p.hazard) {
        if (rnd() < 0.5) p.R0usd *= 0.3;
        else p.price *= 0.6;
      }
      p.R0usd = Math.max(p.R0usd, 5_000) * (p.R0usd < 5_000 ? 4 : 1); // replenish
    }
    if (inGap(hour)) continue;
    const schema = o.schemaAt ? o.schemaAt(hour) : hour < o.hours / 2 ? 3 : 4;
    pools.forEach((p, i) => {
      const ts = cycleT + 2_000 * (i + 1);
      const soldUsd = p.price;
      const size = 2_000 / soldUsd;
      const R0 = p.R0usd / soldUsd;
      const Rk = Array.from({ length: 11 }, (_, k) => (p.Q === null ? R0 * (1 - 0.04 * k) : k < p.Q ? Math.max(R0 * (1 - (0.8 * k) / p.Q), 1.01 * size) : 0.4 * size));
      const greedyK = Rk.map((x, k) => (p.Q !== null && k === p.Q ? Math.max(x, 1.01 * size) : x)); // greedy misses the exact quorum by one exit
      const row: any = {
        schema, cycle: new Date(cycleT).toISOString(), ts: new Date(ts).toISOString(), pool: p.pool, name: `${p.token}/SOL`, baseToken: p.token,
        cg: { reserveUsd: p.R0usd * 3, volume24hUsd: p.R0usd * (0.5 + rnd()), baseUsd: p.price, priceChange24h: 10 * normal(), buyVolume24hUsd: 1000 + 1000 * rnd(), sellVolume24hUsd: 1000 + 1000 * rnd() },
        chain: o.concentrationTracksQ === false ? { soldUsd, hhi: 2000 + 3000 * rnd(), top1: 0.2 + 0.5 * rnd() } : { soldUsd, hhi: 2000 + (p.Q ?? 8) * 100, top1: p.Q === 1 ? 0.6 : 0.3 },
        eps: [{ eps: 0.05, Rk, RkUsd: Rk.map((x) => x * soldUsd), greedyK, naiveK: greedyK, naive1: greedyK[1], naive2: greedyK[2], q: [{ usd: 2_000, Q: p.Q, margin: 0.1 }] }],
        ms: 100,
      };
      if (schema >= 4) Object.assign(row, { solverCommit: "synthetic", solverDirty: false, modelVersion: "synthetic", collectorRunId: "run-synth", panelId: "panel-synth", captureStartedAt: row.ts, captureCompletedAt: new Date(ts + 100).toISOString(), qualityFlags: [] });
      rows.push(row);
    });
    // token rows land after the pool loop, as in the collector, every 6 h per token
    const tokT = cycleT + 2_000 * (pools.length + 1);
    for (const p of pools) {
      if (tokT - (tokenSeen.get(p.token) ?? -Infinity) < 6 * 3.6e6) continue;
      tokenSeen.set(p.token, tokT);
      tokens.push({ schema: 3, kind: "token", ts: new Date(tokT).toISOString(), mint: p.token, risk: { gtScore: p.gt, holdersCount: 1000, holdersDistribution: { top_10: 40 } }, topHolders: [{ rank: 1, address: "H1", label: null, valueUsd: 10_000, pct: 5 }] });
    }
  }
  return { rows, tokens };
}
