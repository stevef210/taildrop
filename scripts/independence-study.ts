/**
 * Independence study: on the recorded demo pools (examples/<dir>), look for on-chain links between the
 * LP wallets the Exit Quorum counts, and recompute Q with linked wallets merged (src/independence.ts).
 *
 *   npx tsx scripts/independence-study.ts [dir ...] [--fresh] [--no-anatomy]
 *
 * The LP wallets, their positions and the bin market come from the recording (certificate.json), so Q
 * and the merged Q are computed offline; only the link evidence (funders, position fee payers, hub
 * activity) is read from Solana RPC (RPC_URL in .env, through the throttled client src/data/rpc.ts).
 * RPC answers are cached in cache/independence/rpc.json (gitignored) so a rerun costs nothing; --fresh
 * ignores the cache.
 *
 * Writes reports/independence.json and reports/independence.md.
 */
import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { createConnection } from "../src/data/rpc.js";
import { anatomyFromCertificate } from "../src/anatomy.js";
import {
  INDEPENDENCE_FORMAT, HUB_RULE, MIN_FUNDING_LAMPORTS, KNOWN_HUBS, candidateEdges, linkingAddresses, clusterWallets, mergeControllers, quorumOnMarket,
  describeLink, summarize, short, traceFunder, traceCreation, readActivity,
  type Activity, type CreationTrace, type FunderTrace, type RecordedHolding, type PoolIndependence,
} from "../src/independence.js";

const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith("--")));
const only = args.filter((a) => !a.startsWith("--"));
const RPC_URL = process.env.RPC_URL ?? "https://api.mainnet-beta.solana.com";
const { conn, stats } = createConnection(RPC_URL);
/** never let an endpoint or key reach a log or a report */
const scrub = (s: string) => s.split(RPC_URL).join("<rpc>").replace(/api[-_]?key=[^&\s"']+/gi, "api-key=<redacted>");

// ---------------------------------------------------------------- cache
const CACHE_FILE = path.join("cache", "independence", "rpc.json");
interface Cache { funders: Record<string, FunderTrace>; creations: Record<string, CreationTrace>; activity: Record<string, Activity> }
const cache: Cache = !flags.has("--fresh") && fs.existsSync(CACHE_FILE) ? JSON.parse(fs.readFileSync(CACHE_FILE, "utf8")) : { funders: {}, creations: {}, activity: {} };
const saveCache = () => { fs.mkdirSync(path.dirname(CACHE_FILE), { recursive: true }); fs.writeFileSync(CACHE_FILE, JSON.stringify(cache)); };

async function mapLimit<T, R>(items: T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (next < items.length) { const i = next++; out[i] = await fn(items[i]); } }));
  return out;
}

async function funderOf(w: string): Promise<FunderTrace> {
  const hit = cache.funders[w];
  if (hit && !(hit.lamports !== null && hit.lamports < MIN_FUNDING_LAMPORTS)) return hit;
  try { const t = await traceFunder(conn, w); cache.funders[w] = t; return t; }
  catch (e) { return { wallet: w, funder: null, signature: null, lamports: null, blockTime: null, via: null, pages: 0, reason: `rpc error: ${scrub(String((e as Error).message ?? e)).slice(0, 160)}` }; }
}
async function creationOf(h: RecordedHolding): Promise<CreationTrace> {
  if (cache.creations[h.account]) return cache.creations[h.account];
  try { const t = await traceCreation(conn, h); cache.creations[h.account] = t; return t; }
  catch (e) { return { account: h.account, kind: h.kind, owner: h.owner, feePayer: null, signature: null, blockTime: null, reason: `rpc error: ${scrub(String((e as Error).message ?? e)).slice(0, 160)}` }; }
}
async function activityOf(a: string): Promise<Activity | null> {
  if (cache.activity[a]) return cache.activity[a];
  try { const t = await readActivity(conn, a); cache.activity[a] = t; return t; } catch { return null; }
}

// ---------------------------------------------------------------- per pool
const pools: Array<PoolIndependence & Record<string, unknown>> = [];
const md: string[] = [];
const started = Date.now();

