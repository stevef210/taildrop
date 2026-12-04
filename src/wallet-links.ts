/**
 * Wallet links: for the wallets a pool's exit depends on (Exit Anatomy's common wallets), what else
 * we can see about each one.
 *
 * - **Here, read by read:** whether the wallet held liquidity in each kept read of this pool (the
 *   committed baselines and the server's own history), with how many positions and bins, and
 *   whether its positions changed since the previous read. This says when it arrived, as far as our
 *   reads go: "first seen" means first seen *by us*, not when it first deposited.
 * - **Elsewhere, now:** every other Meteora DLMM pool it holds a position or limit order in, read
 *   from Solana (one getProgramAccounts call per wallet, src/data/meteora.ts walletDlmmAccounts).
 *   This lists where it is, not how much: sizing each would mean reading each pool.
 * - **In the Nexus study:** the pools where withdrawing the wallet alone removed the largest share of
 *   the 5% depth (`reports/nexus-owners.json`: 189 pools, one read, every owner at ≥ 1% somewhere).
 * - **Account kind:** a plain system account (a wallet) or an account owned by a program (a vault or
 *   strategy that may act for many depositors).
 *
 * The same address in several pools means one decision could move several exits at once. Whether
 * one party controls the address is not established here.
 */
import fs from "node:fs";
/** the parts of a pool snapshot (src/data/meteora.ts PoolSnapshot) these functions read; structural, so the web app can import the types */
export interface HoldingsSnapshot {
  positions: Array<{ address: string; owner: string; lowerBinId: number; shares: bigint[] }>;
  limitOrders: Array<{ address: string; owner: string; bins: Array<{ binId: number; amount: bigint }> }>;
}

export const WALLET_LINKS_FORMAT = "taildrop-wallet-links/1";
export const MAX_LINK_WALLETS = 8;
const SYSTEM_PROGRAM = "11111111111111111111111111111111";

/** One kept read of the pool, as far as one wallet is concerned. */
export interface WalletInRead {
  at: string;
  source: "baseline" | "history" | "current" | "recording";
  slot: number | null;
  present: boolean;
  /** null when the read keeps no positions (a recording keeps its certificate's market only) */
  positions: number | null;
  limitOrders: number | null;
  /** lowest and highest bin with shares, or null */
  bins: [number, number] | null;
  /** positions differ from the previous read that has positions (null: no earlier read to compare) */
  changed: boolean | null;
}
export interface OtherPool { pool: string; name: string | null; positions: number; limitOrders: number }
export interface NexusEntry { poolsTouched: number; poolsAbove25: number; poolsAbove50: number; programOwned: boolean; largest: Array<{ pool: string; name: string; share: number }> }
export interface WalletLink {
  id: string;
  /** "wallet": an on-curve address owned by the system program; "program": off-curve (program-derived) or owned by another program (vault, strategy); null: unknown */
  account: { kind: "wallet" | "program" | "none"; owner: string | null } | null;
  here: WalletInRead[];
  /** first kept read the wallet is present in, or null */
  firstSeen: string | null;
  /** other DLMM pools it holds positions or limit orders in now (most positions first); null when not read */
  elsewhere: { at: string; slot: number; pools: OtherPool[] } | null;
  nexus: NexusEntry | null;
}
export interface WalletLinks {
  format: typeof WALLET_LINKS_FORMAT;
  pool: string;
  source: "live" | "recorded";
  computedAt: string;
  wallets: WalletLink[];
  /** complete: every owner at or above minShare is listed, so a missing wallet removes less than that everywhere */
  nexusStudy: { at: string | null; pools: number | null; listed: number; minShare: number | null; complete: boolean } | null;
  notes: string[];
}

export const LINK_NOTES = [
  "First seen means first seen in the reads this server keeps of the pool, not when the wallet first deposited.",
  "Other pools are listed from the wallet's Meteora DLMM positions and limit orders now; how much it holds in each is not read.",
  "One address in several pools means one decision could move several exits at once. Whether one party controls it is not established: an address can be a program's vault acting for many depositors.",
];

