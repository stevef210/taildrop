/**
 * CoinGecko retention (src/cg-retention.ts): committed files are served without CoinGecko's own figures once their
 * read is over 24 h old (API Terms 6.1.1), while TailDrop's results stay. Run on the committed recordings and
 * collector tables, which are all past 24 h now; the files on disk are not changed.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { cgExpired, redactRecorded, redactPanel, redactFeaturedPair, redactDiscovery, retentionOn, WITHHELD, CG_MAX_AGE_MS } from "../src/cg-retention.js";
import { passportDigest } from "../src/passport.js";

const root = path.resolve("examples");
const dirs = fs.readdirSync(root).filter((d) => fs.existsSync(path.join(root, d, "manifest.json"))).sort();
const read = (d: string, n: string) => JSON.parse(fs.readFileSync(path.join(root, d, `${n}.json`), "utf8"));

/** CoinGecko's own figures, by key: none may carry a value in a withheld view */
const RAW_KEYS = new Set(["reserveUsd", "volume24hUsd", "baseTokenPriceUsd", "quoteTokenPriceUsd", "priceChange24h", "fdvUsd", "marketCapUsd", "transactions24h",
  "totalReserveUsd", "gtScore", "gtScoreDetails", "holdersCount", "holdersDistribution", "valueUsd", "topNonLpUsd", "cexDown2pctUsd", "dexDown2pctUsd", "topCex", "buy", "sell", "lastClose", "ext"]);
function rawLeft(x: unknown, p = "", out: string[] = []): string[] {
  if (Array.isArray(x)) { x.forEach((v, i) => rawLeft(v, `${p}[${i}]`, out)); return out; }
  if (x && typeof x === "object") for (const [k, v] of Object.entries(x)) {
    if (RAW_KEYS.has(k) && v !== null && v !== undefined) out.push(`${p}.${k}`);
    else rawLeft(v, `${p}.${k}`, out);
  }
  return out;
}

describe("retention clock", () => {
  const t = Date.parse("2026-12-04T17:39:31.184Z");
  it("a read is served for 24 h, then withheld; an unknown time counts as expired", () => {
    expect(cgExpired("2026-12-04T17:39:31.184Z", t + CG_MAX_AGE_MS - 1)).toBe(false);
    expect(cgExpired("2026-12-04T17:39:31.184Z", t + CG_MAX_AGE_MS)).toBe(true);
    expect(cgExpired(null, t)).toBe(true);
    expect(cgExpired("not a time", t)).toBe(true);
  });
  it("is on unless COINGECKO_RETENTION=off", () => {
    expect(retentionOn({})).toBe(true);
    expect(retentionOn({ COINGECKO_RETENTION: "off" })).toBe(false);
    expect(retentionOn({ COINGECKO_RETENTION: "enforce" })).toBe(true);
  });
});

describe.each(dirs)("recording %s, served after 24 h", (dir) => {
  it("its manifest's read is withheld from 24 h after the read (by the Dec 15 submission at the latest)", () => {
    const at = read(dir, "manifest").read.fetchedAt;
    expect(cgExpired(at, Date.parse(at) + CG_MAX_AGE_MS - 60_000)).toBe(false);
    expect(cgExpired(at, Date.parse("2026-12-15T00:00:00Z"))).toBe(true);
  });
  it("pool: CoinGecko's market figures are withheld; identity, conversion prices and every result stay", () => {
    const raw = read(dir, "pool"), out = redactRecorded("pool", raw);
    expect(rawLeft(out.market.coingecko)).toEqual([]);
    expect(out.market.coingecko).toMatchObject({ address: raw.market.coingecko.address, name: raw.market.coingecko.name, baseSymbol: raw.market.coingecko.baseSymbol });
    expect(out.market.soldUsd).toBe(raw.market.soldUsd); // the price the sale size was computed at (bound by the certificate)
    for (const k of ["baselineDepth", "worstDepth", "naiveDepth", "quorum", "coalitions", "verification", "status", "holders"]) expect(out[k]).toEqual(raw[k]);
  });
  it("context: token record, top holders, holder trend, tickers and indexed balances are withheld with the reason; computed flow and volatility stay", () => {
    const raw = read(dir, "context"), out = redactRecorded("context", raw);
    for (const k of ["risk", "pressure", "holdersTrend", "otherExits", "composition"]) expect(out[k]).toEqual({ error: WITHHELD });
    expect(out.retention).toBe(WITHHELD); // Market context shows the reason once, visibly
    expect(rawLeft(out)).toEqual([]);
    if (raw.flow && !raw.flow.error) expect(out.flow.sellUsd).toEqual(raw.flow.sellUsd);
    if (raw.volatility && !raw.volatility.error) expect(out.volatility.vol24hHourly).toBe(raw.volatility.vol24hHourly);
    expect(out.snapshot).toEqual(raw.snapshot);
  });
  it("venues and token: market figures withheld, TailDrop's venue shares and token results stay", () => {
    const v = read(dir, "venues"), vo = redactRecorded("venues", v);
    expect(rawLeft(vo)).toEqual([]);
    expect(vo.pools.map((p: any) => [p.address, p.reserveShare, p.supported])).toEqual(v.pools.map((p: any) => [p.address, p.reserveShare, p.supported]));
    const t = read(dir, "token"), to = redactRecorded("token", t);
    expect(rawLeft(to)).toEqual([]);
    expect(to.token).toEqual(t.token);
    expect(to.coverage).toEqual(t.coverage);
  });
  it("changes: CoinGecko's reported reserve and prices withheld; the chain decomposition stays", () => {
    const c = read(dir, "changes"), co = redactRecorded("changes", c);
    expect(co.reportedNow ?? null).toBeNull();
    expect(co.from?.reported ?? null).toBeNull();
    expect(co.retention).toBe(WITHHELD); // the Changes tab says "withheld", not "not recorded"
    expect(rawLeft(co)).toEqual([]);
    expect(co.observed ?? null).toEqual(c.observed ?? null);
  });
  it("passport: reported reserve withheld and its digest recomputed for the document as served", () => {
    const p = read(dir, "passport"), po = redactRecorded("passport", p);
    expect(po.reported).toBeNull();
    expect(rawLeft(po)).toEqual([]);
    expect(po.digest).toBe(passportDigest(po));
    expect(po.certificate ?? po.anchor ?? null).toEqual(p.certificate ?? p.anchor ?? null);
  });
  it("files without CoinGecko figures are unchanged, and the committed file is not modified", () => {
    for (const n of ["architect", "wallets"]) { const raw = read(dir, n); expect(redactRecorded(n, raw)).toEqual(raw); }
    const before = fs.readFileSync(path.join(root, dir, "pool.json"), "utf8");
    redactRecorded("pool", JSON.parse(before));
    expect(fs.readFileSync(path.join(root, dir, "pool.json"), "utf8")).toBe(before);
  });
});