for (const dir of fs.readdirSync("examples").sort()) {
  if (only.length && !only.includes(dir)) continue;
  const mf = path.join("examples", dir, "manifest.json"), cf = path.join("examples", dir, "certificate.json");
  if (!fs.existsSync(mf) || !fs.existsSync(cf)) continue;
  const m = JSON.parse(fs.readFileSync(mf, "utf8")), cert = JSON.parse(fs.readFileSync(cf, "utf8"));
  const market = cert.market as { prices: number[]; fixed: number[]; controllers: Array<{ id: string; bins: number[]; caps: number[] }> };
  const tau: number = cert.claim.tau, q: number = cert.claim.saleSize;
  const lpWallets: string[] = market.controllers.map((c) => c.id);
  const lp = new Set(lpWallets);
  const snap = cert.snapshot.snapshot;
  const holdings: RecordedHolding[] = [
    ...snap.positions.filter((p: any) => lp.has(p.owner)).map((p: any) => ({ account: p.address, kind: "position" as const, owner: p.owner, operator: p.operator, feeOwner: p.feeOwner })),
    ...snap.limitOrders.filter((l: any) => lp.has(l.owner)).map((l: any) => ({ account: l.address, kind: "limit-order" as const, owner: l.owner })),
  ];

  // address-level Q (must match the certificate) and the critical wallets
  const base = quorumOnMarket(market, tau, q);
  if (base.Q !== cert.claim.quorum) throw new Error(`${dir}: recomputed Q ${base.Q} differs from the certificate's ${cert.claim.quorum}`);
  const witness: string[] = (cert.claim.witness ?? []).map((w: { id: string }) => w.id);
  let common: string[] | null = null, commonNote = "not computed";
  if (!flags.has("--no-anatomy") && base.Q !== null && base.Q >= 1) {
    try {
      const an = anatomyFromCertificate(cert, { maxMs: 20_000 });
      const lvl = an.census?.levels.find((l: { k: number }) => l.k === base.Q);
      common = lvl?.common ? lvl.common.map((w: { id: string }) => w.id) : null;
      commonNote = common ? `wallets in every failing coalition at k = ${base.Q} (${lvl?.commonSource})` : "not resolved within the anatomy budget";
    } catch (e) { commonNote = `anatomy failed: ${String((e as Error).message ?? e).slice(0, 100)}`; }
  }
  const critical = [...new Set([...witness, ...(common ?? [])])];

  // link evidence
  const t0 = stats.requests;
  const funders = await mapLimit(lpWallets, 6, funderOf);
  saveCache();
  const creations = await mapLimit(holdings, 6, creationOf);
  saveCache();
  const edges = candidateEdges(lpWallets, funders, creations, holdings);
  const linking = linkingAddresses(lpWallets, edges);
  const activity = new Map<string, Activity | null>();
  for (const [a, act] of await mapLimit(linking, 6, async (a) => [a, KNOWN_HUBS[a] ? null : await activityOf(a)] as const)) activity.set(a, act);
  saveCache();
  const { clusters, excluded } = clusterWallets(lpWallets, edges, activity);

  // merged Q
  const merged = mergeControllers(market, clusters.map((c) => c.wallets));
  const linked = quorumOnMarket(merged, tau, q);
  const critSet = new Set(critical);
  const criticalClusters = clusters.filter((c) => c.wallets.some((w) => critSet.has(w))).map((c) => ({
    wallets: c.wallets, critical: c.wallets.filter((w) => critSet.has(w)), evidence: c.links.map(describeLink),
  }));
  const traced = funders.filter((f) => f.funder);
  const reasons: Record<string, number> = {};
  for (const f of funders) if (!f.funder) { const r = f.reason!.replace(/\d+/g, "N"); reasons[r] = (reasons[r] ?? 0) + 1; }
  const row = {
    pool: m.pool, name: m.name ?? cert.pool.name ?? null, q: base.Q, qLinked: linked.Q,
    walletsTotal: lpWallets.length, walletsTraced: traced.length,
    criticalTotal: critical.length, criticalTraced: critical.filter((w) => funders.find((f) => f.wallet === w)?.funder).length,
    criticalPositionsUntraced: creations.filter((c) => critical.includes(c.owner) && !c.feePayer).length,
    positionsTotal: holdings.length, positionsTraced: creations.filter((c) => c.feePayer).length,
    criticalClusters, clusters: clusters.length, summary: "",
  };
  row.summary = summarize(row);
  const feePayerOther = creations.filter((c) => c.feePayer && c.feePayer !== c.owner);
  const detail = {
    dir, sale: { size: q, sizeUsd: cert.claim.saleSizeUsd, eps: cert.claim.eps, tau, soldSymbol: cert.tokens.sold.symbol },
    critical: { witness, common, commonNote },
    curve: { addressLevel: base.worstDepth.slice(0, 12), linked: linked.worstDepth.slice(0, 12) },
    linkedWitness: linked.witness, controllersLinked: linked.controllers,
    crossCheck: { addressLevel: base.agrees, linked: linked.agrees },
    unknownFunderReasons: reasons,
    positionsCreatedByAnotherPayer: feePayerOther.length,
    clusterDetail: clusters,
    excludedHubs: excluded,
    funders: funders.map((f) => ({ wallet: f.wallet, funder: f.funder, signature: f.signature, lamports: f.lamports, blockTime: f.blockTime, via: f.via, reason: f.reason })),
    creations: creations.map((c) => ({ account: c.account, kind: c.kind, owner: c.owner, feePayer: c.feePayer, signature: c.signature, reason: c.reason })),
    rpcCalls: stats.requests - t0,
  };
  pools.push({ ...row, detail });
  console.log(`${dir}: Q ${base.Q} -> linked ${linked.Q}; wallets ${traced.length}/${lpWallets.length} traced; positions ${row.positionsTraced}/${holdings.length}; clusters ${clusters.length} (critical ${criticalClusters.length}); hubs excluded ${excluded.length}; rpc +${detail.rpcCalls}`);

  // markdown section
  md.push(`## ${row.name ?? dir} (\`${short(m.pool)}\`)`, "", `> ${row.summary}`, "",
    `| | |`, `|---|---|`,
    `| Q (owner addresses) | ${row.q ?? "none"} |`,
    `| Q with linked wallets merged | ${row.qLinked ?? "none"} |`,
    `| LP wallets / funders found | ${row.walletsTotal} / ${row.walletsTraced} |`,
    `| Critical wallets / funders found | ${row.criticalTotal} / ${row.criticalTraced} (witness at k = Q${common ? " + wallets in every failing coalition" : ""}) |`,
    `| Positions / creation fee payer found | ${row.positionsTotal} / ${row.positionsTraced} (${feePayerOther.length} paid by another address) |`,
    `| Clusters (≥ 2 linked LP wallets) | ${clusters.length}${clusters.length ? `: sizes ${clusters.map((c) => c.wallets.length).join(", ")}` : ""} |`,
    `| Would-be links dropped by the hub rule | ${excluded.length} |`, "");
  if (Object.keys(reasons).length) md.push(`Funder unknown: ${Object.entries(reasons).map(([r, n]) => `${n} × ${r}`).join("; ")}.`, "");
  for (const c of clusters) {
    md.push(`- Cluster of ${c.wallets.length}${c.wallets.some((w) => critSet.has(w)) ? " (**contains critical wallets**)" : ""}: ${c.wallets.map((w) => `\`${short(w)}\`${critSet.has(w) ? "*" : ""}`).join(", ")}`);
    for (const l of c.links) md.push(`  - ${describeLink(l)}: via \`${l.via}\`; evidence ${l.evidence.map((e) => `${short(e.wallet)}${e.signature ? ` tx \`${e.signature}\`` : ""}${e.account ? ` (account ${short(e.account)})` : ""}`).join("; ")}`);
  }
  if (excluded.length) {
    md.push("", "Dropped by the hub rule:");
    for (const x of excluded) md.push(`- \`${short(x.via)}\` (${x.kinds.join(", ")}, ${x.wallets.length} LP wallets): ${x.reason}`);
  }
  md.push("");
}

