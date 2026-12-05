/**
 * Independence check: are the LP wallets an Exit Quorum counts really separate parties?
 *
 * Q counts owner addresses. One operator who splits liquidity across many wallets inflates Q. This
 * module looks for on-chain links between a pool's LP wallets and recomputes Q with linked wallets
 * merged, an entity-level LOWER bound on Q as far as the links go (it can only stay or fall).
 *
 * Evidence, per LP wallet (owner address):
 *  - funder: the source of the first incoming SOL transfer of at least the rent-exempt minimum (system
 *    transfer / createAccount / createAccountWithSeed / transferWithSeed, top-level or inner) in the
 *    wallet's oldest successful transactions (smaller transfers are dust, not funding). The history is paged back from the newest signature, at most a few pages; when the
 *    oldest is not reached the funder is unknown ("history too long").
 *  - position fee payer: the fee payer (first account key) of the oldest successful transaction of each
 *    of the wallet's DLMM position and limit-order accounts, i.e. who paid to create it.
 *  - position operator / fee owner, as recorded in the position account (the engine's "linked" scenario
 *    already merges these; they are listed here too so the evidence is in one place).
 *
 * Hubs are not links. An address that serves many unrelated wallets (exchange hot wallets, faucets,
 * on-ramps, relayers, aggregators, programs) must not merge them. The rule (hubVerdict):
 *  1. a known program or system address (KNOWN_HUBS) is never a link;
 *  2. an off-curve address (a program-derived address: a program moves its funds, not one keyholder)
 *     is never a link;
 *  3. an address whose newest page of signatures is full (≥ HUB_RULE.pageLimit) and spans at most
 *     HUB_RULE.maxSpanDays days is a hub: sustained activity of that order is a service, not a person;
 *  4. an address whose activity could not be read is not used (false negatives over false positives).
 * Exception: a DIRECT link between two LP wallets of the same pool (B funded A, or B paid to create
 * A's position) skips rule 3: a busy trading wallet is not a service, and an exchange or faucet being an
 * LP of the same pool is implausible. Rules 1, 2 and 4 still apply.
 *
 * Every link names its evidence: the shared address and the transaction signatures.
 *
 * Merging: the certificate's bin market (one controller per owner address) is re-partitioned so each
 * cluster of linked wallets is one controller holding the sum of their withdrawable capacity, and the
 * worst-case depth curve and Q are recomputed with the engine (dualCurve), and cross-checked with the
 * engine-free re-derivation (src/verify/independent.ts exactCurve).
 *
 * What this does not do: follow funding more than one hop (A ← X ← F → Y → B is missed), look at
 * token (non-SOL) funding, CEX deposit addresses, timing or behavioural similarity. So "no link found"
 * means no link of these kinds, among the wallets we could trace; it is not proof of independence.
 */
import { PublicKey, type Connection } from "@solana/web3.js";
import { dualCurve, quorumFromCurve, type Market } from "./engine/quorum.js";
import { exactCurve, quorumOf, type PlainMarket } from "./verify/independent.js";

export const INDEPENDENCE_FORMAT = "taildrop-independence/1";

// ---------------------------------------------------------------- hubs

/** Addresses that are never a link: programs and system accounts that move SOL for everyone. */
export const KNOWN_HUBS: Record<string, string> = {
  "11111111111111111111111111111111": "System Program",
  TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA: "SPL Token program",
  TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb: "Token-2022 program",
  ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL: "Associated Token Account program",
  ComputeBudget111111111111111111111111111111: "Compute Budget program",
  So11111111111111111111111111111111111111112: "Wrapped SOL mint",
  JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4: "Jupiter aggregator v6",
  JUP4Fb2cqiRUcaTHdrPC8h2gNsA2ETXiPDD33WcGuJB: "Jupiter aggregator v4",
  LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo: "Meteora DLMM program",
  "Vote111111111111111111111111111111111111111": "Vote program",
  Stake11111111111111111111111111111111111111: "Stake program",
};

