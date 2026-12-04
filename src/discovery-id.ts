/**
 * Discovery links. Two kinds, deliberately different:
 *
 *   permanent  #/discoveries/<symbol>-<pool8>/<slot>/<scenario8>/<kind>/<digest8>
 *              Content-addressed: the pool (first 8 characters of its address), the snapshot slot, a hash of
 *              the scenario (sale, tolerance, basis, reference, side), the claim kind and the first 8 hex of the
 *              Exit Certificate's sha256. It resolves only to that exact evidence; if the recording was replaced
 *              it resolves to nothing, and the page says so instead of showing other numbers.
 *   latest     #/discoveries/latest/<recording dir>/<kind>
 *              Follows whatever recording of that pool is committed now. The older two-part form
 *              #/discoveries/<recording dir>/<kind> is read as a latest link: it never pinned the evidence.
 *
 * Pure and dependency-free, so the web app parses links with the same code the server uses.
 */

export interface PermanentParts { slug: string; poolPrefix: string; slot: number; scenario: string; kind: string; digest: string }

export type DiscoveryRef =
  | { type: "permanent"; id: string; parts: PermanentParts }
  | { type: "latest"; latestId: string; dir: string; kind: string }
  | { type: "invalid"; path: string };

const slugOf = (symbol: string) => symbol.toLowerCase().replace(/[^a-z0-9]+/g, "") || "pool";

export function permanentId(p: { symbol: string; pool: string; slot: number; scenarioHash: string; kind: string; digest: string }): string {
  return `${slugOf(p.symbol)}-${p.pool.slice(0, 8)}/${p.slot}/${p.scenarioHash.slice(0, 8)}/${p.kind}/${p.digest.slice(0, 8)}`;
}

export const latestId = (dir: string, kind: string) => `${dir}/${kind}`;

/** The path after `#/discoveries/` (or `/api/discoveries/`), as a permanent or latest reference. */
export function parseDiscoveryPath(path: string): DiscoveryRef {
  const s = path.split(/[?#]/)[0].split("/").filter(Boolean).map((x) => { try { return decodeURIComponent(x); } catch { return x; } });
  if (s.length === 3 && s[0] === "latest") return { type: "latest", latestId: latestId(s[1], s[2]), dir: s[1], kind: s[2] };
  if (s.length === 2) return { type: "latest", latestId: latestId(s[0], s[1]), dir: s[0], kind: s[1] };
  if (s.length === 5 && /^\d+$/.test(s[1]) && /^[0-9a-f]{8}$/.test(s[2]) && /^[0-9a-f]{8}$/.test(s[4])) {
    const dash = s[0].lastIndexOf("-");
    if (dash > 0) return { type: "permanent", id: s.join("/"), parts: { slug: s[0].slice(0, dash), poolPrefix: s[0].slice(dash + 1), slot: Number(s[1]), scenario: s[2], kind: s[3], digest: s[4] } };
  }
  return { type: "invalid", path };
}

/**
 * Resolve a reference against the discoveries of this build. A permanent reference matches only the same id
 * (same pool, slot, scenario, kind and certificate); when it is gone, `current` is the latest discovery of the
 * same kind for the same pool, if any, so the page can offer it as a different read.
 */
export function resolveDiscovery<D extends { id: string; latestId: string; pool: string; kind: string }>(list: D[], ref: DiscoveryRef): { found: D | null; current: D | null } {
  if (ref.type === "invalid") return { found: null, current: null };
  if (ref.type === "latest") return { found: list.find((d) => d.latestId === ref.latestId) ?? null, current: null };
  const found = list.find((d) => d.id === ref.id) ?? null;
  return { found, current: found ? null : list.find((d) => d.pool.startsWith(ref.parts.poolPrefix) && d.kind === ref.parts.kind) ?? null };
}
