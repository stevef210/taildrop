/**
 * Phase 1 follow-ups in the observer: the read-only RPC guard, a static scan for signing code, quality tiers, the
 * daily budget across runs, CoinGecko retention in the loop, and keyframe + delta storage in the loop.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, test } from "vitest";
import { Connection, PublicKey } from "@solana/web3.js";
import { loadSnapshotFile } from "../../src/history.js";
import { decodeSnapshot, encodeSnapshot } from "../../src/fixture.js";
import type { PoolSnapshot } from "../../src/data/meteora.js";
import type { PoolSummary } from "../../src/data/coingecko.js";
import { Store } from "../store/db.js";
import { canonicalJson, REPO_ROOT, sha256 } from "../store/provenance.js";
import { canonicalize } from "../store/snapshot-codec.js";
import { loadFeatures, type RegisteredFeature } from "./registry.js";
import { runObserver, type Sources } from "./loop.js";
import { BlockedRpcMethodError, guardConnection, READ_METHODS } from "./rpc-guard.js";
import { snapshotQuality } from "./quality.js";

const DIY8 = "Diy8bJcVUqwEtXaRXBADEKBYSpH8MJNwmJ9vodMsHyKv";
const mem = () => new Store(":memory:", { commit: "test-commit" });
const H = 3_600_000;
let A: PoolSnapshot, B: PoolSnapshot, defs: RegisteredFeature[];
beforeAll(async () => {
  const dir = path.resolve(__dirname, "../../baselines", DIY8);
  [A, B] = fs.readdirSync(dir).filter((f) => f.endsWith(".json.gz")).sort().map((f) => loadSnapshotFile(path.join(dir, f)));
  defs = await loadFeatures();
});

/* ---------------- read-only RPC ---------------- */

describe("read-only RPC guard", () => {
  // forbidden names are built by joining, so the static scan below can include this file
  const j = (...p: string[]) => p.join("");
  const stubbed = () => {
    const conn = new Connection("http://127.0.0.1:9", "confirmed");
    const sent: string[] = [];
    (conn as any)._rpcRequest = async (method: string) => { sent.push(method); return { jsonrpc: "2.0", id: "1", result: method === "getSlot" ? 123 : { context: { slot: 1 }, value: null } }; };
    (conn as any)._rpcBatchRequest = async (reqs: any[]) => { for (const r of reqs) sent.push(r.methodName); return reqs.map(() => ({ jsonrpc: "2.0", id: "1", result: { context: { slot: 1 }, value: [] } })); };
    return { conn: guardConnection(conn), sent };
  };

  test("allowlisted reads go through", async () => {
    const { conn, sent } = stubbed();
    expect(await conn.getSlot()).toBe(123);
    await conn.getAccountInfo(new PublicKey(DIY8));
    expect(sent).toEqual(["getSlot", "getAccountInfo"]);
    expect([...READ_METHODS].sort()).toEqual(["getAccountInfo", "getMultipleAccounts", "getProgramAccounts", "getSlot"]);
  });

  test("everything else throws before reaching the network", async () => {
    const { conn, sent } = stubbed();
    await expect(conn.getBalance(new PublicKey(DIY8))).rejects.toThrow(/read-only: RPC method "getBalance"/);
    await expect((conn as any)[j("send", "Raw", "Transaction")](Buffer.from([1, 2, 3]), { skipPreflight: true })).rejects.toThrow(/read-only/);
    await expect((conn as any)._rpcRequest(j("send", "Transaction"), [])).rejects.toThrow(BlockedRpcMethodError);
    await expect((conn as any)._rpcRequest(j("request", "Airdrop"), [])).rejects.toThrow(BlockedRpcMethodError);
    await expect((conn as any)._rpcBatchRequest([{ methodName: "getSlot", args: [] }, { methodName: j("simulate", "Transaction"), args: [] }])).rejects.toThrow(BlockedRpcMethodError);
    expect(sent).toEqual([]);
  });

  test("later read methods need to be passed explicitly", async () => {
    const conn = new Connection("http://127.0.0.1:9");
    (conn as any)._rpcRequest = async () => ({ jsonrpc: "2.0", id: "1", result: [] });
    (conn as any)._rpcBatchRequest = async () => [];
    guardConnection(conn, [...READ_METHODS, "getSignaturesForAddress"]);
    await expect(conn.getSignaturesForAddress(new PublicKey(DIY8))).resolves.toEqual([]);
    expect(() => guardConnection(new Connection("http://127.0.0.1:9")) && null).not.toThrow();
    await expect((conn as any)._rpcRequest("getTransaction", [])).rejects.toThrow(BlockedRpcMethodError);
  });
});