/**
 * ≥ 1000 transactions within 90 days (≥ ~11 a day, sustained) is a service. 30 days was too loose: on
 * BTC / SOL an address whose newest 1000 transactions spanned 35 days had sent three LP wallets
 * exchange-withdrawal-shaped amounts (0.009, 0.499, 0.999 SOL) months apart.
 */
export const HUB_RULE = { pageLimit: 1000, maxSpanDays: 90 } as const;

/** What one getSignaturesForAddress(limit = pageLimit) page says about an address's activity. */
export interface Activity {
  address: string;
  /** signatures on the newest page */
  newestPage: number;
  pageLimit: number;
  /** newest minus oldest blockTime on that page, seconds (null when unknown) */
  spanSec: number | null;
}

export interface HubVerdict { linkable: boolean; reason: string }

export function isOffCurve(addr: string): boolean | null {
  try { return !PublicKey.isOnCurve(new PublicKey(addr).toBytes()); } catch { return null; }
}

/** The hub rule (see the header). `direct`: a link between two LP wallets of the same pool (skips the activity test). */
export function hubVerdict(addr: string, activity: Activity | null | undefined, opts: { direct?: boolean; rule?: { pageLimit: number; maxSpanDays: number } } = {}): HubVerdict {
  const rule = opts.rule ?? HUB_RULE;
  if (KNOWN_HUBS[addr]) return { linkable: false, reason: `known hub: ${KNOWN_HUBS[addr]}` };
  const off = isOffCurve(addr);
  if (off === null) return { linkable: false, reason: "not a valid address" };
  if (off) return { linkable: false, reason: "off-curve (program-derived) address: a program moves its funds, not one keyholder" };
  if (opts.direct) return { linkable: true, reason: "direct link between two LP wallets of the pool (activity test not applied)" };
  if (!activity) return { linkable: false, reason: "activity not read: not used as a link" };
  const full = activity.newestPage >= Math.min(rule.pageLimit, activity.pageLimit);
  if (full && activity.spanSec !== null && activity.spanSec <= rule.maxSpanDays * 86_400) {
    const days = activity.spanSec / 86_400;
    return { linkable: false, reason: `hub: ${activity.newestPage} transactions in ${days < 1 ? `${(days * 24).toFixed(1)} hours` : `${days.toFixed(1)} days`} (≥ ${rule.pageLimit} within ${rule.maxSpanDays} days)` };
  }
  if (full && activity.spanSec === null) return { linkable: false, reason: "busy address with unknown time span: not used as a link" };
  return { linkable: true, reason: full ? `busy (${activity.newestPage}+ transactions over ${(activity.spanSec! / 86_400).toFixed(0)} days) but below the hub rate` : `${activity.newestPage} transactions in its whole history` };
}

// ---------------------------------------------------------------- parsed transactions

type KeyLike = string | { toBase58(): string };
const k58 = (k: KeyLike) => (typeof k === "string" ? k : k.toBase58());
interface ParsedIxLike { program?: string; programId: KeyLike; parsed?: any }
/** The parts of a web3.js ParsedTransactionWithMeta read here (structural, so tests need no RPC). */
export interface ParsedTxLike {
  slot?: number;
  blockTime?: number | null;
  transaction: { signatures?: string[]; message: { accountKeys: Array<{ pubkey: KeyLike } | KeyLike>; instructions: ParsedIxLike[] } };
  meta: { err: unknown; innerInstructions?: Array<{ index: number; instructions: ParsedIxLike[] }> | null } | null;
}

export interface SolTransfer { from: string; to: string; lamports: number; kind: string; inner: boolean; outerProgram: string | null }

const SYSTEM = "11111111111111111111111111111111";
function asTransfer(ix: ParsedIxLike): Omit<SolTransfer, "inner" | "outerProgram"> | null {
  if (k58(ix.programId) !== SYSTEM || !ix.parsed || typeof ix.parsed !== "object") return null;
  const { type, info } = ix.parsed as { type?: string; info?: any };
  if (!info) return null;
  switch (type) {
    case "transfer": case "transferWithSeed":
      return { from: info.source, to: info.destination, lamports: Number(info.lamports ?? 0), kind: type };
    case "createAccount": case "createAccountWithSeed":
      return { from: info.source, to: info.newAccount, lamports: Number(info.lamports ?? 0), kind: type };
    default: return null;
  }
}

