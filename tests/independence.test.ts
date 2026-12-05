import { describe, it, expect } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
import {
  UnionFind, hubVerdict, candidateEdges, linkingAddresses, clusterWallets, mergeControllers, quorumOnMarket,
  solTransfers, firstIncomingSol, feePayerOf, summarize, MIN_FUNDING_LAMPORTS, HUB_RULE,
  type Activity, type FunderTrace, type CreationTrace, type ParsedTxLike,
} from "../src/independence.js";
import type { PlainMarket } from "../src/verify/independent.js";

const key = () => Keypair.generate().publicKey.toBase58();
const pda = () => PublicKey.findProgramAddressSync([Buffer.from("vault"), Keypair.generate().publicKey.toBytes()], new PublicKey("LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo"))[0].toBase58();
const funded = (wallet: string, funder: string | null, sig = `sig-${wallet.slice(0, 6)}`): FunderTrace =>
  ({ wallet, funder, signature: funder ? sig : null, lamports: funder ? 1e9 : null, blockTime: 0, via: funder ? "top-level" : null, reason: funder ? null : "history too long", pages: 1 });
const created = (owner: string, feePayer: string, account = key()): CreationTrace =>
  ({ account, kind: "position", owner, feePayer, signature: `create-${account.slice(0, 6)}`, blockTime: 0, reason: null });
const quiet = (address: string, n = 40): Activity => ({ address, newestPage: n, pageLimit: 1000, spanSec: 200 * 86_400 });
const busy = (address: string): Activity => ({ address, newestPage: 1000, pageLimit: 1000, spanSec: 3600 });

describe("union-find", () => {
  it("joins transitively and keeps singletons apart", () => {
    const uf = new UnionFind();
    uf.union("a", "b"); uf.union("c", "b"); uf.find("d");
    expect(uf.find("a")).toBe(uf.find("c"));
    expect(uf.find("d")).not.toBe(uf.find("a"));
  });
});

describe("hub rule", () => {
  it("never links through a known program, an off-curve address, or an unread one", () => {
    expect(hubVerdict("11111111111111111111111111111111", quiet("x")).linkable).toBe(false);
    expect(hubVerdict("JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4", quiet("x"), { direct: true }).linkable).toBe(false);
    const p = pda();
    expect(hubVerdict(p, quiet(p)).linkable).toBe(false);
    expect(hubVerdict(p, quiet(p), { direct: true }).linkable).toBe(false);
    const k = key();
    expect(hubVerdict(k, null).linkable).toBe(false);
  });
  it("a full page within the window is a hub; a quiet wallet or a slow busy one is not", () => {
    const k = key();
    expect(hubVerdict(k, busy(k)).linkable).toBe(false);
    expect(hubVerdict(k, busy(k)).reason).toMatch(/hub: 1000 transactions in 1\.0 hours/);
    expect(hubVerdict(k, quiet(k)).linkable).toBe(true);
    expect(hubVerdict(k, { address: k, newestPage: 1000, pageLimit: 1000, spanSec: (HUB_RULE.maxSpanDays + 1) * 86_400 }).linkable).toBe(true);
    // the BTC / SOL case: 1000 transactions over 35 days is a service
    expect(hubVerdict(k, { address: k, newestPage: 1000, pageLimit: 1000, spanSec: 35 * 86_400 }).linkable).toBe(false);
  });
  it("a direct link between two LP wallets skips only the activity test", () => {
    const k = key();
    expect(hubVerdict(k, busy(k), { direct: true }).linkable).toBe(true);
  });
});