describe("static scan: no signing code in agent/", () => {
  const j = (...p: string[]) => p.join("");
  const FORBIDDEN: Array<[string, RegExp]> = [
    ["key pair class", new RegExp(`\\b${j("Key", "pair")}\\b`)],
    ["send transaction", new RegExp(`\\b${j("send", "(Raw|Versioned)?", "Transaction")}\\b`)],
    ["sign transaction", new RegExp(`\\b${j("sign", "(All)?", "Transactions?")}\\b`)],
    ["secret key", new RegExp(`\\b${j("secret", "Key")}\\b`, "i")],
    ["key pair file", new RegExp(`${j("key", "pair")}[^\\n]*\\.json|${j("\\.config/", "solana")}|${j("id", "\\.json")}`, "i")],
    ["seed phrase", new RegExp(`\\b(${j("mne", "monic")}|${j("seed", "Phrase")}|${j("bip", "39")})\\b`, "i")],
  ];
  const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(d, e.name);
    if (e.isDirectory()) return e.name === "node_modules" || e.name === "data" ? [] : walk(p);
    return e.name.endsWith(".ts") ? [p] : [];
  });
  test("agent/**/*.ts contains none of the signing patterns", () => {
    const files = walk(path.join(REPO_ROOT, "agent"));
    expect(files.length).toBeGreaterThan(10);
    expect(files.some((f) => f.endsWith("safety.test.ts"))).toBe(true);
    const hits: string[] = [];
    for (const f of files) {
      const text = fs.readFileSync(f, "utf8");
      for (const [what, re] of FORBIDDEN) {
        const m = text.match(re);
        if (m) hits.push(`${path.relative(REPO_ROOT, f)}: ${what} (${m[0]})`);
      }
    }
    expect(hits).toEqual([]);
  });
  test("the patterns do catch what they are for", () => {
    const sample = [j("new Key", "pair()"), j("conn.send", "Raw", "Transaction(tx)"), j("tx.sign", "Transaction"), j("wallet.sign", "All", "Transactions(x)"), j("secret", "Key: x"), j("readFileSync('~/.config/", "solana/id", ".json')")];
    for (const s of sample) expect(FORBIDDEN.some(([, re]) => re.test(s)), s).toBe(true);
  });
});

/* ---------------- quality tiers ---------------- */

describe("quality tier", () => {
  test("a committed baseline read gets a research tier; the commit and the read decide the rest", () => {
    const q = snapshotQuality(A, "test-commit");
    expect(["research-valid", "sensitivity-only"]).toContain(q.tier);
    expect(q.gates).toMatch(/G1-G7/);
    if (q.tier === "sensitivity-only") expect(q.reasons.every((r) => r.startsWith("G7"))).toBe(true);
    expect(snapshotQuality(A, "abc-dirty").tier).not.toBe("research-valid");
    expect(snapshotQuality(A, "abc-dirty").reasons).toContain("G7: uncommitted code changes");
    expect(snapshotQuality(A, "unknown").tier).toBe("rejected");
    expect(snapshotQuality(null, "test-commit", "429 Too Many Requests").tier).toBe("capture-error");
  });
  test("a wide slot spread is flagged and marks the read sensitivity-only", () => {
    const wide = decodeSnapshot(encodeSnapshot(A));
    (wide as any).slots = { ...wide.slots, positions: wide.slots.pair + 1000 };
    const q = snapshotQuality(wide, "test-commit");
    expect(q.flags).toContain("slot-spread-over-150");
    expect(q.tier).not.toBe("research-valid");
  });
});

/* ---------------- the loop ---------------- */