/** System-program SOL movements in execution order (each top-level instruction, then its inner ones). */
export function solTransfers(tx: ParsedTxLike): SolTransfer[] {
  const out: SolTransfer[] = [];
  const inner = new Map<number, ParsedIxLike[]>();
  for (const g of tx.meta?.innerInstructions ?? []) inner.set(g.index, g.instructions);
  tx.transaction.message.instructions.forEach((ix, i) => {
    const t = asTransfer(ix);
    if (t) out.push({ ...t, inner: false, outerProgram: null });
    for (const sub of inner.get(i) ?? []) {
      const s = asTransfer(sub);
      if (s) out.push({ ...s, inner: true, outerProgram: k58(ix.programId) });
    }
  });
  return out;
}

/**
 * Smallest transfer that counts as funding: the rent-exempt minimum of a data-less system account
 * (890,880 lamports). Anything smaller cannot have created the wallet; it is dust (address poisoning).
 */
export const MIN_FUNDING_LAMPORTS = 890_880;

/** The first incoming SOL transfer (≥ minLamports) to `wallet` from another address in a successful transaction, or null. */
export function firstIncomingSol(tx: ParsedTxLike, wallet: string, minLamports = MIN_FUNDING_LAMPORTS): SolTransfer | null {
  if (tx.meta?.err) return null;
  return solTransfers(tx).find((t) => t.to === wallet && t.from !== wallet && t.lamports >= minLamports) ?? null;
}

export const feePayerOf = (tx: ParsedTxLike): string | null => {
  const k = tx.transaction.message.accountKeys[0];
  if (!k) return null;
  return typeof k === "object" && "pubkey" in k ? k58(k.pubkey) : k58(k as KeyLike);
};

// ---------------------------------------------------------------- traces

export interface FunderTrace {
  wallet: string;
  funder: string | null;
  /** funding transaction */
  signature: string | null;
  lamports: number | null;
  blockTime: number | null;
  via: "top-level" | "inner" | null;
  /** why the funder is unknown (null when found) */
  reason: string | null;
  /** signature pages read */
  pages: number;
}

export interface CreationTrace {
  account: string;
  kind: "position" | "limit-order";
  owner: string;
  feePayer: string | null;
  signature: string | null;
  blockTime: number | null;
  reason: string | null;
}

export interface RecordedHolding { account: string; kind: "position" | "limit-order"; owner: string; operator?: string; feeOwner?: string }

// ---------------------------------------------------------------- links and clusters

export type LinkKind = "funded-by" | "position-fee-payer" | "position-operator" | "position-fee-owner";
/** wallet (an LP owner) is tied to `via` by `kind`; two LP wallets tied to the same `via` (or one tied to the other) are linked. */
export interface Edge { wallet: string; via: string; kind: LinkKind; signature: string | null; account?: string }

export class UnionFind {
  private parent = new Map<string, string>();
  find(x: string): string {
    if (!this.parent.has(x)) { this.parent.set(x, x); return x; }
    let root = x;
    while (this.parent.get(root) !== root) root = this.parent.get(root)!;
    while (x !== root) { const next: string = this.parent.get(x)!; this.parent.set(x, root); x = next; }
    return root;
  }
  union(a: string, b: string) {
    const ra = this.find(a), rb = this.find(b);
    if (ra === rb) return;
    if (ra < rb) this.parent.set(rb, ra); else this.parent.set(ra, rb);
  }
}

