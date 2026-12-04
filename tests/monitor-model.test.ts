/**
 * Exit Monitor (web/src/monitor-model.ts): the requirement's verdict, staleness, every alert rule,
 * their dedupe, reading a recorded analysis, and what localStorage is trusted with.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import {
  DEFAULT_SETTINGS, emptyAlertState, evaluateAlerts, makeWatch, normaliseSpec, parseStore, readFromAnalysis, requirementMet,
  staleAfterFor, statusOf, watchHref, type AlertState, type Watch, type WatchRead,
} from "../web/src/monitor-model.js";
import type { Analysis } from "../web/src/api.js";

const POOL = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
const T0 = new Date("2026-12-04T12:00:00Z");
const at = (min: number) => new Date(T0.getTime() + min * 60_000);
const watch = (k = 1): Watch => makeWatch({ pool: POOL, name: "BMT / USDC", sizeUsd: 2000, eps: 0.05, k, ref: "pool", basis: "all-in" }, T0);
const read = (min: number, o: Partial<WatchRead> = {}): WatchRead => ({
  fetchedAt: at(min).toISOString(), checkedAt: at(min).toISOString(), slot: 1000 + min, name: "BMT / USDC", soldSymbol: "BMT", quoteSymbol: "USDC",
  quorum: 8, controllers: 12, stressedDepthUsd: 10_000, baselineDepthUsd: 20_000, margin: 4, criticalWallet: "WALLETaaaa1111",
  locks: [], discountNow: 0.01, discountK: 0.02, fillsK: true, activeFee: 0.002, basis: "all-in", ...o,
});
/** run a sequence of reads through the rules; returns the alerts of each step */
function run(w: Watch, reads: Array<[number, WatchRead]>, s = DEFAULT_SETTINGS) {
  let st: AlertState = emptyAlertState();
  const out: string[][] = [];
  for (const [nowMin, r] of reads) {
    const res = evaluateAlerts(w, st, r, s, at(nowMin));
    st = res.state;
    out.push(res.alerts.map((a) => a.kind));
  }
  return { out, st };
}

describe("requirement and status", () => {
  it("is met exactly when Q > k, with Q = ∞ always met", () => {
    expect(requirementMet(2, 1)).toBe(true);
    expect(requirementMet(1, 1)).toBe(false);
    expect(requirementMet(0, 0)).toBe(false);
    expect(requirementMet(null, 25)).toBe(true);
  });
  it("is unknown with no read, and unknown (keeping the last verdict) when the read is stale", () => {
    const w = watch(1);
    expect(statusOf(w, null, T0, DEFAULT_SETTINGS).verdict).toBe("unknown");
    const r = read(0, { quorum: 1 });
    expect(statusOf(w, r, at(5), DEFAULT_SETTINGS)).toMatchObject({ verdict: "breached", stale: false });
    const old = statusOf(w, r, at(21), DEFAULT_SETTINGS, "HTTP 429");
    expect(old).toMatchObject({ verdict: "unknown", lastKnown: "breached", stale: true });
    expect(old.reason).toMatch(/stale after 15 min/);
    expect(old.reason).toMatch(/HTTP 429/);
  });
  it("treats an unparseable read time as stale", () => {
    expect(statusOf(watch(), read(0, { fetchedAt: "not a time" }), T0, DEFAULT_SETTINGS).verdict).toBe("unknown");
  });
  it("derives the stale threshold from the check interval", () => {
    expect(staleAfterFor(5)).toBe(15 * 60_000);
    expect(staleAfterFor(15)).toBe(32 * 60_000);
  });
});