const cgFor = (s: PoolSnapshot): PoolSummary => ({
  address: s.pool, name: "test", dex: "meteora", baseToken: s.tokenX.mint, quoteToken: s.tokenY.mint, reserveUsd: 1e5, volume24hUsd: 1e4,
  baseTokenPriceUsd: 0.02, quoteTokenPriceUsd: 150, priceChange24h: 1, createdAt: null, fdvUsd: null, marketCapUsd: null, transactions24h: 10,
});
/** serves `series` in order; CoinGecko answers at the clock's time; each read counts 4 gPA + 2 other requests */
function sources(series: Record<string, PoolSnapshot[]>, now: () => number): Sources & { reads: number } {
  const idx: Record<string, number> = {};
  let gpa = 0, other = 0, cg = 0;
  const src = {
    reads: 0,
    async snapshot(pool: string) {
      src.reads++; gpa += 4; other += 2;
      const s = series[pool];
      const i = (idx[pool] = (idx[pool] ?? -1) + 1);
      return s[Math.min(i, s.length - 1)];
    },
    async coingecko(pools: string[]) { cg++; return { at: new Date(now()).toISOString(), pools: pools.map((p) => cgFor(series[p][0])) }; },
    usage: () => ({ gpa, rpcOther: other, cg }),
    describe: () => ({ fake: true }),
  };
  return src;
}
/** the same read again, `min` minutes later (fetchedAt and nothing else changed) */
const later = (s: PoolSnapshot, min: number): PoolSnapshot => {
  const c = decodeSnapshot(encodeSnapshot(s));
  (c as any).fetchedAt = new Date(Date.parse(s.fetchedAt) + min * 60_000).toISOString();
  return c;
};
const kill = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "undertow-")), "KILL");

describe("observation loop: budget, retention, storage, audit", () => {
  test("the daily getProgramAccounts cap holds across runs on the same store", async () => {
    const s = mem();
    let t = Date.parse(A.fetchedAt) + 60_000;
    const clock = { now: () => t, sleep: async (ms: number) => { t += ms; } };
    // 4 gPA per read, worst case 6: reads at 0 and 4 used fit under 10; at 8 used the next read could pass 10
    const r1 = await runObserver({ store: s, pools: [DIY8], cadenceSec: 60, caps: { maxCycles: 5 }, dailyCaps: { gpa: 10 }, sources: sources({ [DIY8]: [A] }, clock.now), features: [], killFile: kill(), log: () => {}, ...clock });
    expect(r1.status).toBe("stopped");
    expect(r1.reason).toMatch(/daily getProgramAccounts cap 10/);
    expect(r1.snapshots).toBe(2);
    const day = new Date(t).toISOString().slice(0, 10);
    expect(s.ledger(day).gpa).toBe(8);
    const src2 = sources({ [DIY8]: [A] }, clock.now);
    const r2 = await runObserver({ store: s, pools: [DIY8], cadenceSec: 60, dailyCaps: { gpa: 10 }, sources: src2, features: [], killFile: kill(), log: () => {}, ...clock });
    expect(r2.status).toBe("stopped");
    expect(src2.reads).toBe(0);
    // the next UTC day starts a fresh count
    t = Date.parse(day) + 24 * H + 60_000;
    const r3 = await runObserver({ store: s, pools: [DIY8], cadenceSec: 60, dailyCaps: { gpa: 10 }, sources: sources({ [DIY8]: [A] }, clock.now), features: [], killFile: kill(), log: () => {}, ...clock });
    expect(r3.snapshots).toBe(1);
  });

  test("CoinGecko payloads and derived values are purged by a later cycle; chain values and tiers stay", async () => {
    const s = mem();
    let t = Date.parse(A.fetchedAt) + 60_000;
    const clock = { now: () => t, sleep: async (ms: number) => { t += ms; } };
    await runObserver({ store: s, pools: [DIY8], cadenceSec: 60, sources: sources({ [DIY8]: [A] }, clock.now), features: defs, killFile: kill(), log: () => {}, ...clock });
    const cgVals = (s.db.prepare("SELECT count(*) AS n FROM features WHERE expires_at IS NOT NULL").get() as any).n;
    expect(cgVals).toBeGreaterThan(0);
    expect((s.db.prepare("SELECT count(*) AS n FROM ephemeral_payloads").get() as any).n).toBe(1);
    const permanent = (s.db.prepare("SELECT count(*) AS n FROM features WHERE expires_at IS NULL").get() as any).n;
    // every value that reads CoinGecko expires; cg.* and USD-denominated values among them
    expect((s.db.prepare("SELECT count(*) AS n FROM features WHERE name LIKE 'cg.%' AND expires_at IS NULL").get() as any).n).toBe(0);
    // CoinGecko figures do not leak into summaries
    expect((s.db.prepare("SELECT count(*) AS n FROM observations WHERE kind = 'cg-pool' AND summary_json IS NOT NULL").get() as any).n).toBe(0);

    t += 25 * H;
    const r = await runObserver({ store: s, pools: [DIY8], cadenceSec: 60, sources: sources({ [DIY8]: [later(A, 25 * 60 + 2)] }, clock.now), features: defs, killFile: kill(), log: () => {}, ...clock });
    expect(r.purged.payloads).toBe(1);
    expect(r.purged.features).toBe(cgVals);
    const stale = s.db.prepare("SELECT count(*) AS n FROM features WHERE expires_at IS NOT NULL AND expires_at <= ?").get(new Date(t).toISOString()) as any;
    expect(stale.n).toBe(0);
    expect((s.db.prepare("SELECT count(*) AS n FROM features WHERE expires_at IS NULL").get() as any).n).toBeGreaterThanOrEqual(permanent);
    expect((s.db.prepare("SELECT count(*) AS n FROM observations WHERE kind = 'pool-snapshot' AND quality_tier IS NULL").get() as any).n).toBe(0);
    expect(s.verifyAudit()).toMatchObject({ ok: true, uncovered: {} });
  });

  test("reads within 6 h are stored as deltas that rebuild the exact snapshot; a keyframe at least every 6 h", async () => {
    const s = mem();
    let t = Date.parse(A.fetchedAt);
    const clock = { now: () => t, sleep: async (ms: number) => { t += ms; } };
    // A, then A again 2 and 4 min later, then B (a real change); then the same pattern after 7 h
    const series = [A, later(A, 2), later(A, 4), later(B, 0)];
    (series[3] as any).fetchedAt = new Date(Date.parse(A.fetchedAt) + 6 * 60_000).toISOString();
    const r = await runObserver({ store: s, pools: [DIY8], cadenceSec: 60, caps: { maxCycles: 4 }, sources: sources({ [DIY8]: series }, clock.now), features: [], killFile: kill(), log: () => {}, ...clock });
    expect(r.storage.keyframes).toBe(1);
    expect(r.storage.deltas).toBe(3);
    expect(r.storage.medianDeltaBytesGz!).toBeLessThan(r.storage.medianFullBytesGz!);
    const rows = s.db.prepare("SELECT id, payload_codec, content_hash, summary_json FROM observations WHERE kind = 'pool-snapshot' ORDER BY observed_at").all() as any[];
    expect(rows.map((x) => x.payload_codec)).toEqual([null, "snapshot-delta/1", "snapshot-delta/1", "snapshot-delta/1"]);
    rows.forEach((row, i) => {
      const full = canonicalJson(canonicalize(encodeSnapshot(series[i])));
      const rebuilt = canonicalJson(s.observationPayload(row.id));
      expect(rebuilt).toBe(full);
      expect(sha256(rebuilt)).toBe(row.content_hash);
    });
    const last = JSON.parse(rows[3].summary_json);
    expect(last.storage).toBe("delta");
    expect(last.changedPositions + last.changedBins).toBeGreaterThan(0);

    // a later run more than 6 h after the keyframe starts a new keyframe
    t += 7 * H;
    const r2 = await runObserver({ store: s, pools: [DIY8], cadenceSec: 60, sources: sources({ [DIY8]: [later(A, 7 * 60)] }, clock.now), features: [], killFile: kill(), log: () => {}, ...clock });
    expect(r2.storage).toMatchObject({ keyframes: 1, deltas: 0 });
    expect(s.verifyAudit()).toMatchObject({ ok: true, uncovered: {} });
  });
});