// ---------------------------------------------------------------- write
const ui = pools.map((p) => ({ pool: p.pool, name: p.name, q: p.q, qLinked: p.qLinked, walletsTraced: p.walletsTraced, walletsTotal: p.walletsTotal, criticalTraced: p.criticalTraced, criticalTotal: p.criticalTotal, criticalPositionsUntraced: p.criticalPositionsUntraced, criticalClusters: p.criticalClusters, summary: p.summary }));
const out = {
  format: INDEPENDENCE_FORMAT,
  generatedAt: new Date().toISOString(),
  method: {
    funder: `source of the first incoming system-program SOL transfer of at least ${MIN_FUNDING_LAMPORTS} lamports (the rent-exempt minimum; smaller is dust) (transfer, createAccount, createAccountWithSeed, transferWithSeed; top-level or inner) in the wallet's 3 oldest successful transactions; history paged back at most 5 × 1000 signatures, else unknown (history too long)`,
    positionFeePayer: "fee payer of the oldest successful transaction of each DLMM position / limit-order account the wallet held in the recorded read (account history at most 2 × 1000 signatures)",
    operatorLinks: "position operator / fee owner as recorded in the position account",
    hubRule: `not a link: a known program/system address (${Object.values(KNOWN_HUBS).length} listed), an off-curve (program-derived) address, an address whose newest ${HUB_RULE.pageLimit} signatures span ≤ ${HUB_RULE.maxSpanDays} days, or one whose activity could not be read. A direct link between two LP wallets of the pool skips the activity test only.`,
    merge: "certificate bin market re-partitioned: each cluster becomes one controller with the summed capacity per bin; worst-case depth and Q recomputed with the engine (dualCurve) and cross-checked with src/verify/independent.ts exactCurve",
    reading: "Q linked is a lower bound on Q as far as these links go: it can only stay or fall. No link found means none of these kinds among the wallets traced, not proof of independence.",
  },
  rpc: { requests: stats.requests, retries: stats.retries, rateLimited: stats.rateLimited, profile: stats.profile, seconds: Math.round((Date.now() - started) / 1000), cached: !flags.has("--fresh") },
  ui,
  pools,
};
fs.mkdirSync("reports", { recursive: true });
fs.writeFileSync(path.join("reports", "independence.json"), JSON.stringify(out, null, 2) + "\n");
const table = [
  "| Pool | Q | Q linked | LP wallets (funder found) | Critical (funder found) | Positions (fee payer found) | Clusters (sizes) | Critical clusters |",
  "|---|---|---|---|---|---|---|---|",
  ...pools.map((p) => `| ${p.name} | ${p.q ?? "none"} | ${p.qLinked ?? "none"} | ${p.walletsTotal} (${p.walletsTraced}) | ${p.criticalTotal} (${p.criticalTraced}) | ${p.positionsTotal} (${p.positionsTraced}) | ${p.clusters}${p.clusters ? ` (${(p.detail as any).clusterDetail.map((c: any) => c.wallets.length).join(", ")})` : ""} | ${p.criticalClusters.length} |`),
];
fs.writeFileSync(path.join("reports", "independence.md"), [
  "# Independence check: are the LP wallets separate parties?", "",
  `Generated ${out.generatedAt} by \`npx tsx scripts/independence-study.ts\` on the recorded demo pools (examples/*). Q counts owner addresses; one operator who splits liquidity across wallets inflates it. This looks for on-chain links between a pool's LP wallets and recomputes Q with linked wallets merged.`, "",
  ...table, "",
  "**Method.**",
  `- Funder: ${out.method.funder}.`,
  `- Position fee payer: ${out.method.positionFeePayer}.`,
  `- Hub rule (hubs are not links): ${out.method.hubRule}`,
  `- Merge: ${out.method.merge}.`,
  `- Reading: ${out.method.reading}`, "",
  `RPC: ${out.rpc.requests} requests this run (${out.rpc.profile} profile, ${out.rpc.rateLimited} rate-limited), ${out.rpc.seconds} s; answers cached in cache/independence/rpc.json.`, "",
  "Critical wallets (marked *) are the worst coalition at k = Q from the certificate, plus the wallets in every failing coalition at k = Q when the Exit Anatomy resolves them.", "",
  ...md,
].join("\n"));
console.log(`wrote reports/independence.json and reports/independence.md; rpc ${stats.requests} requests (${stats.rateLimited} rate-limited)`);