/** The candidate edges of one pool, before the hub rule. */
export function candidateEdges(lpWallets: string[], funders: FunderTrace[], creations: CreationTrace[], holdings: RecordedHolding[] = []): Edge[] {
  const lp = new Set(lpWallets);
  const out: Edge[] = [];
  for (const f of funders) if (lp.has(f.wallet) && f.funder && f.funder !== f.wallet) out.push({ wallet: f.wallet, via: f.funder, kind: "funded-by", signature: f.signature });
  for (const c of creations) if (lp.has(c.owner) && c.feePayer && c.feePayer !== c.owner) out.push({ wallet: c.owner, via: c.feePayer, kind: "position-fee-payer", signature: c.signature, account: c.account });
  for (const h of holdings) {
    if (!lp.has(h.owner)) continue;
    if (h.operator && h.operator !== SYSTEM && h.operator !== h.owner) out.push({ wallet: h.owner, via: h.operator, kind: "position-operator", signature: null, account: h.account });
    if (h.feeOwner && h.feeOwner !== SYSTEM && h.feeOwner !== h.owner) out.push({ wallet: h.owner, via: h.feeOwner, kind: "position-fee-owner", signature: null, account: h.account });
  }
  return out;
}

/**
 * Addresses that would connect two LP wallets if they are not hubs: a `via` shared by ≥ 2 distinct LP
 * wallets, or a `via` that is itself an LP wallet. Only these need an activity read.
 */
export function linkingAddresses(lpWallets: string[], edges: Edge[]): string[] {
  const lp = new Set(lpWallets);
  const by = new Map<string, Set<string>>();
  for (const e of edges) { if (!by.has(e.via)) by.set(e.via, new Set()); by.get(e.via)!.add(e.wallet); }
  return [...by].filter(([via, ws]) => ws.size >= 2 || lp.has(via)).map(([via]) => via).sort();
}

export interface ClusterLink { kind: LinkKind; via: string; viaIsLpWallet: boolean; wallets: string[]; evidence: Array<{ wallet: string; signature: string | null; account?: string }>; hub: string }
export interface Cluster { id: number; wallets: string[]; links: ClusterLink[] }
export interface ExcludedHub { via: string; wallets: string[]; kinds: LinkKind[]; reason: string }

/**
 * Union-find over the edges that pass the hub rule. Returns clusters of ≥ 2 LP wallets with the links
 * that join them (each naming its shared address and signatures), and the would-be links the hub rule
 * dropped.
 */
export function clusterWallets(lpWallets: string[], edges: Edge[], activity: Map<string, Activity | null>, rule = HUB_RULE): { clusters: Cluster[]; excluded: ExcludedHub[]; verdicts: Map<string, HubVerdict> } {
  const lp = new Set(lpWallets);
  const byVia = new Map<string, Edge[]>();
  for (const e of edges) if (lp.has(e.wallet)) { if (!byVia.has(e.via)) byVia.set(e.via, []); byVia.get(e.via)!.push(e); }
  const uf = new UnionFind();
  for (const w of lpWallets) uf.find(w);
  const verdicts = new Map<string, HubVerdict>();
  const excluded: ExcludedHub[] = [];
  const used: ClusterLink[] = [];
  for (const [via, es] of [...byVia].sort((a, b) => a[0].localeCompare(b[0]))) {
    const wallets = [...new Set(es.map((e) => e.wallet))].sort();
    const viaIsLp = lp.has(via);
    if (wallets.length < 2 && !viaIsLp) continue; // touches one LP wallet only: no link
    const v = hubVerdict(via, activity.get(via), { direct: viaIsLp, rule });
    verdicts.set(via, v);
    const kinds = [...new Set(es.map((e) => e.kind))];
    if (!v.linkable) { excluded.push({ via, wallets, kinds, reason: v.reason }); continue; }
    for (const w of wallets) { uf.union(w, wallets[0]); if (viaIsLp) uf.union(w, via); }
    for (const kind of kinds) {
      const ek = es.filter((e) => e.kind === kind);
      used.push({ kind, via, viaIsLpWallet: viaIsLp, wallets: [...new Set(ek.map((e) => e.wallet))].sort(), evidence: ek.map((e) => ({ wallet: e.wallet, signature: e.signature, ...(e.account ? { account: e.account } : {}) })), hub: v.reason });
    }
  }
  const groups = new Map<string, string[]>();
  for (const w of lpWallets) { const r = uf.find(w); if (!groups.has(r)) groups.set(r, []); groups.get(r)!.push(w); }
  const clusters = [...groups.values()].filter((g) => g.length >= 2).map((g) => g.sort())
    .sort((a, b) => b.length - a.length || a[0].localeCompare(b[0]))
    .map((wallets, id) => {
      const set = new Set(wallets);
      return { id, wallets, links: used.filter((l) => l.wallets.some((w) => set.has(w)) || set.has(l.via)) };
    });
  return { clusters, excluded, verdicts };
}