/** A wallet's footprint in one snapshot: positions with shares, limit orders, bin range, and a fingerprint to compare reads. */
export function footprint(snap: HoldingsSnapshot, wallet: string) {
  const ps = snap.positions.filter((p) => p.owner === wallet);
  const los = snap.limitOrders.filter((l) => l.owner === wallet);
  let lo = Infinity, hi = -Infinity;
  const withShares = ps.filter((p) => p.shares.some((s) => s > 0n));
  for (const p of withShares) p.shares.forEach((s, i) => { if (s > 0n) { lo = Math.min(lo, p.lowerBinId + i); hi = Math.max(hi, p.lowerBinId + i); } });
  for (const l of los) for (const b of l.bins) if (b.amount > 0n) { lo = Math.min(lo, b.binId); hi = Math.max(hi, b.binId); }
  const key = [
    ...ps.map((p) => `${p.address}:${p.lowerBinId}:${p.shares.join(",")}`).sort(),
    ...los.map((l) => `${l.address}:${l.bins.map((b) => `${b.binId}=${b.amount}`).join(",")}`).sort(),
  ].join("|");
  return { positions: withShares.length, limitOrders: los.length, bins: Number.isFinite(lo) ? ([lo, hi] as [number, number]) : null, key };
}

/** The wallet across kept reads, oldest first; a read with only a present flag (a recording) carries no positions. */
export function presence(reads: Array<{ at: string; source: WalletInRead["source"]; slot: number | null; snap?: HoldingsSnapshot; holders?: Set<string> }>, wallet: string): WalletInRead[] {
  let prevKey: string | null = null;
  return reads.map((r) => {
    if (!r.snap) {
      return { at: r.at, source: r.source, slot: r.slot, present: !!r.holders?.has(wallet), positions: null, limitOrders: null, bins: null, changed: null };
    }
    const f = footprint(r.snap, wallet);
    const present = f.positions + f.limitOrders > 0;
    const changed = prevKey === null ? null : f.key !== prevKey;
    prevKey = f.key;
    return { at: r.at, source: r.source, slot: r.slot, present, positions: f.positions, limitOrders: f.limitOrders, bins: f.bins, changed };
  });
}

/** Other pools from a wallet's DLMM accounts, without this pool, most positions first. */
export function otherPools(accounts: Array<{ pool: string; kind: "position" | "limit-order" }>, thisPool: string, names: Map<string, string>): OtherPool[] {
  const by = new Map<string, OtherPool>();
  for (const a of accounts) {
    if (a.pool === thisPool) continue;
    const o = by.get(a.pool) ?? { pool: a.pool, name: names.get(a.pool) ?? null, positions: 0, limitOrders: 0 };
    if (a.kind === "position") o.positions++; else o.limitOrders++;
    by.set(a.pool, o);
  }
  return [...by.values()].sort((a, b) => b.positions + b.limitOrders - (a.positions + a.limitOrders) || a.pool.localeCompare(b.pool));
}

/**
 * A plain wallet is an on-curve address (it has a private key) whose account the system program owns.
 * An off-curve address is program-derived (a PDA): only a program can sign for it, even when the
 * system program owns its account. `onCurve` undefined = not checked.
 */
export const accountKind = (owner: string | null | undefined, onCurve?: boolean): WalletLink["account"] =>
  owner === undefined && onCurve === undefined ? null
    : onCurve === false ? { kind: "program", owner: owner ?? null }
    : owner === undefined ? null
    : owner === null ? { kind: "none", owner: null }
    : { kind: owner === SYSTEM_PROGRAM ? "wallet" : "program", owner };

/**
 * The Nexus study's owners, keyed by address: the full index (reports/nexus-owners.json, every owner
 * that removes ≥ minShare of some pool's depth) when present, else the top shared owners in
 * reports/nexus.json. Empty when neither exists.
 */
export function loadNexus(files = ["reports/nexus-owners.json", "reports/nexus.json"]): { at: string | null; pools: number | null; minShare: number | null; complete: boolean; byOwner: Map<string, NexusEntry> } {
  for (const file of files) {
    if (!fs.existsSync(file)) continue;
    try {
      const n = JSON.parse(fs.readFileSync(file, "utf8"));
      const list = Array.isArray(n.index) ? n.index : Array.isArray(n.top) ? n.top : null;
      if (!list) continue;
      const byOwner = new Map<string, NexusEntry>();
      for (const o of list) {
        byOwner.set(o.owner, {
          poolsTouched: o.poolsTouched, poolsAbove25: o.poolsAbove25, poolsAbove50: o.poolsAbove50, programOwned: !!o.programOwned,
          largest: (o.pools ?? []).slice(0, 3).map((p: any) => ({ pool: p.address, name: p.name, share: p.share })),
        });
      }
      return { at: n.generatedAt ?? null, pools: typeof n.pools === "number" ? n.pools : null, minShare: typeof n.minShare === "number" ? n.minShare : null, complete: Array.isArray(n.index), byOwner };
    } catch { /* try the next file */ }
  }
  return { at: null, pools: null, minShare: null, complete: false, byOwner: new Map() };
}

export const firstSeen = (here: WalletInRead[]) => here.find((r) => r.present)?.at ?? null;