describe("clusters", () => {
  it("links wallets with a shared non-hub funder and names the evidence", () => {
    const [a, b, c, d] = [key(), key(), key(), key()];
    const f = key();
    const edges = candidateEdges([a, b, c, d], [funded(a, f, "sigA"), funded(b, f, "sigB"), funded(c, key()), funded(d, null)], []);
    expect(linkingAddresses([a, b, c, d], edges)).toEqual([f]);
    const { clusters, excluded } = clusterWallets([a, b, c, d], edges, new Map([[f, quiet(f)]]));
    expect(excluded).toEqual([]);
    expect(clusters).toHaveLength(1);
    expect(clusters[0].wallets).toEqual([a, b].sort());
    expect(clusters[0].links[0]).toMatchObject({ kind: "funded-by", via: f, viaIsLpWallet: false });
    expect(clusters[0].links[0].evidence.map((e) => e.signature).sort()).toEqual(["sigA", "sigB"]);
  });

  it("does not link wallets through a hub funder or a hub fee payer, and reports what it dropped", () => {
    const [a, b, c] = [key(), key(), key()];
    const cex = key(), keeper = key();
    const edges = candidateEdges([a, b, c], [funded(a, cex), funded(b, cex), funded(c, key())], [created(b, keeper), created(c, keeper)]);
    const act = new Map<string, Activity | null>([[cex, busy(cex)], [keeper, busy(keeper)]]);
    const { clusters, excluded } = clusterWallets([a, b, c], edges, act);
    expect(clusters).toEqual([]);
    expect(excluded.map((x) => x.via).sort()).toEqual([cex, keeper].sort());
  });

  it("chains a shared fee payer and a shared funder into one cluster; a direct LP-to-LP funding links too", () => {
    const [a, b, c, d, e] = [key(), key(), key(), key(), key()];
    const f = key(), payer = key();
    const edges = candidateEdges(
      [a, b, c, d, e],
      [funded(a, f), funded(b, f), funded(d, e), funded(c, null)],
      [created(b, payer), created(c, payer), created(a, a)],
    );
    // e is an LP wallet and funded d: a direct link, kept even though e is busy
    const act = new Map<string, Activity | null>([[f, quiet(f)], [payer, quiet(payer)], [e, busy(e)]]);
    const { clusters } = clusterWallets([a, b, c, d, e], edges, act);
    expect(clusters.map((x) => x.wallets.length)).toEqual([3, 2]);
    expect(clusters[0].wallets).toEqual([a, b, c].sort());
    expect(clusters[0].links.map((l) => l.kind).sort()).toEqual(["funded-by", "position-fee-payer"]);
    expect(clusters[1].wallets).toEqual([d, e].sort());
    expect(clusters[1].links[0]).toMatchObject({ via: e, viaIsLpWallet: true });
  });

  it("an address that touches one LP wallet only is not a link", () => {
    const [a, b] = [key(), key()];
    const edges = candidateEdges([a, b], [funded(a, key()), funded(b, key())], [created(a, key())]);
    expect(linkingAddresses([a, b], edges)).toEqual([]);
    expect(clusterWallets([a, b], edges, new Map()).clusters).toEqual([]);
  });
});

describe("merged Q", () => {
  // three bins at net price 1.0, 0.99, 0.5; tau = 0.95; five controllers of 10 each in the good bins
  const market = (): PlainMarket => ({
    prices: [1.0, 0.99, 0.5],
    fixed: [0, 0, 0],
    controllers: [
      { id: "A", bins: [0], caps: [10] },
      { id: "B", bins: [0], caps: [10] },
      { id: "C", bins: [1], caps: [10] },
      { id: "D", bins: [1], caps: [10] },
      { id: "E", bins: [0, 1], caps: [5, 5] },
    ],
  });

  it("merging sums capacity per bin and keeps unlinked controllers", () => {
    const m = mergeControllers(market(), [["A", "C"], ["B", "E"]]);
    expect(m.controllers.map((c) => c.id).sort()).toEqual(["A+C", "B+E", "D"]);
    const be = m.controllers.find((c) => c.id === "B+E")!;
    expect(be.bins).toEqual([0, 1]);
    expect(be.caps).toEqual([15, 5]);
    const total = (x: PlainMarket) => x.controllers.reduce((s, c) => s + c.caps.reduce((a, b) => a + b, 0), 0);
    expect(total(m)).toBe(total(market()));
  });

  it("Q falls when the wallets of a coalition are one party, and the engine agrees with the independent curve", () => {
    // sale of 25: depth 50 with everyone; removing any 3 of 10 leaves 20 < 25 -> Q = 3
    const base = quorumOnMarket(market(), 0.95, 25);
    expect(base.Q).toBe(3);
    expect(base.agrees).toBe(true);
    // A, B and C are one party: one withdrawal removes 30 -> Q = 1
    const linked = quorumOnMarket(mergeControllers(market(), [["A", "B", "C"]]), 0.95, 25);
    expect(linked.Q).toBe(1);
    expect(linked.witness).toEqual(["A+B+C"]);
    expect(linked.agrees).toBe(true);
    // merging two wallets: Q = 2 (A+B plus any other)
    expect(quorumOnMarket(mergeControllers(market(), [["A", "B"]]), 0.95, 25).Q).toBe(2);
  });

  it("merging never raises Q", () => {
    for (const groups of [[], [["A", "E"]], [["C", "D"]], [["A", "B", "C", "D", "E"]]]) {
      const qa = quorumOnMarket(market(), 0.95, 25).Q!;
      const ql = quorumOnMarket(mergeControllers(market(), groups), 0.95, 25).Q!;
      expect(ql).toBeLessThanOrEqual(qa);
    }
  });
});

