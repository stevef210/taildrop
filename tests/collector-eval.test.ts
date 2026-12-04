/**
 * T1 evaluator, Amendment 1 (scripts/collector-eval.ts), on SYNTHETIC panels only:
 * no future token rows, only closed candles, censored windows, purged split, missing ≠ zero,
 * missing Q ≠ ∞, and 72 h reported as not evaluable when the purge leaves too little.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  tokenAt, realizedVol, labelWindow, purgedSplit, features, candidates, labelAll, evaluate, groupByPool, t1Report, design, MODELS, MAX_GAP_MS,
} from "../scripts/collector-eval.js";
import { loadCollectorRows, loadTokenRows, isOkRow, availAt, type CollectorRow, type TokenRow } from "../scripts/lib/collector-dataset.js";
import { synthPanel } from "./collector-synth.js";

const H = 3.6e6, M = 60_000;
const T0 = Date.parse("2026-12-01T12:00:00Z");
/** a token row whose requests finished at `done` (default: instantly); legacy = no completion time recorded */
const tok = (t: number, gt: number, done: number | "legacy" = t): TokenRow => ({ schema: 4, ts: new Date(t).toISOString(), mint: "T", t, risk: { gtScore: gt }, ...(done === "legacy" ? {} : { captureCompletedAt: new Date(done).toISOString() }) });

function row(t: number, o: { R0usd?: number | null; price?: number | null; Q?: number | null; soldUsd?: number | null; gt?: boolean } = {}): CollectorRow {
  const R0usd = o.R0usd === undefined ? 10_000 : o.R0usd, price = o.price === undefined ? 1 : o.price;
  return {
    schema: 3, cycle: new Date(Math.floor(t / (30 * M)) * 30 * M).toISOString(), ts: new Date(t).toISOString(), t, cycleT: Math.floor(t / (30 * M)) * 30 * M, pool: "P", baseToken: "T",
    cg: { baseUsd: price, volume24hUsd: 1000, reserveUsd: 30_000, priceChange24h: 1, buyVolume24hUsd: 10, sellVolume24hUsd: 10 },
    chain: { soldUsd: o.soldUsd === undefined ? 1 : o.soldUsd, hhi: 2500, top1: 0.4 },
    eps: [{ eps: 0.05, Rk: [R0usd ?? 1, 5000], RkUsd: R0usd === null ? null : [R0usd, 5000], greedyK: [R0usd ?? 1, 5000], q: o.Q === undefined ? [{ usd: 2000, Q: 2 }] : [{ usd: 2000, Q: o.Q }] }],
    ms: 500, // legacy row: available at ts + 0.5 s + 60 s
  };
}
/** a schema-4 row stamped at t whose capture finished at `done` */
const recorded = (t: number, done: number, o: Parameters<typeof row>[1] = {}): CollectorRow => {
  const r = row(t, o);
  Object.assign(r, { schema: 4, captureStartedAt: r.ts, captureCompletedAt: new Date(done).toISOString(), ms: done - t });
  return r;
};
const series = (times: number[], at: (t: number) => Parameters<typeof row>[1] = () => ({})) => times.map((t) => row(t, at(t)));
const every30 = (fromH: number, toH: number) => Array.from({ length: Math.round((toH - fromH) * 2) + 1 }, (_, i) => T0 + fromH * H + i * 30 * M);

