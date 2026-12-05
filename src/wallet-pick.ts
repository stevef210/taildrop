/**
 * Which wallets of an Exit Anatomy to link (src/wallet-links.ts): the wallets in every failing
 * coalition at Q; when no wallet is in all of them, the ones in the most. Pure, shared by the page
 * and by scripts/record-wallet-links.ts, so a recording links the same wallets the page asks for.
 */
export interface PickLevel { k: number; common: Array<{ id: string }> | null; participants: Array<{ id: string; share: number }> | null }
export function linkWallets(an: { quorum: { Q: number | null }; census: { levels: PickLevel[] } | null }, max = 5): string[] {
  const Q = an.quorum.Q;
  const l = Q ? an.census?.levels.find((x) => x.k === Q) : undefined;
  if (!l) return [];
  if (l.common?.length) return l.common.slice(0, max).map((w) => w.id);
  return [...(l.participants ?? [])].sort((a, b) => b.share - a.share).slice(0, max).map((w) => w.id);
}