describe("parsed transactions", () => {
  const wallet = key(), funder = key(), dust = key(), payer = key();
  const sys = "11111111111111111111111111111111";
  const tx: ParsedTxLike = {
    transaction: {
      message: {
        accountKeys: [{ pubkey: payer }, { pubkey: wallet }],
        instructions: [
          { program: "system", programId: sys, parsed: { type: "transfer", info: { source: dust, destination: wallet, lamports: 1 } } },
          { programId: "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4" },
        ],
      },
    },
    meta: { err: null, innerInstructions: [{ index: 1, instructions: [{ program: "system", programId: sys, parsed: { type: "createAccount", info: { source: funder, newAccount: wallet, lamports: 2_000_000 } } }] }] },
  };
  it("lists system transfers in execution order with inner ones after their parent", () => {
    const t = solTransfers(tx);
    expect(t.map((x) => [x.from, x.inner])).toEqual([[dust, false], [funder, true]]);
    expect(t[1].outerProgram).toBe("JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4");
  });
  it("skips dust below the rent-exempt minimum and failed transactions; reads the fee payer", () => {
    expect(firstIncomingSol(tx, wallet)?.from).toBe(funder);
    expect(firstIncomingSol(tx, wallet, 1)?.from).toBe(dust);
    expect(firstIncomingSol({ ...tx, meta: { ...tx.meta!, err: { InstructionError: [0, "x"] } } }, wallet)).toBeNull();
    expect(MIN_FUNDING_LAMPORTS).toBe(890_880);
    expect(feePayerOf(tx)).toBe(payer);
  });
});

describe("summary", () => {
  const base = { criticalTotal: 8, criticalTraced: 6, walletsTotal: 60, walletsTraced: 40, clusters: 0, criticalClusters: [] as Array<{ critical: string[]; evidence: string[] }> };
  it("says when nothing links", () => {
    expect(summarize({ ...base, q: 8, qLinked: 8 })).toMatch(/^8 LP wallets could stop this sale; no two of the 8 share a funder or position fee payer among those we could trace \(funders traced for 6 of the 8 critical wallets/);
    expect(summarize({ ...base, q: 8, qLinked: 8, criticalTraced: 1 })).toMatch(/no two of the 8 share a position fee payer\. Funders were traced for only 1 of the 8 critical wallets .* not ruled out/);
  });
  it("says how few independent parties could, when links lower Q", () => {
    const s = summarize({ ...base, q: 8, qLinked: 6, clusters: 1, criticalClusters: [{ critical: ["a", "b", "c"], evidence: ["shared funder 7xKX…9abc (3 wallets)"] }] });
    expect(s).toMatch(/at least 3 of them were funded by the same address, so as few as 6 independent parties could/);
  });
  it("handles Q = 1 and no quorum", () => {
    expect(summarize({ ...base, q: 1, qLinked: 1 })).toMatch(/^One LP wallet could stop this sale on its own/);
    expect(summarize({ ...base, q: null, qLinked: null })).toMatch(/^No set of LP withdrawals/);
  });
});