describe("T1 amendment: no future information at prediction time t", () => {
  it("joins a token row only at or before t (the old rule accepted one up to 1 h after)", () => {
    expect(tokenAt([tok(T0 + 30 * M, 90)], T0)).toBeNull();
    expect(tokenAt([tok(T0 - 5 * M, 40), tok(T0 + 1 * M, 90)], T0)!.risk.gtScore).toBe(40);
    expect(tokenAt([tok(T0, 40)], T0)!.risk.gtScore).toBe(40);
    expect(tokenAt([tok(T0 - 13 * H, 40)], T0)).toBeNull(); // stale beyond 12 h
  });

  it("uses only hourly candles that closed by t (timestamps are interval starts)", () => {
    const sec = (t: number) => t / 1000;
    const closed = Array.from({ length: 24 }, (_, i) => [sec(T0 - (24 - i) * H), 1, 1, 1, 1 + 0.01 * (i % 2), 0]); // last one starts at T0 − 1 h, closes at T0
    const open = [sec(T0 - 30 * M), 1, 1, 1, 50, 0]; // still open at t: its close is the future
    const base = realizedVol(closed, T0)!;
    expect(base).toBeGreaterThan(0);
    expect(realizedVol([...closed, open], T0)).toBe(base);
    expect(realizedVol([...closed, [sec(T0), 1, 1, 1, 50, 0]], T0)).toBe(base); // candle starting at t
    expect(realizedVol(closed.slice(0, 5), T0)).toBeNull(); // too few closes → missing, not 0
  });

  it("features at t do not change when rows after t change", () => {
    const tokens = new Map([["T", [tok(T0 - H, 40), tok(T0 + 10 * M, 99)]]]);
    const f = features(row(T0), { tokens, ohlcv: new Map() })!;
    expect(f.gt).toEqual([0.4]);
  });

  it("keeps missing features apart from zeros, and missing Q apart from Q = ∞", () => {
    const ctx = { tokens: new Map<string, TokenRow[]>(), ohlcv: new Map<string, number[][]>() };
    const f = features(row(T0), ctx)!;
    expect(f.gt).toEqual([null]);
    expect(design(f.gt)).toEqual([0, 1]);
    expect(design([0])).toEqual([0, 0]);
    expect(features(row(T0, { Q: null }), ctx)!.qKind).toBe("infinite");
    expect(features(row(T0, { Q: null }), ctx)!.quorum[0]).toBeCloseTo(Math.log(51));
    expect(features(row(T0, { Q: 3 }), ctx)!.qKind).toBe("finite");
    const missing = row(T0); missing.eps![0].q = [];
    expect(features(missing, ctx)!.qKind).toBe("missing");
    expect(features(missing, ctx)!.quorum[0]).toBeNull();
    expect(features(row(T0, { soldUsd: null, Q: null }), ctx)!.qKind).toBe("missing");
  });
});