describe("long runs: alignment, missed slots, budget skips, end time", () => {
  const C = 1800;
  test("aligned cycles, a recorded gap after a host sleep, and a fixed end time", async () => {
    const s = mem();
    const start = Math.floor(Date.parse(A.fetchedAt) / (C * 1000)) * C * 1000 + 17 * 60_000; // :17 past a slot
    let t = start, slept = false;
    const clock = {
      now: () => t,
      // the "host" sleeps through two slots once, after the second cycle
      sleep: async (ms: number) => { t += ms; if (!slept && t >= start + 13 * 60_000 + C * 1000) { slept = true; t += 2 * C * 1000; } },
    };
    const series = Array.from({ length: 8 }, (_, i) => later(A, i));
    const until = start + 6 * C * 1000;
    const r = await runObserver({ store: s, pools: [DIY8], cadenceSec: C, align: true, until, caps: { maxCycles: 50, maxRunMs: 10 * C * 1000 }, sources: sources({ [DIY8]: series }, clock.now), features: [], killFile: kill(), log: () => {}, ...clock });
    expect(r.status).toBe("ok");
    expect(r.reason).toMatch(/end time/);
    expect(r.missedSlots).toBe(2);
    const gap = s.db.prepare("SELECT payload_json FROM observations WHERE kind = 'schedule-gap'").get() as any;
    expect(JSON.parse(gap.payload_json).missedSlots).toBe(2);
    // every cycle after the first starts on a slot boundary
    const starts = (s.db.prepare("SELECT digest_json FROM audit_log WHERE row_key = 'observe-cycle' ORDER BY id").all() as any[]).map((x) => JSON.parse(x.digest_json).summary.slot);
    expect(starts.every((x: string) => Date.parse(x) % (C * 1000) === 0)).toBe(true);
    // slots 0..6: the run starts 17 min into slot 0 and ends 17 min into slot 6
    expect(r.cycles + r.missedSlots).toBe(7);
    const day = s.ledger(new Date(start).toISOString().slice(0, 10));
    expect(day["missed-pool-slots"]).toBe(2);
    expect(day["pool-reads"]).toBe(r.snapshots);
    expect(day["delta-checks-ok"]).toBe(r.deltaChecks.ok);
    expect(r.deltaChecks).toMatchObject({ failed: 0 });
    expect(r.deltaChecks.ok).toBeGreaterThan(0);
  });

  test("a restarted aligned run waits for the next slot instead of reading the same slot twice", async () => {
    const s = mem();
    let t = Math.floor(Date.parse(A.fetchedAt) / (C * 1000)) * C * 1000 + 60_000;
    const clock = { now: () => t, sleep: async (ms: number) => { t += ms; } };
    await runObserver({ store: s, pools: [DIY8], cadenceSec: C, align: true, sources: sources({ [DIY8]: [later(A, 1)] }, clock.now), features: [], killFile: kill(), log: () => {}, ...clock });
    t += 5 * 60_000;
    const before = t;
    await runObserver({ store: s, pools: [DIY8], cadenceSec: C, align: true, sources: sources({ [DIY8]: [later(A, 40)] }, clock.now), features: [], killFile: kill(), log: () => {}, ...clock });
    expect(t).toBeGreaterThanOrEqual(Math.floor(before / (C * 1000)) * C * 1000 + C * 1000);
    expect((s.db.prepare("SELECT count(*) AS n FROM observations WHERE kind = 'schedule-gap'").get() as any).n).toBe(0);
  });

  test("with onDailyCap skip, capped reads are recorded as skipped-by-budget and the run goes on", async () => {
    const s = mem();
    let t = Date.parse(A.fetchedAt);
    const clock = { now: () => t, sleep: async (ms: number) => { t += ms; } };
    const r = await runObserver({ store: s, pools: [DIY8], cadenceSec: 60, caps: { maxCycles: 4 }, dailyCaps: { gpa: 10 }, onDailyCap: "skip", sources: sources({ [DIY8]: [A] }, clock.now), features: [], killFile: kill(), log: () => {}, ...clock });
    expect(r.status).toBe("ok");
    expect(r.cycles).toBe(4);
    expect(r.snapshots).toBe(2);
    expect(r.skippedByBudget).toBe(2);
    expect((s.db.prepare("SELECT count(*) AS n FROM observations WHERE kind = 'pool-skipped'").get() as any).n).toBe(2);
    const day = s.ledger(new Date(t).toISOString().slice(0, 10));
    expect(day["pool-skipped-by-budget"]).toBe(2);
    expect(day.gpa).toBeLessThanOrEqual(10);
  });
});

test("aligned slots can be offset from the cadence multiples (:15/:45)", async () => {
  const C = 1800;
  const s = mem();
  let t = Math.floor(Date.parse(A.fetchedAt) / (C * 1000)) * C * 1000 + 20 * 60_000; // :20 (or :50)
  const clock = { now: () => t, sleep: async (ms: number) => { t += ms; } };
  const r = await runObserver({ store: s, pools: [DIY8], cadenceSec: C, align: true, offsetSec: 900, caps: { maxCycles: 3, maxRunMs: 10 * C * 1000 }, sources: sources({ [DIY8]: [0, 1, 2].map((i) => later(A, i)) }, clock.now), features: [], killFile: kill(), log: () => {}, ...clock });
  expect(r.cycles).toBe(3);
  const slots = (s.db.prepare("SELECT digest_json FROM audit_log WHERE row_key = 'observe-cycle' ORDER BY id").all() as any[]).map((x) => Date.parse(JSON.parse(x.digest_json).summary.slot));
  for (const x of slots) expect((x / 60_000) % 30).toBe(15);
  expect(r.missedSlots).toBe(0);
});
