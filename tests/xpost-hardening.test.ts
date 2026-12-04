import { describe, it, expect, vi, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { panelCandidates, runCycle, withLock, LockHeldError, StateUnavailableError, LOCK_STALE_MS, loadState, readState, stateFile, type AutopostConfig } from "../src/xpost/autopost.js";
import { composePost, LINK_LABEL, NO_LINK_LINE, EXACT_UNDER_MODEL } from "../src/xpost/compose.js";
import { cardSpec, eli5 } from "../src/xpost/card.js";
import { brandSpec } from "../src/xpost/routes.js";
import { disambiguate, soldTagOf } from "../src/xpost/disambiguate.js";
import { classifyAsset, type AssetTag } from "../src/asset-kind.js";

const ORIGIN = "https://taildrop.example";
const panel = JSON.parse(fs.readFileSync("reports/panel-latest.json", "utf8"));
const cands = panelCandidates(panel);
/** the demo "BTC / SOL" pool: a pump.fun Solana token (C5xph2yL6gMdxmuLGxJBkGpmuDFfyi5fqkBNhvL6pump), not Bitcoin */
const BTC_POOL = "2tFYCTqYJ2pyrb7CeA824o2Ybq3jq7agvr3Qpv2uVDmL";
const btc = cands.find((c) => c.fact.pool === BTC_POOL)!;

// a CoinGecko record that says the mint is a Solana meme coin, and ones that say it is the real asset
const memeTag = classifyAsset({ id: "btc-pump-solana", assetPlatformId: "solana", categories: ["Solana Ecosystem", "Meme", "Pump.fun Ecosystem"] });
const wbtcTag = classifyAsset({ id: "wormhole-bridged-wbtc", assetPlatformId: "solana", categories: ["Bridged-Tokens", "Wormhole Assets"] });
const cbbtcTag = classifyAsset({ id: "coinbase-wrapped-btc", assetPlatformId: "base", categories: ["Wrapped-Tokens"] });
const openaiStock = classifyAsset({ id: "openai-prestocks", assetPlatformId: "solana", categories: ["Tokenized Assets", "Tokenized Pre-IPO Stocks", "PreStocks Ecosystem"] });

const cfg = (o: Partial<AutopostConfig> = {}): AutopostConfig => ({
  live: false, origin: ORIGIN, link: "none", maxPerDay: 4, minGapMinutes: 150, quietHoursUtc: null,
  poolCooldownDays: 7, coinCooldownDays: 2, repostAfterDays: 30, minScore: 35,
  stateDir: fs.mkdtempSync(path.join(os.tmpdir(), "xpost-h-")), ...o,
});
const NOW = new Date("2026-12-04T15:00:00Z");

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("ticker disambiguation", () => {
  it("names what a colliding symbol is not, unless the CoinGecko tag confirms it", () => {
    expect(disambiguate("BTC", memeTag)).toMatchObject({ status: "contradicted", line: "Solana token named BTC — not Bitcoin" });
    expect(disambiguate("BTC", null)).toMatchObject({ status: "unverified", line: "Solana token named BTC — not verified as Bitcoin" });
    expect(disambiguate("BTC", classifyAsset(null, { name: "Bitcoin", symbol: "BTC" }))?.line).toBe("Solana token named BTC — not Bitcoin");
    expect(disambiguate("BTC", wbtcTag)).toBeNull();
    expect(disambiguate("BTC", cbbtcTag)).toBeNull();
    // a bridged token that is something else is not called a Solana token
    expect(disambiguate("ETH", classifyAsset({ id: "eth-meme", assetPlatformId: "base", categories: [] }))?.line).toBe("Token named ETH — not Ether");
  });
  it("treats company symbols as confirmed only by a tokenized-stock category, never by a name", () => {
    expect(disambiguate("OPENAI", openaiStock)).toBeNull();
    expect(disambiguate("OPENAI", null)?.line).toBe("Solana token named OPENAI — not verified as OpenAI stock");
    expect(disambiguate("SPCX", memeTag)?.line).toBe("Solana token named SPCX — not SpaceX stock");
  });
  it("leaves other symbols alone and picks the sold side's tag by symbol", () => {
    expect(disambiguate("BONK", null)).toBeNull();
    expect(disambiguate("btcx", null)).toBeNull();
    const tags = { base: { symbol: "SOL", tag: classifyAsset({ id: "wrapped-solana", assetPlatformId: "solana", categories: [] }) }, quote: { symbol: "BTC", tag: memeTag } };
    expect(soldTagOf("BTC", tags)).toBe(memeTag);
    expect(soldTagOf("SOL", tags)?.coinId).toBe("wrapped-solana");
    expect(soldTagOf("BTC", null)).toBeNull();
  });
});

describe("posts and cards for a colliding ticker (the demo BTC)", () => {
  it("states it is not Bitcoin, drops the $BTC cashtag, and still fits with the sale and tolerance", () => {
    for (const link of ["none", "share", "hash"] as const) for (const tag of [memeTag, null] as Array<AssetTag | null>) {
      const p = composePost(btc.fact, { origin: ORIGIN, link, tag, mint: "C5xph2yL6gMdxmuLGxJBkGpmuDFfyi5fqkBNhvL6pump" });
      expect(p.length, p.text).toBeLessThanOrEqual(280);
      expect(p.text).toContain(tag ? "Solana token named BTC — not Bitcoin." : "Solana token named BTC — not verified as Bitcoin.");
      expect(p.text).not.toContain("$BTC");
      expect(p.text).toMatch(/5%/);
    }
    // a confirmed bridged BTC keeps its cashtag and gets no line
    const ok = composePost(btc.fact, { origin: ORIGIN, link: "none", tag: wbtcTag });
    expect(ok.text).toContain("$BTC");
    expect(ok.text).not.toMatch(/not (verified as )?Bitcoin/);
  });
  it("puts the line on the card", () => {
    expect(cardSpec(btc.fact, { site: ORIGIN, tag: memeTag }).disambiguation).toBe("Solana token named BTC — not Bitcoin");
    expect(cardSpec(btc.fact, { site: ORIGIN }).disambiguation).toBe("Solana token named BTC — not verified as Bitcoin");
    expect(cardSpec(btc.fact, { site: ORIGIN, tag: wbtcTag }).disambiguation).toBeNull();
  });
});

describe("claims and links", () => {
  const facts = cands.map((c) => c.fact);
  it("never says every coalition or combination was checked: the engine solves a worst case", () => {
    const enumerates = /every (coalition|combination)|all coalitions|coalition checked|combination checked/i;
    for (const f of facts) {
      for (const link of ["none", "share"] as const) expect(composePost(f, { origin: ORIGIN, link }).text).not.toMatch(enumerates);
      expect(eli5(f)).not.toMatch(enumerates);
      expect(JSON.stringify(cardSpec(f, { site: ORIGIN }))).not.toMatch(enumerates);
    }
    expect(JSON.stringify(brandSpec(ORIGIN))).not.toMatch(enumerates);
    expect(brandSpec(ORIGIN).scenario.toLowerCase()).toBe(EXACT_UNDER_MODEL);
  });
  it("labels the link as the current pool state, not the read the fact came from", () => {
    for (const f of facts.slice(0, 20)) {
      for (const link of ["share", "hash"] as const) {
        const p = composePost(f, { origin: ORIGIN, link });
        const line = p.text.split("\n").find((l) => l.includes(ORIGIN))!;
        expect(line.startsWith(`${LINK_LABEL} ${ORIGIN}`), p.text).toBe(true);
      }
      expect(composePost(f, { origin: ORIGIN, link: "none" }).text).not.toContain(ORIGIN);
    }
    expect(NO_LINK_LINE).toMatch(/^Current pool state/);
  });
});

describe("posting state: fail closed when live", () => {
  const publish = () => vi.fn(async () => "1234567890");
  it("refuses to post when posted.json is unreadable or malformed, and publishes nothing", async () => {
    for (const body of ["{not json", JSON.stringify({ posts: "nope" }), JSON.stringify({ posts: [{ key: 1 }] })]) {
      const c = cfg({ live: true });
      fs.mkdirSync(c.stateDir, { recursive: true });
      fs.writeFileSync(stateFile(c), body);
      const pub = publish();
      await expect(runCycle(cands, NOW, c, { publish: pub })).rejects.toBeInstanceOf(StateUnavailableError);
      expect(pub).not.toHaveBeenCalled();
      expect(fs.readdirSync(c.stateDir)).not.toContain("sent");
    }
  });
  it("refuses when posted.json is missing but sent/ shows earlier posts", async () => {
    const c = cfg({ live: true });
    fs.mkdirSync(path.join(c.stateDir, "sent"), { recursive: true });
    fs.writeFileSync(path.join(c.stateDir, "sent", "20261203-1500-BTC.json"), "{}");
    const pub = publish();
    await expect(runCycle(cands, NOW, c, { publish: pub })).rejects.toThrow(/missing/);
    expect(pub).not.toHaveBeenCalled();
  });
  it("posts on a first live run (no history yet) and records it", async () => {
    const c = cfg({ live: true });
    const pub = publish();
    const r = await runCycle(cands, NOW, c, { publish: pub });
    expect(r.status).toBe("posted");
    expect(pub).toHaveBeenCalledTimes(1);
    expect(loadState(stateFile(c)).posts).toHaveLength(1);
  });
  it("dry runs stay lenient: an unreadable dry-run history is treated as empty", async () => {
    const c = cfg();
    fs.mkdirSync(path.dirname(stateFile(c)), { recursive: true });
    fs.writeFileSync(stateFile(c), "{not json");
    expect(() => loadState(stateFile(c))).toThrow(StateUnavailableError);
    expect(readState(stateFile(c))).toEqual({ posts: [] });
    expect((await runCycle(cands, NOW, c)).status).toBe("queued");
  });
});

describe("run lock", () => {
  it("lets only one of two concurrent cycles run", async () => {
    const c = cfg({ live: true });
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const pub = vi.fn(async () => { await gate; return "1"; });
    const first = runCycle(cands, NOW, c, { publish: pub });
    await expect(runCycle(cands, NOW, c, { publish: pub })).rejects.toBeInstanceOf(LockHeldError);
    release();
    expect((await first).status).toBe("posted");
    expect(pub).toHaveBeenCalledTimes(1);
    // released afterwards: the next cycle runs (and is gated by the minimum gap, not the lock)
    expect(fs.existsSync(path.join(c.stateDir, "autopost.lock"))).toBe(false);
    expect((await runCycle(cands, NOW, c, { publish: pub })).status).toBe("skipped");
  });
  it("refuses a fresh lock held by a live process, and takes over a stale or orphaned one", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xpost-lock-"));
    const lock = path.join(dir, "autopost.lock");
    fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, at: Date.now() }));
    await expect(withLock(dir, async () => 1)).rejects.toBeInstanceOf(LockHeldError);
    fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, at: Date.now() - LOCK_STALE_MS - 1000 }));
    expect(await withLock(dir, async () => 2)).toBe(2);
    // a pid that cannot exist: the holder is gone
    fs.writeFileSync(lock, JSON.stringify({ pid: 2 ** 22 + 12345, at: Date.now() }));
    expect(await withLock(dir, async () => 3)).toBe(3);
    expect(fs.existsSync(lock)).toBe(false);
  });
  it("releases the lock when the cycle throws", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xpost-lock-"));
    await expect(withLock(dir, async () => { throw new Error("boom"); })).rejects.toThrow("boom");
    expect(fs.existsSync(path.join(dir, "autopost.lock"))).toBe(false);
  });
});