describe("alert rules", () => {
  it("sets references silently on the first read, even when already breached", () => {
    const { out, st } = run(watch(1), [[0, read(0, { quorum: 1 })]]);
    expect(out).toEqual([[]]);
    expect(st.lastVerdict).toBe("breached");
    expect(st.qRef).toBe(1);
  });
  it("alerts on a breach, on Q falling, and on recovery", () => {
    const { out } = run(watch(1), [
      [0, read(0, { quorum: 8 })],
      [5, read(5, { quorum: 2 })],
      [10, read(10, { quorum: 1 })],
      [15, read(15, { quorum: 3 })],
    ]);
    expect(out).toEqual([[], ["q-fall"], ["breach", "q-fall"], ["recovered"]]);
  });
  it("names the fall in the alert (8 → 2)", () => {
    const w = watch(1);
    const s1 = evaluateAlerts(w, emptyAlertState(), read(0, { quorum: 8 }), DEFAULT_SETTINGS, at(0)).state;
    const { alerts } = evaluateAlerts(w, s1, read(5, { quorum: 2 }), DEFAULT_SETTINGS, at(5));
    expect(alerts[0].title).toMatch(/fell from 8 to 2/);
    expect(alerts[0].severity).toBe("warning");
  });
  it("tracks Q's high-water mark, and treats ∞ as above every number", () => {
    const { out } = run(watch(1), [
      [0, read(0, { quorum: 4 })],
      [5, read(5, { quorum: null })],
      [10, read(10, { quorum: 6 })],
    ]);
    expect(out).toEqual([[], [], ["q-fall"]]);
  });
  it("alerts when stressed depth falls by the threshold, measured from the highest value since the last alert", () => {
    const { out } = run(watch(1), [
      [0, read(0, { stressedDepthUsd: 10_000 })],
      [5, read(5, { stressedDepthUsd: 12_000 })],
      [10, read(10, { stressedDepthUsd: 9_500 })], // −21 % from 12,000: under 25 %
      [15, read(15, { stressedDepthUsd: 8_900 })], // −26 %
      [20, read(20, { stressedDepthUsd: 8_000 })], // −10 % from the new reference
    ]);
    expect(out).toEqual([[], [], [], ["depth-fall"], []]);
  });
  it("alerts when the critical wallet changes", () => {
    const { out } = run(watch(1), [
      [0, read(0, { criticalWallet: "AAAA" })],
      [5, read(5, { criticalWallet: "AAAA" })],
      [10, read(10, { criticalWallet: "BBBB" })],
    ]);
    expect(out).toEqual([[], [], ["critical-change"]]);
  });
  it("alerts once on a lock that releases within the horizon and lowers Q", () => {
    const sec = (min: number) => at(min).getTime() / 1000;
    const lock = { atSec: sec(60 * 30), approximate: false, positionsReleased: 2, quorum: 1 }; // 30 h out
    const harmless = { atSec: sec(60 * 2), approximate: false, positionsReleased: 1, quorum: 9 };
    const { out } = run(watch(1), [
      [0, read(0, { locks: [lock, harmless] })],
      [60 * 7, read(60 * 7, { locks: [lock, harmless] })], // 23 h before the release: inside the 24 h horizon
      [60 * 8, read(60 * 8, { locks: [lock] })],
    ]);
    expect(out).toEqual([[], ["lock-release"], []]);
  });
  it("does not alert on a lock already visible at the first read", () => {
    const lock = { atSec: at(60).getTime() / 1000, approximate: true, positionsReleased: 1, quorum: 0 };
    const { out } = run(watch(1), [[0, read(0, { locks: [lock] })], [5, read(5, { locks: [lock] })]]);
    expect(out).toEqual([[], []]);
  });
});

describe("dedupe and staleness", () => {
  it("never evaluates the same read twice", () => {
    const w = watch(1);
    const s1 = evaluateAlerts(w, emptyAlertState(), read(0), DEFAULT_SETTINGS, at(0)).state;
    const r = read(5, { quorum: 1 });
    const first = evaluateAlerts(w, s1, r, DEFAULT_SETTINGS, at(5));
    expect(first.alerts.map((a) => a.kind)).toEqual(["breach", "q-fall"]);
    const again = evaluateAlerts(w, first.state, r, DEFAULT_SETTINGS, at(6));
    expect(again.alerts).toEqual([]);
    expect(again.state).toBe(first.state);
  });
  it("ignores a read older than one already evaluated (another tab, a cache)", () => {
    const w = watch(1);
    const s1 = evaluateAlerts(w, emptyAlertState(), read(10), DEFAULT_SETTINGS, at(10)).state;
    const res = evaluateAlerts(w, s1, read(5, { quorum: 0 }), DEFAULT_SETTINGS, at(11));
    expect(res.alerts).toEqual([]);
    expect(res.state).toBe(s1);
  });
  it("raises nothing on a stale read and keeps its state for the next fresh one", () => {
    const w = watch(1);
    const s1 = evaluateAlerts(w, emptyAlertState(), read(0), DEFAULT_SETTINGS, at(0)).state;
    const stale = evaluateAlerts(w, s1, read(5, { quorum: 0 }), DEFAULT_SETTINGS, at(40));
    expect(stale.alerts).toEqual([]);
    expect(stale.state).toBe(s1);
    const fresh = evaluateAlerts(w, s1, read(45, { quorum: 0 }), DEFAULT_SETTINGS, at(46));
    expect(fresh.alerts.map((a) => a.kind)).toEqual(["breach", "q-fall"]);
  });
  it("does not repeat a flapping alert within the cooldown, and does after it", () => {
    const { out } = run(watch(1), [
      [0, read(0, { quorum: 3 })],
      [5, read(5, { quorum: 2 })], // q 3 → 2
      [10, read(10, { quorum: 3 })],
      [15, read(15, { quorum: 2 })], // q 3 → 2 again: same key, inside 6 h
      [60 * 7, read(60 * 7, { quorum: 3 })],
      [60 * 7 + 5, read(60 * 7 + 5, { quorum: 2 })], // after the cooldown
    ]);
    expect(out).toEqual([[], ["q-fall"], [], [], [], ["q-fall"]]);
  });
  it("shares dedupe keys across tabs through the stored state", () => {
    const w = watch(1);
    const s1 = evaluateAlerts(w, emptyAlertState(), read(0), DEFAULT_SETTINGS, at(0)).state;
    const tabA = evaluateAlerts(w, s1, read(5, { quorum: 1 }), DEFAULT_SETTINGS, at(5));
    // tab B got its own read a minute later but starts from the state tab A stored
    const tabB = evaluateAlerts(w, JSON.parse(JSON.stringify(tabA.state)), read(6, { quorum: 1 }), DEFAULT_SETTINGS, at(6));
    expect(tabA.alerts.length).toBe(2);
    expect(tabB.alerts).toEqual([]);
  });
});