// ---------------------------------------------------------------- merged market and Q

/** Merge the controllers of each group (by id) into one controller with the summed capacity per bin. */
export function mergeControllers(m: PlainMarket, groups: string[][]): PlainMarket {
  const groupOf = new Map<string, number>();
  groups.forEach((g, gi) => g.forEach((id) => groupOf.set(id, gi)));
  const merged = new Map<number, { ids: string[]; caps: Map<number, number> }>();
  const out: PlainMarket["controllers"] = [];
  const slot = new Map<number, number>(); // group -> index in out
  for (const c of m.controllers) {
    const gi = groupOf.get(c.id);
    if (gi === undefined) { out.push({ id: c.id, bins: [...c.bins], caps: [...c.caps] }); continue; }
    if (!merged.has(gi)) { merged.set(gi, { ids: [], caps: new Map() }); slot.set(gi, out.length); out.push({ id: "", bins: [], caps: [] }); }
    const g = merged.get(gi)!;
    g.ids.push(c.id);
    c.bins.forEach((j, t) => g.caps.set(j, (g.caps.get(j) ?? 0) + c.caps[t]));
  }
  for (const [gi, g] of merged) {
    const bins = [...g.caps.keys()].sort((a, b) => a - b);
    out[slot.get(gi)!] = { id: g.ids.join("+"), bins, caps: bins.map((j) => g.caps.get(j)!) };
  }
  return { prices: [...m.prices], fixed: [...m.fixed], controllers: out };
}

const toEngine = (m: PlainMarket): Market => ({
  prices: Float64Array.from(m.prices),
  fixed: Float64Array.from(m.fixed),
  controllers: m.controllers.map((c) => ({ id: c.id, alloc: { bins: Int32Array.from(c.bins), caps: Float64Array.from(c.caps) } })),
});

export interface QuorumOnMarket { Q: number | null; worstDepth: number[]; witness: string[]; controllers: number; independentQ: number | null; agrees: boolean }

/** Worst-case depth and Q of a plain market with the engine, cross-checked with the engine-free curve. */
export function quorumOnMarket(m: PlainMarket, tau: number, q: number): QuorumOnMarket {
  const d = dualCurve(toEngine(m), tau);
  const Q = quorumFromCurve(d.worstDepth, q);
  const ind = exactCurve(m, tau);
  const independentQ = quorumOf(ind.R, q);
  return {
    Q, worstDepth: Array.from(d.worstDepth), witness: Q !== null && Q >= 1 ? d.coalitions[Q].map((i) => m.controllers[i].id) : [],
    controllers: m.controllers.length, independentQ, agrees: independentQ === Q,
  };
}

// ---------------------------------------------------------------- the per-pool result

export interface PoolIndependence {
  pool: string;
  name: string | null;
  /** address-level Q (certificate) */
  q: number | null;
  /** Q with linked wallets merged (entity-level lower bound as far as the links go) */
  qLinked: number | null;
  walletsTotal: number;
  /** LP wallets whose funder was found */
  walletsTraced: number;
  criticalTotal: number;
  criticalTraced: number;
  /** positions of critical wallets whose creation fee payer is unknown */
  criticalPositionsUntraced: number;
  positionsTotal: number;
  positionsTraced: number;
  /** clusters that contain a critical wallet (the witness at k = Q, or a wallet in every failing coalition) */
  criticalClusters: Array<{ wallets: string[]; critical: string[]; evidence: string[] }>;
  clusters: number;
  summary: string;
}

const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;
export const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;

