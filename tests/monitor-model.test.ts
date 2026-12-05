/**
 * Exit Monitor (web/src/monitor-model.ts): the requirement's verdict, staleness, every alert rule,
 * their dedupe, reading a recorded analysis, and what localStorage is trusted with.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import {
  DEFAULT_SETTINGS, emptyAlertState, emptyStore, evaluateAlerts, makeWatch, normaliseSpec, parseStore, readFromAnalysis, requirementMet,
  serializeStore, staleAfterFor, statusOf, unusableReason, watchHref, worstSingleExits, type AlertState, type Watch, type WatchRead,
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
/** the way Monitor.tsx keeps state between checks: into the store, through localStorage's string, and back */
function viaStorage(w: Watch, st: AlertState, r: WatchRead): { st: AlertState; r: WatchRead } {
  const s = parseStore(serializeStore({ ...emptyStore(), watches: [w], alertState: { [w.id]: st }, reads: { [w.id]: r } }));
  return { st: s.alertState[w.id], r: s.reads[w.id] };
}
/** run a sequence of reads through the rules; returns the alerts of each step. With roundTrip, the
 *  state (and the read) go through serializeStore → JSON string → parseStore between every two reads. */
function run(w: Watch, reads: Array<[number, WatchRead]>, s = DEFAULT_SETTINGS, roundTrip = false) {
  let st: AlertState = emptyAlertState();
  const out: string[][] = [];
  const titles: string[][] = [];
  for (const [nowMin, r0] of reads) {
    const r = roundTrip ? viaStorage(w, st, r0).r : r0;
    const res = evaluateAlerts(w, st, r, s, at(nowMin));
    st = roundTrip ? viaStorage(w, res.state, r).st : res.state;
    out.push(res.alerts.map((a) => a.kind));
    titles.push(res.alerts.map((a) => `${a.key} | ${a.title} | ${a.body}`));
  }
  return { out, st, titles };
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

describe("state kept through localStorage", () => {
  const sec = (min: number) => at(min).getTime() / 1000;
  /** every alert kind, each raised by its own sequence; Q = ∞ (null) is used wherever it fits */
  const cases: Array<[string, number, Array<[number, WatchRead]>, string[][]]> = [
    ["breach, then met again", 1, [[0, read(0, { quorum: 8 })], [5, read(5, { quorum: 1 })], [10, read(10, { quorum: 3 })]], [[], ["breach", "q-fall"], ["recovered"]]],
    ["breach from ∞", 1, [[0, read(0, { quorum: null })], [5, read(5, { quorum: 0 })]], [[], ["breach", "q-fall"]]],
    ["Q falls from ∞ (the audit's case: ∞, then 8)", 1, [[0, read(0, { quorum: null })], [5, read(5, { quorum: 8 })]], [[], ["q-fall"]]],
    ["Q falls back after rising to ∞", 1, [[0, read(0, { quorum: 4 })], [5, read(5, { quorum: null })], [10, read(10, { quorum: 6 })]], [[], [], ["q-fall"]]],
    ["Q falls between finite values", 1, [[0, read(0, { quorum: 8 })], [5, read(5, { quorum: 2 })]], [[], ["q-fall"]]],
    ["stressed depth falls", 1, [
      [0, read(0, { stressedDepthUsd: 10_000 })], [5, read(5, { stressedDepthUsd: 12_000 })], [10, read(10, { stressedDepthUsd: 8_900 })], [15, read(15, { stressedDepthUsd: 8_000 })],
    ], [[], [], ["depth-fall"], []]],
    ["stressed depth falls while Q = ∞", 1, [
      [0, read(0, { quorum: null, stressedDepthUsd: 10_000 })], [5, read(5, { quorum: null, stressedDepthUsd: 7_000 })],
    ], [[], ["depth-fall"]]],
    ["critical wallet changes", 1, [[0, read(0, { criticalWallet: "AAAA" })], [5, read(5, { criticalWallet: "AAAA" })], [10, read(10, { criticalWallet: "BBBB" })]], [[], [], ["critical-change"]]],
    ["a lock releases within the window, lowering Q from ∞", 1, [
      [0, read(0, { quorum: null, locks: [{ atSec: sec(60 * 30), approximate: false, positionsReleased: 2, quorum: 1 }] })],
      [60 * 7, read(60 * 7, { quorum: null, locks: [{ atSec: sec(60 * 30), approximate: false, positionsReleased: 2, quorum: 1 }] })],
      [60 * 8, read(60 * 8, { quorum: null, locks: [{ atSec: sec(60 * 30), approximate: false, positionsReleased: 2, quorum: 1 }] })],
    ], [[], ["lock-release"], []]],
    ["a lock releases within the window, lowering a finite Q", 1, [
      [0, read(0, { locks: [{ atSec: sec(60 * 30), approximate: true, positionsReleased: 1, quorum: 3 }] })],
      [60 * 7, read(60 * 7, { locks: [{ atSec: sec(60 * 30), approximate: true, positionsReleased: 1, quorum: 3 }] })],
    ], [[], ["lock-release"]]],
  ];
  for (const [label, k, reads, expected] of cases) {
    it(`raises the same alerts with and without the storage round trip: ${label}`, () => {
      const direct = run(watch(k), reads);
      const stored = run(watch(k), reads, DEFAULT_SETTINGS, true);
      expect(direct.out).toEqual(expected);
      expect(stored.out).toEqual(direct.out);
      expect(stored.titles).toEqual(direct.titles);
      expect(stored.st).toEqual(direct.st);
    });
  }
  it("names the fall from ∞ after a reload", () => {
    const { titles } = run(watch(1), [[0, read(0, { quorum: null })], [5, read(5, { quorum: 8 })]], DEFAULT_SETTINGS, true);
    expect(titles[1][0]).toMatch(/fell from ∞ to 8/);
  });
  it("plain JSON is what lost ∞ (the defect this encoding fixes)", () => {
    const w = watch(1);
    const s1 = evaluateAlerts(w, emptyAlertState(), read(0, { quorum: null }), DEFAULT_SETTINGS, at(0)).state;
    expect(s1.qRef).toBe(Infinity);
    const plain = parseStore(JSON.stringify({ ...emptyStore(), watches: [w], alertState: { [w.id]: s1 } })).alertState[w.id];
    expect(plain.qRef).toBeNull();
    expect(evaluateAlerts(w, plain, read(5, { quorum: 8 }), DEFAULT_SETTINGS, at(5)).alerts).toEqual([]);
    const tagged = parseStore(serializeStore({ ...emptyStore(), watches: [w], alertState: { [w.id]: s1 } })).alertState[w.id];
    expect(tagged.qRef).toBe(Infinity);
    expect(evaluateAlerts(w, tagged, read(5, { quorum: 8 }), DEFAULT_SETTINGS, at(5)).alerts.map((a) => a.kind)).toEqual(["q-fall"]);
  });
  it("keeps every non-finite number in the store, not only qRef", () => {
    const w = watch(1);
    const r = read(0, { margin: -Infinity, discountK: NaN, stressedDepthUsd: Infinity });
    const s = parseStore(serializeStore({ ...emptyStore(), watches: [w], reads: { [w.id]: r } }));
    expect(s.reads[w.id].margin).toBe(-Infinity);
    expect(s.reads[w.id].discountK).toBeNaN();
    expect(s.reads[w.id].stressedDepthUsd).toBe(Infinity);
    // finite numbers and nulls are written as plain JSON
    expect(serializeStore({ ...emptyStore(), watches: [w], reads: { [w.id]: read(0) } })).not.toMatch(/\$num/);
  });
  it("reads a state stored before the encoding (qRef null) as no reference, as before, without failing", () => {
    const w = watch(1);
    const old = { lastFetchedAt: at(0).toISOString(), lastVerdict: "met", qRef: null, depthRef: 10_000, critical: "WALLETaaaa1111", seenLocks: [], sent: {} };
    const st = parseStore(JSON.stringify({ v: 1, watches: [w], alertState: { [w.id]: old } })).alertState[w.id];
    expect(st.qRef).toBeNull();
    const res = evaluateAlerts(w, st, read(5, { quorum: 8 }), DEFAULT_SETTINGS, at(5));
    expect(res.alerts).toEqual([]);
    expect(res.state.qRef).toBe(8);
  });
  it("reads a reference that cannot be right as unknown", () => {
    const w = watch(1);
    const parse = (o: Record<string, unknown>) =>
      parseStore(JSON.stringify({ v: 1, watches: [w], alertState: { [w.id]: { lastFetchedAt: null, lastVerdict: null, critical: null, seenLocks: [], sent: {}, ...o } } })).alertState[w.id];
    expect(parse({ qRef: { $num: "inf" } }).qRef).toBe(Infinity);
    expect(parse({ qRef: { $num: "-inf" } }).qRef).toBeNull();
    expect(parse({ qRef: { $num: "nan" } }).qRef).toBeNull();
    expect(parse({ qRef: { $num: "huge" } }).qRef).toBeNull();
    expect(parse({ qRef: "8" }).qRef).toBeNull();
    expect(parse({ qRef: -1 }).qRef).toBeNull();
    expect(parse({ depthRef: { $num: "inf" } }).depthRef).toBeNull();
    expect(parse({ depthRef: -5 }).depthRef).toBeNull();
    expect(parse({ lastVerdict: "maybe", critical: 7, seenLocks: ["1:2", 3] })).toMatchObject({ lastVerdict: null, critical: null, seenLocks: ["1:2"] });
  });
});

describe("critical wallet ties", () => {
  const owner = (id: string, depthWithout: number) => ({ id, depthWithout }) as NonNullable<Analysis["holders"]>["owners"][number];
  const holders = (owners: Array<[string, number]>) => ({ holders: { baselineDepth: 100, owners: owners.map(([id, d]) => owner(id, d)) } as unknown as Analysis["holders"] });

  it("lists every wallet tied for the worst single exit, sorted, whichever one the server named", () => {
    const h = holders([["CCCC", 70], ["BBBB", 50], ["AAAA", 50], ["DDDD", 50 + 1e-12]]);
    expect(worstSingleExits(h, "BBBB")).toEqual(["AAAA", "BBBB", "DDDD"]);
    expect(worstSingleExits(h, "AAAA")).toEqual(["AAAA", "BBBB", "DDDD"]);
    expect(worstSingleExits(holders([["AAAA", 50], ["BBBB", 50.001]]), "BBBB")).toEqual(["BBBB"]); // not a tie: the server's answer stands
    expect(worstSingleExits(h, "CCCC")).toEqual(["CCCC"]); // the served wallet is not among the worst here: trust the server
    expect(worstSingleExits({}, "BBBB")).toEqual(["BBBB"]); // answers without holders
    expect(worstSingleExits(h, null)).toEqual([]);
  });

  it("names the same critical wallet when the server swaps two tied wallets", () => {
    const dir = fs.readdirSync("examples").find((d) => fs.existsSync(`examples/${d}/pool.json`))!;
    const base = JSON.parse(fs.readFileSync(`examples/${dir}/pool.json`, "utf8")) as Analysis;
    const as = (served: string): Analysis => ({
      ...base,
      coalitionIds: [[], [served]],
      ...holders([["BBBB", 50], ["AAAA", 50], ["CCCC", 80]]),
    });
    const r1 = readFromAnalysis(as("BBBB"), watch(1), T0);
    const r2 = readFromAnalysis(as("AAAA"), watch(1), T0);
    expect(r1.criticalWallet).toBe("AAAA");
    expect(r2.criticalWallet).toBe("AAAA");
    expect(r1.criticalTies).toEqual(["AAAA", "BBBB"]);
  });

  for (const roundTrip of [false, true]) {
    const via = roundTrip ? " (through storage)" : "";
    it(`does not alert when a tie only reorders${via}`, () => {
      const tie = { criticalTies: ["AAAA", "BBBB"] };
      const { out } = run(watch(1), [
        [0, read(0, { criticalWallet: "BBBB", criticalTies: ["BBBB"] })], // B alone is worst
        [5, read(5, { criticalWallet: "AAAA", ...tie })], // A ties with B: the pick moves to A, but B is still among the worst
        [10, read(10, { criticalWallet: "AAAA", ...tie })],
        [15, read(15, { criticalWallet: "BBBB", criticalTies: ["BBBB"] })], // the tie resolves back to B
      ], DEFAULT_SETTINGS, roundTrip);
      expect(out).toEqual([[], [], [], []]);
    });
    it(`alerts when the remembered wallet leaves the tie${via}`, () => {
      const { out, titles } = run(watch(1), [
        [0, read(0, { criticalWallet: "BBBB", criticalTies: ["BBBB"] })],
        [5, read(5, { criticalWallet: "AAAA", criticalTies: ["AAAA", "BBBB"] })],
        [10, read(10, { criticalWallet: "AAAA", criticalTies: ["AAAA", "CCCC"] })], // B is no longer among the worst
      ], DEFAULT_SETTINGS, roundTrip);
      expect(out).toEqual([[], [], ["critical-change"]]);
      expect(titles[2][0]).toMatch(/crit:BBBB->AAAA/);
      expect(titles[2][0]).toMatch(/tied with 1 other\b/);
    });
  }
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

describe("answers that cannot settle a requirement", () => {
  const rec = () => JSON.parse(fs.readFileSync("examples/kled-sol/pool.json", "utf8")) as Analysis;

  it("refuses an answer with no sale size: its null quorum is not Q = ∞, so it is not 'met'", () => {
    // what the server sends when CoinGecko has no USD price for the token sold: no size, so no quorum
    const a = rec();
    const unpriced = { ...a, quorum: null, params: { ...a.params, size: null }, market: { ...a.market, soldUsd: null } } as Analysis;
    expect(() => readFromAnalysis(unpriced, watch(1), T0)).toThrow(/no USD price/);
    expect(unusableReason(unpriced, watch(1))).toMatch(/could not be evaluated/);
    // the same answer with a size is read as before
    expect(readFromAnalysis(a, watch(1), T0).quorum).toBe(a.quorum);
  });

  it("refuses an answer that fell back to the pool's price when the watch asks for the market reference", () => {
    const a = rec();
    const w = makeWatch({ ...watch(1), ref: "market" }, T0);
    expect(a.market.referenceUsed).toBe("pool");
    expect(() => readFromAnalysis(a, w, T0)).toThrow(/market price was not available/);
    expect(unusableReason({ ...a, market: { ...a.market, referenceUsed: "market" } }, w)).toBeNull();
  });
});
