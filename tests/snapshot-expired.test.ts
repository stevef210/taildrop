/**
 * Audit Dec 4, P1: evidence (Exit Certificate, Liquidity Passport, Strengthen, What changed) for a
 * read the server no longer pins is a 409 "Snapshot expired", never a silent newer read; supplementary
 * live context still falls back to the current read and says `pinned: false`.
 */
import { describe, expect, it } from "vitest";
import { pinnedOr, SNAPSHOT_EXPIRED, SnapshotExpiredError, SnapshotPins } from "../src/pins.js";
import { ExitQuorumService } from "../src/service.js";
import { fixtures } from "./load-fixtures.js";
import type { PoolSnapshot } from "../src/data/meteora.js";

const read = (pool: string, fetchedAt: string) => ({ pool, fetchedAt });

describe("pinnedOr", () => {
  const pins = new SnapshotPins<{ pool: string; fetchedAt: string }>();
  const kept = read("P", "2026-12-04T16:00:00.000Z"), fresh = read("P", "2026-12-04T16:30:00.000Z");
  pins.add(kept);
  const current = async () => fresh;

  it("a pinned read is returned for evidence and for context alike", async () => {
    expect(await pinnedOr(pins, "P", kept.fetchedAt, true, current)).toBe(kept);
    expect(await pinnedOr(pins, "P", kept.fetchedAt, false, current)).toBe(kept);
  });
  it("evidence for an expired read: SnapshotExpiredError, a 409 with the message", async () => {
    const e = await pinnedOr(pins, "P", "2026-12-04T15:00:00.000Z", true, current).catch((x) => x);
    expect(e).toBeInstanceOf(SnapshotExpiredError);
    expect(e.status).toBe(409);
    expect(e.code).toBe("snapshot-expired");
    expect(e.message).toBe(SNAPSHOT_EXPIRED);
    expect(e.message).toContain("Snapshot expired: refresh the analysis before generating evidence for a new market state");
  });
  it("context for an expired read falls back to the current read", async () => {
    expect(await pinnedOr(pins, "P", "2026-12-04T15:00:00.000Z", false, current)).toBe(fresh);
  });
  it("no `at` (a fresh request) is never expired, evidence or not", async () => {
    expect(await pinnedOr(pins, "P", undefined, true, current)).toBe(fresh);
  });
});

describe("the service refuses evidence on an expired read", () => {
  const snap = fixtures[0].snap as PoolSnapshot;
  const gone = new Date(Date.parse(snap.fetchedAt) - 3_600_000).toISOString();
  const mk = () => {
    const svc = new ExitQuorumService("http://127.0.0.1:1");
    let chainReads = 0;
    // a newer read would come from here: evidence must never reach it
    (svc as any).snapshot = async () => { chainReads++; return snap; };
    return { svc, reads: () => chainReads };
  };
  const req = { pool: snap.pool, eps: 0.05, size: 1, reference: "pool" as const, epsBasis: "all-in" as const, at: gone };

  for (const [name, call] of [
    ["certificate", (s: ExitQuorumService) => s.certificate(req)],
    ["passport", (s: ExitQuorumService) => s.passport(req)],
    ["architect", (s: ExitQuorumService) => s.architect(req)],
    ["changes", (s: ExitQuorumService) => s.changes(req)],
  ] as const) {
    it(`${name}: 409 Snapshot expired, no newer read`, async () => {
      const { svc, reads } = mk();
      const e = await call(svc).catch((x) => x);
      expect(e).toBeInstanceOf(SnapshotExpiredError);
      expect(reads()).toBe(0);
    });
  }

  it("context (supplementary) still answers from the current read, marked not pinned", async () => {
    const { svc, reads } = mk();
    const r = await svc.read(snap.pool, gone);
    expect(r.snap).toBe(snap);
    expect(reads()).toBe(1);
    expect((svc as any).stamp(r.snap, gone, null).pinned).toBe(false);
  });

  it("a still-pinned read serves evidence from that read", async () => {
    const { svc, reads } = mk();
    svc.pins.add(snap);
    const r = await svc.read(snap.pool, snap.fetchedAt, true);
    expect(r.snap).toBe(snap);
    expect(reads()).toBe(0);
  });
});