describe("collector tables", () => {
  const panel = JSON.parse(fs.readFileSync("reports/panel-latest.json", "utf8"));
  it("panel-latest: reserves are withheld past 24 h, every TailDrop column stays", () => {
    const out = redactPanel(panel, Date.now());
    expect(out.reserveWithheld).toBe(WITHHELD);
    expect(out.pools.every((p: any) => p.reserveUsd === null)).toBe(true);
    expect(out.pools.map(({ reserveUsd: _r, ...rest }: any) => rest)).toEqual(panel.pools.map(({ reserveUsd: _r, ...rest }: any) => rest));
    // within 24 h of the cycle it is served as committed
    expect(redactPanel(panel, Date.parse(panel.cycle) + 3_600_000)).toBe(panel);
  });
  it("featured pair: the two reserves become how far apart they are", () => {
    const mm = JSON.parse(fs.readFileSync("reports/matched-markets.json", "utf8"));
    const p = mm.pairs[0];
    const out = redactFeaturedPair(p, mm.latestCycle, Date.now()) as any;
    expect(out.fragile.reserve).toBeNull();
    expect(out.resilient.reserve).toBeNull();
    expect(out.reserveGap).toBeCloseTo(Math.abs(p.fragile.reserve - p.resilient.reserve) / Math.max(p.fragile.reserve, p.resilient.reserve), 12);
    expect(out.fragile.depth).toBe(p.fragile.depth);
    expect(redactFeaturedPair(p, mm.latestCycle, Date.parse(mm.latestCycle) + 60_000)!.fragile.reserve).toBe(p.fragile.reserve);
    expect(redactFeaturedPair(null, mm.latestCycle, Date.now())).toBeNull();
  });
  it("a discovery's CoinGecko evidence is withheld wherever it appears; other evidence stays", () => {
    const d = { id: "x", evidence: [{ label: "Exit Quorum", value: "8" }, { label: "CoinGecko reserve", value: "$106,692" }], nested: { items: [{ label: "CoinGecko reserve", value: "$1" }] } };
    const out = redactDiscovery(d);
    expect(out.evidence).toEqual([{ label: "Exit Quorum", value: "8" }, { label: "CoinGecko reserve", value: "withheld (CoinGecko data over 24 h old)" }]);
    expect(out.nested.items[0].value).toMatch(/withheld/);
    expect(d.evidence[1].value).toBe("$106,692");
  });
  it("a discovery's prose drops CoinGecko's reserve figure and the peer band that would reveal it", () => {
    const d = {
      id: "btc-2tFYCTqY/477149790/09875942/reserve-gap/640ed86e",
      claim: "CoinGecko reports $213.9K in reserves; the largest BTC sale that stays within a 5% average discount is $2,073 (0.97% of reserves).",
      peers: { group: "26 SOL-quoted pools with reserve $106.9K–$427.8K" },
    };
    const out = redactDiscovery(d);
    expect(out.claim).toBe("The largest BTC sale that stays within a 5% average discount is $2,073 (0.97% of reserves).");
    expect(out.peers.group).toBe("26 SOL-quoted pools with reserve within a factor of 2 of this pool's");
    expect(out.id).toBe(d.id);
  });
});