describe("research gates G-T: the prediction origin is the availability time", () => {
  it("joins token rows by availability, not by stamp, at the capture completion of the pool row", () => {
    const r = recorded(T0, T0 + 20 * M);
    expect(availAt(r)).toBe(T0 + 20 * M);
    const tokens = new Map([["T", [
      tok(T0 - 2 * H, 40, T0 - 2 * H + M),
      tok(T0 + 5 * M, 70, T0 + 10 * M), // observed after the stamp but known before the origin: usable
      tok(T0 - 1 * M, 99, T0 + 25 * M), // stamped before t, but its requests finished after the origin: not usable
    ]]]);
    expect(features(r, { tokens, ohlcv: new Map() })!.gt).toEqual([0.7]);
    // the old rule (stamp ≤ ts) would have joined the row stamped T0 − 1 min
    expect(tokenAt(tokens.get("T"), T0)!.risk.gtScore).toBe(40);
    const c = candidates(new Map([["P", [r]]]), { tokens, ohlcv: new Map() });
    expect(c[0].t).toBe(T0 + 20 * M);
  });

  it("gives legacy token rows (no completion time) a conservative availability of ts + 30 min", () => {
    expect(tokenAt([tok(T0 - 10 * M, 40, "legacy")], T0)).toBeNull();
    expect(tokenAt([tok(T0 - 31 * M, 40, "legacy")], T0)!.risk.gtScore).toBe(40);
    expect(tokenAt([tok(T0 - 31 * M, 40, "legacy"), tok(T0 - 10 * M, 90, "legacy")], T0)!.risk.gtScore).toBe(40);
  });

  it("uses only candles closed by the origin", () => {
    const sec = (t: number) => t / 1000;
    const r = recorded(T0 - 50 * M, T0); // origin T0
    const closed = Array.from({ length: 24 }, (_, i) => [sec(T0 - (24 - i) * H), 1, 1, 1, 1 + 0.01 * (i % 2), 0]);
    const a = features(r, { tokens: new Map(), ohlcv: new Map([["P", closed]]) })!.base[10];
    const b = features(r, { tokens: new Map(), ohlcv: new Map([["P", [...closed, [sec(T0 - 30 * M), 1, 1, 1, 50, 0]]]]) })!.base[10];
    expect(a).not.toBeNull();
    expect(b).toBe(a);
  });

  it("does not count an observation made before the origin as an outcome", () => {
    const end = T0 + 100 * H;
    const v = series(every30(0, 24), (t) => ({ price: t === T0 + 30 * M ? 0.5 : 1 }));
    expect(labelWindow(v, 0, 24, "composite", end)).toEqual({ kind: "label", y: 1 }); // quick capture: the drop is after the origin
    const slow = [recorded(T0, T0 + 40 * M), ...v.slice(1)];
    expect(labelWindow(slow, 0, 24, "composite", end)).toEqual({ kind: "label", y: 0 }); // drop at T0 + 30 min, forecast possible only at T0 + 40 min
  });

  it("no feature of any candidate on a synthetic panel was available after its origin", () => {
    const { rows, tokens } = synthPanel({ pools: 12, hours: 30, seed: 3 });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tdeval-"));
    fs.writeFileSync(path.join(dir, "2026-12-01.jsonl"), rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
    fs.writeFileSync(path.join(dir, "tokens-2026-12-01.jsonl"), tokens.map((r) => JSON.stringify(r)).join("\n") + "\n");
    const byPool = groupByPool(loadCollectorRows(dir, { keep: isOkRow }).rows);
    const ctx = { tokens: loadTokenRows(dir).byMint, ohlcv: new Map<string, number[][]>() };
    fs.rmSync(dir, { recursive: true, force: true });
    const cands = candidates(byPool, ctx);
    expect(cands.length).toBeGreaterThan(100);
    for (const c of cands) {
      const r = byPool.get(c.pool)![c.i];
      expect(c.t).toBe(r.tAvail);
      expect(c.t).toBeGreaterThan(r.tObs!);
      const tr = tokenAt(ctx.tokens.get(c.token), c.t);
      if (tr) expect(tr.tAvail!).toBeLessThanOrEqual(c.t);
      expect(c.f.gt[0] === null).toBe(tr === null);
    }
  });
});

describe("T1 amendment: labels are positive, negative or censored", () => {
  const end = T0 + 100 * H;
  it("a fully observed window without an event is 0, with an event 1", () => {
    expect(labelWindow(series(every30(0, 24)), 0, 24, "composite", end)).toEqual({ kind: "label", y: 0 });
    const v = series(every30(0, 24), (t) => ({ R0usd: t > T0 + 10 * H ? 4000 : 10_000 }));
    expect(labelWindow(v, 0, 24, "composite", end)).toEqual({ kind: "label", y: 1 });
    expect(labelWindow(v, 0, 24, "price", end)).toEqual({ kind: "label", y: 0 });
  });

  it("censors a window with a collection gap over 90 min, event or not", () => {
    const times = every30(0, 24).filter((t) => t < T0 + 5 * H || t > T0 + 5 * H + MAX_GAP_MS + 30 * M);
    expect(labelWindow(series(times), 0, 24, "composite", end)).toEqual({ kind: "censored", why: "gap" });
    const withEvent = series(times, (t) => ({ price: t > T0 + 2 * H ? 0.5 : 1 }));
    expect(labelWindow(withEvent, 0, 24, "composite", end)).toEqual({ kind: "censored", why: "gap" });
    // exactly 90 min is still observed
    const ok = every30(0, 24).filter((t) => !(t > T0 + 5 * H && t < T0 + 5 * H + MAX_GAP_MS));
    expect(labelWindow(series(ok), 0, 24, "composite", end)).toEqual({ kind: "label", y: 0 });
  });

  it("censors a window with no observation near its end, and leaves unfinished windows pending", () => {
    expect(labelWindow(series(every30(0, 23)), 0, 24, "composite", end)).toEqual({ kind: "censored", why: "end" });
    expect(labelWindow(series(every30(0, 10)), 0, 24, "composite", T0 + 10 * H)).toEqual({ kind: "pending" });
  });

  it("does not count rows without the outcome's measurements as observations", () => {
    const v = series(every30(0, 24), (t) => (t > T0 + 3 * H && t < T0 + 6 * H ? { price: null } : {}));
    expect(labelWindow(v, 0, 24, "composite", end)).toEqual({ kind: "censored", why: "gap" });
    expect(labelWindow(v, 0, 24, "depthUsd", end)).toEqual({ kind: "label", y: 0 });
  });
});

describe("T1 amendment: purged chronological split", () => {
  it("keeps only training samples whose window ends before the test cut", () => {
    const s = Array.from({ length: 200 }, (_, i) => ({ t: T0 + i * H }));
    const { cut, train, test, purged } = purgedSplit(s, 24);
    expect(cut).toBe(T0 + 120 * H);
    expect(test).toHaveLength(80);
    expect(train.every((x) => x.t + 24 * H < cut)).toBe(true);
    expect(train).toHaveLength(96);
    expect(purged).toBe(24);
  });
});

describe("T1 amendment on a synthetic panel", () => {
  const { rows, tokens } = synthPanel({ pools: 30, hours: 96, seed: 11, gaps: [[2, 5]] });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tdeval-"));
  fs.writeFileSync(path.join(dir, "2026-12-01.jsonl"), rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
  fs.writeFileSync(path.join(dir, "tokens-2026-12-01.jsonl"), tokens.map((r) => JSON.stringify(r)).join("\n") + "\n");
  const byPool = groupByPool(loadCollectorRows(dir, { keep: isOkRow }).rows);
  const ctx = { tokens: loadTokenRows(dir).byMint, ohlcv: new Map<string, number[][]>() };
  fs.rmSync(dir, { recursive: true, force: true });
  const dataEnd = Math.max(...[...byPool.values()].map((v) => v[v.length - 1].t));
  const cands = candidates(byPool, ctx);

  it("censors windows across the gap and evaluates the 24 h test", () => {
    const l = labelAll(cands, byPool, 24, "composite", dataEnd);
    expect(l.censoredGap).toBeGreaterThan(0);
    expect(l.pending).toBeGreaterThan(0);
    // the first candidates have no token row yet (it lands after the first cycle): missing, not zero
    expect(cands.filter((c) => c.f.gt[0] === null).length).toBeGreaterThan(0);
    const r = evaluate(l.samples, 24, [MODELS.gt, MODELS.base, MODELS.full]);
    expect(r.status).toBe("ok");
    if (r.status === "ok") {
      expect(r.purged).toBeGreaterThan(0);
      expect(Number.isFinite(r.delta)).toBe(true);
      expect(r.ciPool[0]).toBeLessThanOrEqual(r.ciPool[1]);
    }
  });

  it("reports 72 h as not evaluable when the purge leaves no training sample", () => {
    const l = labelAll(cands, byPool, 72, "composite", dataEnd);
    const r = evaluate(l.samples, 72, [MODELS.gt, MODELS.base, MODELS.full]);
    expect(r.status).toBe("not-evaluable");
    const report = t1Report(byPool, ctx).join("\n");
    expect(report).toMatch(/horizon 24 h \(PRIMARY\)/);
    expect(report).toMatch(/horizon 72 h[^\n]*\n[\s\S]*\*\*Not evaluable yet\*\*: the purge/);
    expect(report).toMatch(/price-only/);
    expect(report).toMatch(/depth in sold-token units/);
    expect(report).toMatch(/Exact vs greedy quorum/);
    expect(report).toMatch(/tokens; events \d+/);
  });
});

describe("T1 amendment keeps a real signal", () => {
  it("finds a planted Q effect when Q is the only feature that carries the hazard", () => {
    const { rows, tokens } = synthPanel({ pools: 40, hours: 120, seed: 5, concentrationTracksQ: false });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tdeval-"));
    fs.writeFileSync(path.join(dir, "2026-12-01.jsonl"), rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
    fs.writeFileSync(path.join(dir, "tokens-2026-12-01.jsonl"), tokens.map((r) => JSON.stringify(r)).join("\n") + "\n");
    const byPool = groupByPool(loadCollectorRows(dir, { keep: isOkRow }).rows);
    const ctx = { tokens: loadTokenRows(dir).byMint, ohlcv: new Map<string, number[][]>() };
    fs.rmSync(dir, { recursive: true, force: true });
    const dataEnd = Math.max(...[...byPool.values()].map((v) => v[v.length - 1].t));
    const l = labelAll(candidates(byPool, ctx), byPool, 24, "composite", dataEnd);
    const r = evaluate(l.samples, 24, [MODELS.base, MODELS.full]);
    expect(r.status).toBe("ok");
    if (r.status === "ok") {
      expect(r.delta).toBeGreaterThan(0.02);
      expect(r.ciPool[0]).toBeGreaterThan(0);
    }
  });
});