describe("watches and storage", () => {
  it("validates a watch request", () => {
    expect(normaliseSpec({ pool: "nope", sizeUsd: 1, eps: 0.05, k: 1 })).toMatch(/Solana address/);
    expect(normaliseSpec({ pool: POOL, sizeUsd: 0, eps: 0.05, k: 1 })).toMatch(/sale size/);
    expect(normaliseSpec({ pool: POOL, sizeUsd: 10, eps: 1.5, k: 1 })).toMatch(/discount/);
    expect(normaliseSpec({ pool: POOL, sizeUsd: 10, eps: 0.05, k: 1.5 })).toMatch(/whole number/);
    expect(normaliseSpec({ pool: POOL, sizeUsd: 10, eps: 0.05, k: 2, ref: "market" })).toMatchObject({ ref: "market", basis: "all-in", k: 2 });
  });
  it("links a watch to its pool page scenario", () => {
    expect(watchHref({ ...watch(2), basis: "impact" })).toBe(`#/pool/${POOL}?sizeUsd=2000&eps=0.05&basis=impact`);
  });
  it("drops what it cannot trust from localStorage", () => {
    expect(parseStore(null).watches).toEqual([]);
    expect(parseStore("{not json").watches).toEqual([]);
    expect(parseStore(JSON.stringify({ v: 2, watches: [watch()] })).watches).toEqual([]);
    const w = watch();
    const s = parseStore(JSON.stringify({
      v: 1, watches: [w, w, { pool: "bad" }], reads: { [w.id]: read(0), other: read(0) }, alertState: { [w.id]: { nope: 1 } },
      settings: { intervalMin: 999, depthDropPct: 0.3 }, log: [{ key: "x", title: "t" }, null],
    }));
    expect(s.watches.map((x) => x.id)).toEqual([w.id]);
    expect(Object.keys(s.reads)).toEqual([w.id]);
    expect(s.alertState).toEqual({});
    expect(s.settings.intervalMin).toBe(5);
    expect(s.settings.depthDropPct).toBe(0.3);
    expect(s.log).toHaveLength(1);
  });
});

describe("readFromAnalysis", () => {
  it("reads the watch's numbers from a recorded analysis", () => {
    const dirs = fs.readdirSync("examples").filter((d) => fs.existsSync(`examples/${d}/pool.json`));
    expect(dirs.length).toBeGreaterThan(0);
    for (const d of dirs) {
      const a = JSON.parse(fs.readFileSync(`examples/${d}/pool.json`, "utf8")) as Analysis;
      const sizeUsd = a.params.size && a.market.soldUsd ? a.params.size * a.market.soldUsd : 2000;
      const w = watch(1);
      const r = readFromAnalysis(a, { ...w, sizeUsd }, T0);
      expect(r.fetchedAt).toBe(a.fetchedAt);
      expect(r.quorum).toBe(a.quorum ?? null);
      // the verdict from Q agrees with the margin from R_k whenever both are known
      if (r.margin !== null && a.worstDepth[1] !== undefined) expect(requirementMet(r.quorum, 1)).toBe(r.margin >= 0);
      if (r.stressedDepthUsd !== null) expect(r.stressedDepthUsd).toBeCloseTo((a.worstDepth[1] / a.params.size!) * sizeUsd, 6);
    }
  });
});