/** One evidence line per link, e.g. "shared funder 7xKX…9abc (funding txs 5g…, 3h…)". */
export function describeLink(l: ClusterLink): string {
  const sigs = l.evidence.map((e) => e.signature).filter((s): s is string => !!s);
  const what = l.kind === "funded-by" ? (l.viaIsLpWallet ? `funded by LP wallet ${short(l.via)}` : `shared funder ${short(l.via)}`)
    : l.kind === "position-fee-payer" ? (l.viaIsLpWallet ? `positions created and paid for by LP wallet ${short(l.via)}` : `shared position fee payer ${short(l.via)}`)
    : l.kind === "position-operator" ? `shared position operator ${short(l.via)}` : `shared position fee owner ${short(l.via)}`;
  return `${what} (${plural(l.wallets.length, "wallet")}${sigs.length ? `; tx ${sigs.slice(0, 3).map((s) => s.slice(0, 8) + "…").join(", ")}${sigs.length > 3 ? ` +${sigs.length - 3}` : ""}` : ""})`;
}

/** The plain-English one-liner. */
export function summarize(r: { q: number | null; qLinked: number | null; criticalTotal: number; criticalTraced: number; criticalPositionsUntraced?: number; walletsTotal: number; walletsTraced: number; criticalClusters: Array<{ critical: string[]; evidence: string[] }>; clusters: number }): string {
  const { q, qLinked } = r;
  const traced = `${r.walletsTraced} of ${r.walletsTotal} LP wallets' funders traced`;
  if (q === null) return `No set of LP withdrawals can stop this sale, so linked wallets cannot change the answer (${traced}).`;
  if (q === 0) return `The pool cannot take this sale even with every LP present (${traced}).`;
  const kinds = (ev: string[]) => ev.some((e) => e.includes("funder") || e.includes("funded")) ? "funded by the same address" : "tied by the same position fee payer";
  if (q === 1) {
    const extra = r.clusters ? ` Elsewhere in the pool, ${plural(r.clusters, "group")} of linked wallets ${r.clusters === 1 ? "was" : "were"} found.` : "";
    return `One LP wallet could stop this sale on its own, so merging linked wallets cannot lower the count (${traced}).${extra}`;
  }
  const lead = `${q} LP wallets could stop this sale`;
  if (qLinked !== null && qLinked < q) {
    const big = r.criticalClusters.reduce((a, c) => (c.critical.length > a.critical.length ? c : a), r.criticalClusters[0] ?? { critical: [], evidence: [] });
    const why = big.critical.length >= 2 ? `at least ${big.critical.length} of them were ${kinds(big.evidence)}` : `merging wallets that are linked on chain makes larger parties`;
    return `${lead}; ${why}, so as few as ${qLinked} independent part${qLinked === 1 ? "y" : "ies"} could (${traced}).`;
  }
  const linkedCrit = r.criticalClusters.filter((c) => c.critical.length >= 2);
  if (linkedCrit.length) return `${lead}; ${linkedCrit.map((c) => c.critical.length).join(" and ")} of them are linked on chain, but merging them still needs ${qLinked} parties (${traced}).`;
  const feePayers = (r.criticalPositionsUntraced ?? 0) === 0 ? "position fee payer" : "position fee payer among the positions we could trace";
  if (r.criticalTraced >= 2) {
    const tracedNote = r.criticalTraced === r.criticalTotal ? `all ${r.criticalTotal} critical wallets' funders traced` : `funders traced for ${r.criticalTraced} of the ${r.criticalTotal} critical wallets`;
    return `${lead}; no two of the ${q} share a funder or ${feePayers} among those we could trace (${tracedNote}; ${traced}).`;
  }
  return `${lead}; no two of the ${q} share a ${feePayers}. Funders were traced for only ${r.criticalTraced} of the ${r.criticalTotal} critical wallets (the rest have long histories), so shared funding is not ruled out (${traced}).`;
}

// ---------------------------------------------------------------- RPC helpers

export interface SigInfo { signature: string; slot: number; err: unknown; blockTime: number | null }

/** Page back from the newest signature; `complete` when the oldest was reached within maxPages. */
export async function signatureHistory(conn: Connection, address: string, opts: { pageLimit?: number; maxPages?: number } = {}): Promise<{ sigs: SigInfo[]; complete: boolean; pages: number }> {
  const limit = opts.pageLimit ?? 1000, maxPages = opts.maxPages ?? 5;
  const pk = new PublicKey(address);
  let before: string | undefined;
  const sigs: SigInfo[] = [];
  for (let page = 1; page <= maxPages; page++) {
    const got = await conn.getSignaturesForAddress(pk, { limit, before });
    sigs.push(...got.map((s) => ({ signature: s.signature, slot: s.slot, err: s.err, blockTime: s.blockTime ?? null })));
    if (got.length < limit) return { sigs, complete: true, pages: page };
    before = got[got.length - 1].signature;
  }
  return { sigs, complete: false, pages: maxPages };
}

/** The newest page of an address's signatures: how busy it is (one call). */
export async function readActivity(conn: Connection, address: string, pageLimit: number = HUB_RULE.pageLimit): Promise<Activity> {
  const got = await conn.getSignaturesForAddress(new PublicKey(address), { limit: pageLimit });
  const times = got.map((s) => s.blockTime).filter((t): t is number => typeof t === "number");
  return { address, newestPage: got.length, pageLimit, spanSec: times.length >= 2 ? Math.max(...times) - Math.min(...times) : got.length <= 1 ? 0 : null };
}

/**
 * getTransaction (jsonParsed) accepting version-1 transactions. web3.js 1.x refuses any version above 0
 * ("Transaction version (1) is not supported by the requesting client"), so this sends the JSON-RPC
 * request itself through the connection's own (throttled) transport and reads the parsed JSON
 * structurally (ParsedTxLike).
 */
async function getTx(conn: Connection, sig: string): Promise<ParsedTxLike | null> {
  const res: any = await (conn as any)._rpcRequest("getTransaction", [sig, { encoding: "jsonParsed", maxSupportedTransactionVersion: 1, commitment: "confirmed" }]);
  if (res?.error) throw new Error(`getTransaction: ${res.error.message ?? JSON.stringify(res.error)}`);
  return (res?.result ?? null) as ParsedTxLike | null;
}

/** Funder: the first incoming SOL transfer among the wallet's oldest `scan` successful transactions. */
export async function traceFunder(conn: Connection, wallet: string, opts: { maxPages?: number; scan?: number } = {}): Promise<FunderTrace> {
  const h = await signatureHistory(conn, wallet, { maxPages: opts.maxPages ?? 5 });
  const base = { wallet, funder: null, signature: null, lamports: null, blockTime: null, via: null, pages: h.pages } as const;
  if (!h.complete) return { ...base, reason: `history too long (more than ${h.pages * 1000} transactions)` };
  const oldest = h.sigs.filter((s) => !s.err).reverse().slice(0, opts.scan ?? 3);
  if (!oldest.length) return { ...base, reason: "no successful transactions" };
  for (const s of oldest) {
    const tx = await getTx(conn, s.signature);
    if (!tx) continue;
    const t = firstIncomingSol(tx, wallet);
    if (t) return { wallet, funder: t.from, signature: s.signature, lamports: t.lamports, blockTime: tx.blockTime ?? s.blockTime, via: t.inner ? "inner" : "top-level", reason: null, pages: h.pages };
  }
  return { ...base, reason: `no incoming SOL transfer in its oldest ${oldest.length} transaction${oldest.length === 1 ? "" : "s"}` };
}

/** Who paid to create a position / limit-order account: the fee payer of its oldest successful transaction. */
export async function traceCreation(conn: Connection, h: RecordedHolding, opts: { maxPages?: number } = {}): Promise<CreationTrace> {
  const base = { account: h.account, kind: h.kind, owner: h.owner, feePayer: null, signature: null, blockTime: null };
  const hist = await signatureHistory(conn, h.account, { maxPages: opts.maxPages ?? 2 });
  if (!hist.complete) return { ...base, reason: "account history too long" };
  const oldest = hist.sigs.filter((s) => !s.err).at(-1);
  if (!oldest) return { ...base, reason: "no successful transactions" };
  const tx = await getTx(conn, oldest.signature);
  if (!tx) return { ...base, reason: "creation transaction not returned" };
  return { ...base, feePayer: feePayerOf(tx), signature: oldest.signature, blockTime: tx.blockTime ?? oldest.blockTime, reason: null };
}
