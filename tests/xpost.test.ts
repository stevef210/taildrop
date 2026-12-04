import { describe, it, expect, vi, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { poolFacts, panelInputs, fmtUsd, FACT_TYPES, type PoolFactInput, type TailFact, type FactType } from "../src/tailfacts.js";
import { X_APPEAL, xScore, valueBucket, dedupeKey, postable } from "../src/xpost/appeal.js";
import { weightedLength, cashtag, composePost, postUrl, hasUrl, X_PRICE, parts } from "../src/xpost/compose.js";
import { cardSpec, eli5, renderCardPng, CARD_W, CARD_H } from "../src/xpost/card.js";
import {
  candidatesFrom, panelCandidates, gate, selectNext, runCycle, previewNext, configFromEnv, parseQuiet, stateFile, readState,
  type AutopostConfig, type State, type Candidate,
} from "../src/xpost/autopost.js";
import { uploadImage, createPost, accessToken, TokenStore, authorizeUrl, pkce, X_MEDIA, X_TWEETS, X_TOKEN } from "../src/xpost/x-client.js";
import { shareQuery } from "../src/xpost/routes.js";

const BANNED = /\b(safe|safer|safety|unsafe|risk|risky|rug|rugpull|scam|fraud|fraudulent|manipulat\w*|whale|attack\w*|dump\w*|exploit\w*|guarantee\w*|honeypot|malicious|insider|moon|100x|ape)\b/i;
const ORIGIN = "https://taildrop.example";

let seq = 0;
const addr = (tag: string) => (tag + "1".repeat(44)).slice(0, 44);
const pool = (o: Partial<PoolFactInput> = {}): PoolFactInput => ({
  pool: addr(`P${++seq}x`), name: "AAA / USDC", source: "scan", at: "2026-12-03T19:30:00.000Z",
  sizeUsd: 2000, eps: 0.05, reserveUsd: 100_000, depthUsd: 10_000, worstUsd: [10_000, 6_000, 4_000], naiveUsd: [10_000, 6_000],
  quorum: 4, quorumRange: { low: 4, high: 4 }, controllers: 20, quality: "model", ...o,
});
const factOf = (i: PoolFactInput, t: FactType, cohort: PoolFactInput[] = []) => poolFacts(i, { cohort }).find((f) => f.type === t)!;

/** one fact of each postable type that the panel cannot produce, from synthetic pools */
function syntheticFacts(): TailFact[] {
  const hidden = pool({ name: "HID / SOL", worstUsd: [10_000, 3_000, 2_500], naiveUsd: [10_000, 8_000], quorum: 3 });
  const a = pool({ name: "SHA / SOL", worst1Member: "Wa11etAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", worstUsd: [10_000, 5_000, 3_000] });
  const b = pool({ name: "SHB / SOL", worst1Member: "Wa11etAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", worstUsd: [10_000, 5_000, 3_000] });
  const exp = pool({
    name: "EXP / USDC", quorum: 3,
    locks: { nowSec: 1_764_800_000, nowQuorum: 3, nowWorst1Usd: 6_000, events: [{ atSec: 1_764_800_000 + 86_400, approximate: false, positionsReleased: 2, quorum: 1, worst1Usd: 500 }] },
  });
  return [factOf(hidden, "hidden-dependency"), factOf(a, "shared-lifeline", [a, b]), factOf(exp, "expiry-cliff")];
}

const panel = JSON.parse(fs.readFileSync("reports/panel-latest.json", "utf8"));
const panelCands = panelCandidates(panel);

const cfg = (o: Partial<AutopostConfig> = {}): AutopostConfig => ({
  live: false, origin: ORIGIN, link: "share", maxPerDay: 4, minGapMinutes: 150, quietHoursUtc: [5, 12],
  poolCooldownDays: 7, coinCooldownDays: 2, repostAfterDays: 30, minScore: 35,
  stateDir: fs.mkdtempSync(path.join(os.tmpdir(), "xpost-")), ...o,
});

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("X weighted length", () => {
  it("counts Latin as 1, other characters as 2 and every URL as 23", () => {
    expect(weightedLength("abc")).toBe(3);
    expect(weightedLength("a → b")).toBe(6);
    expect(weightedLength("5× · 2…")).toBe(8); // … (U+2026) is outside the weight-1 ranges
    expect(weightedLength(`see ${ORIGIN}/p/${"x".repeat(200)}?a=1`)).toBe(4 + 23);
    expect(weightedLength("taildrop-vlsp.onrender.com")).toBe(23);
    expect(hasUrl("$1.2M within 5%")).toBe(false);
  });
  it("makes a cashtag only when X would link it", () => {
    expect(cashtag("HYPE")).toBe("$HYPE");
    expect(cashtag("tOpenAI")).toBe("tOpenAI");
    expect(cashtag("XAUt0")).toBe("XAUt0");
  });
});

describe("clickbait ranking", () => {
  it("rates every fact type, and never posts subtle or historical ones", () => {
    for (const t of Object.keys(FACT_TYPES) as FactType[]) {
      expect(X_APPEAL[t].appeal).toBeGreaterThan(0);
      expect(X_APPEAL[t].appeal).toBeLessThanOrEqual(1);
    }
    expect(postable("fragile-threshold")).toBe(false);
    expect(postable("cheap-fix")).toBe(false);
    expect(postable("silent-collapse")).toBe(false);
    expect(postable("single-withdrawal")).toBe(true);
  });
  it("puts a one-wallet fact above a withdrawal-tolerance fact of equal engine score", () => {
    const one = factOf(pool({ quorum: 1, worstUsd: [30_000, 500], naiveUsd: [30_000, 500], depthUsd: 30_000 }), "single-withdrawal");
    const tol = factOf(pool({ quorum: 20, worstUsd: [30_000, 29_000], depthUsd: 30_000 }), "withdrawal-tolerance");
    const same = (f: TailFact) => ({ ...f, score: { ...f.score, surprise: 0.5, magnitude: 0.5 } });
    expect(xScore(same(one))).toBeGreaterThan(xScore(same(tol)));
  });
  it("gives reduced facts a score of zero", () => {
    const f = factOf(pool({ quorum: 1, worstUsd: [30_000, 500], depthUsd: 30_000, quality: "reduced" }), "single-withdrawal");
    expect(f.confidence).toBe("reduced");
    expect(xScore(f)).toBe(0);
  });
  it("buckets values so drift is not new but a change in the story is", () => {
    const g = (o: Partial<PoolFactInput>) => factOf(pool({ pool: addr("BKT"), reserveUsd: 1_000_000, depthUsd: 1_000, worstUsd: [1_000, 900], quorum: 0, ...o }), "reserve-gap");
    expect(valueBucket(g({}))).toBe(valueBucket(g({ depthUsd: 1_050, worstUsd: [1_050, 900] })));
    expect(valueBucket(g({}))).not.toBe(valueBucket(g({ depthUsd: 400, worstUsd: [400, 300] })));
    const b = (q: number) => factOf(pool({ pool: addr("BQ"), quorum: q, largestLpQ: null, largestLpKMax: 10 }), "benchmark-decision");
    expect(dedupeKey(b(2))).not.toBe(dedupeKey(b(3)));
  });
});

describe("post text", () => {
  const all = [...panelCands.map((c) => c.fact), ...syntheticFacts()];
  it("covers every postable type that has data", () => {
    const types = new Set(all.map((f) => f.type));
    for (const t of ["single-withdrawal", "reserve-gap", "benchmark-decision", "peer-outlier", "concentration-paradox", "withdrawal-tolerance", "hidden-dependency", "shared-lifeline", "expiry-cliff"]) expect(types.has(t as FactType)).toBe(true);
  });
  it("fits 280 weighted characters in every link mode, with no banned words", () => {
    for (const f of all) for (const link of ["share", "hash", "none"] as const) for (const mint of [null, "So11111111111111111111111111111111111111112"]) {
      const p = composePost(f, { origin: ORIGIN, link, mint });
      expect(p.length, p.text).toBeLessThanOrEqual(280);
      expect(p.text).not.toMatch(BANNED);
      expect(eli5(f)).not.toMatch(BANNED);
      expect(p.priceUsd).toBe(link === "none" ? X_PRICE.post : X_PRICE.postWithUrl);
    }
  });
  it("uses the fact's own numbers and states the sale and tolerance", () => {
    for (const f of all) {
      const p = composePost(f, { origin: ORIGIN, link: "share" });
      expect(p.text).toMatch(/5%/);
      if (typeof f.values.depthUsd === "number" && f.type !== "concentration-paradox" && f.type !== "shared-lifeline" && f.type !== "hidden-dependency") {
        expect(`${p.text} ${cardSpec(f, { site: ORIGIN }).tiles.map((t) => t.value).join(" ")}`).toContain(fmtUsd(f.values.depthUsd));
      }
    }
  });
  it("keeps the caveats a type needs", () => {
    const [, shared, expiry] = syntheticFacts();
    expect(parts(shared).stats.join(" ")).toMatch(/not a claim about who controls it/);
    expect(parts(expiry).stats.join(" ")).toMatch(/Not a forecast/);
  });
  it("posts no URL by default and points to the bio instead", () => {
    for (const c of panelCands) {
      const p = composePost(c.fact, { origin: ORIGIN, link: configFromEnv({}).link, mint: "So11111111111111111111111111111111111111112" });
      expect(hasUrl(p.text), p.text).toBe(false);
      expect(p.url).toBeNull();
      expect(p.priceUsd).toBe(X_PRICE.post);
    }
    expect(composePost(panelCands[0].fact, { origin: ORIGIN, link: "none" }).text).toContain("link in bio");
  });
  it("links to a share URL that reopens the fact's scenario", () => {
    const f = panelCands[0].fact;
    const u = postUrl(f, ORIGIN, "share")!;
    expect(u).toBe(`${ORIGIN}/p/${f.pool}?${f.evidence.hash.split("?")[1]}`);
    expect(postUrl(f, ORIGIN, "hash")).toBe(`${ORIGIN}/${f.evidence.hash}`);
    expect(composePost(f, { origin: ORIGIN, link: "share", mint: "So11111111111111111111111111111111111111112" }).text).toContain("CA: So11111111111111111111111111111111111111112");
  });
  it("share links keep only valid pool-page parameters", () => {
    expect(shareQuery({ tab: "holders", sizeUsd: "2000", eps: "0.05", evil: "<x>", sell: "not base58!" })).toBe("tab=holders&sizeUsd=2000&eps=0.05");
    expect(shareQuery({ tab: "<script>", eps: "5" })).toBe("");
  });
});

describe("selection, dedupe and rate limits", () => {
  const at = (iso: string) => new Date(iso);
  const entry = (c: Candidate, iso: string) => ({ key: c.key, pool: c.fact.pool, type: c.fact.type, coin: c.coin, at: iso, mode: "dry" as const, text: "" });
  it("takes the highest-scoring candidate first", () => {
    const c = selectNext(panelCands, { posts: [] }, at("2026-12-04T15:00:00Z"), cfg());
    expect(c!.xScore).toBe(Math.max(...panelCands.map((x) => x.xScore)));
  });
  it("never repeats a pool, type and value bucket within repostAfterDays, and honours pool and coin cooldowns", () => {
    const now = at("2026-12-04T15:00:00Z");
    const first = selectNext(panelCands, { posts: [] }, now, cfg())!;
    const s: State = { posts: [entry(first, "2026-12-04T10:00:00Z")] };
    const second = selectNext(panelCands, s, now, cfg())!;
    expect(second.fact.pool).not.toBe(first.fact.pool);
    expect(second.coin).not.toBe(first.coin);
    // 10 days later the pool cooldown is over, but the same key is still within 30 days
    const later = selectNext(panelCands.filter((c) => c.fact.pool === first.fact.pool), s, at("2026-12-14T15:00:00Z"), cfg());
    expect(later?.key).not.toBe(first.key);
    // after repostAfterDays it may come back
    expect(selectNext([first], s, at("2027-01-10T15:00:00Z"), cfg())?.key).toBe(first.key);
  });
  it("rotates kinds: the same type three times in a row is damped", () => {
    const sim: State = { posts: [] };
    const types: string[] = [];
    for (let k = 0; k < 6; k++) {
      const c = selectNext(panelCands, sim, at("2026-12-04T15:00:00Z"), cfg())!;
      types.push(c.fact.type);
      sim.posts.push(entry(c, "2026-12-04T15:00:00Z"));
    }
    expect(new Set(types).size).toBeGreaterThanOrEqual(2);
    for (let k = 3; k < types.length; k++) expect(new Set(types.slice(k - 3, k + 1)).size).toBeGreaterThan(1);
  });
  it("gates on quiet hours, posts per day and the minimum gap", () => {
    const c = cfg();
    expect(gate({ posts: [] }, at("2026-12-04T07:00:00Z"), c)).toEqual({ ok: false, reason: "quiet hours 5:00–12:00 UTC" });
    expect(gate({ posts: [] }, at("2026-12-04T15:00:00Z"), c).ok).toBe(true);
    const p = panelCands[0];
    expect(gate({ posts: [entry(p, "2026-12-04T14:00:00Z")] }, at("2026-12-04T15:00:00Z"), c).ok).toBe(false);
    const four = ["2026-12-03T16:00:00Z", "2026-12-03T19:00:00Z", "2026-12-03T22:00:00Z", "2026-12-04T01:00:00Z"].map((t) => entry(p, t));
    expect(gate({ posts: four }, at("2026-12-04T15:00:00Z"), c).ok).toBe(false);
    expect(gate({ posts: four }, at("2026-12-04T16:30:00Z"), c).ok).toBe(true);
    expect(gate({ posts: [] }, at("2026-12-04T23:00:00Z"), cfg({ quietHoursUtc: [22, 4] })).ok).toBe(false);
  });
  it("reads its settings from the environment; live only with X_AUTOPOST_LIVE=1", () => {
    expect(configFromEnv({}).live).toBe(false);
    expect(configFromEnv({ X_AUTOPOST_LIVE: "true" }).live).toBe(false);
    expect(configFromEnv({ X_AUTOPOST_LIVE: "1" }).live).toBe(true);
    expect(configFromEnv({ X_MAX_PER_DAY: "2", X_LINK_MODE: "share" })).toMatchObject({ maxPerDay: 2, link: "share" });
    // no link by default: the cheaper post
    expect(configFromEnv({}).link).toBe("none");
    expect(configFromEnv({ X_LINK_MODE: "bogus" }).link).toBe("none");
    expect(parseQuiet("")).toBeNull();
    expect(parseQuiet("22-4")).toEqual([22, 4]);
  });
});

describe("dry run", () => {
  it("queues text, PNG and JSON, never calls the network, and dedupes on the next cycle", async () => {
    const net = vi.fn(async () => { throw new Error("network used in a dry run"); });
    vi.stubGlobal("fetch", net);
    const c = cfg();
    const r1 = await runCycle(panelCands, new Date("2026-12-04T15:00:00Z"), c);
    expect(r1.status).toBe("queued");
    const files = fs.readdirSync(path.join(c.stateDir, "queue"));
    expect(files.filter((f) => f.endsWith(".png"))).toHaveLength(1);
    expect(files).toContain("index.html");
    const r2 = await runCycle(panelCands, new Date("2026-12-04T15:30:00Z"), c);
    expect(r2).toMatchObject({ status: "skipped" });
    const r3 = await runCycle(panelCands, new Date("2026-12-04T18:00:00Z"), c);
    expect(r3.status).toBe("queued");
    if (r1.status === "queued" && r3.status === "queued") expect(r3.queued.candidate.fact.pool).not.toBe(r1.queued.candidate.fact.pool);
    expect(readState(stateFile(c)).posts).toHaveLength(2);
    expect(fs.existsSync(path.join(c.stateDir, "posted.json"))).toBe(false);
    expect(net).not.toHaveBeenCalled();
  });
  it("preview lists distinct pools and leaves the state alone", async () => {
    const c = cfg();
    const q = await previewNext(panelCands, 4, new Date("2026-12-04T15:00:00Z"), c);
    expect(new Set(q.map((x) => x.candidate.fact.pool)).size).toBe(4);
    expect(fs.existsSync(stateFile(c))).toBe(false);
  });
  it("refuses to go live without a publisher", async () => {
    await expect(runCycle(panelCands, new Date("2026-12-04T15:00:00Z"), cfg({ live: true }))).rejects.toThrow(/publisher/);
  });
});

describe("stat card", () => {
  const pngSize = (b: Buffer) => [b.readUInt32BE(16), b.readUInt32BE(20)];
  it("renders a 1200×675 PNG, the same bytes every time", async () => {
    const f = panelCands[0].fact;
    const spec = cardSpec(f, { site: ORIGIN, mint: null });
    const a = await renderCardPng(spec), b = await renderCardPng(spec);
    expect(a.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    expect(pngSize(a)).toEqual([CARD_W, CARD_H]);
    expect(a.equals(b)).toBe(true);
  }, 20_000);
  it("shows only glyphs the bundled font has", () => {
    for (const f of [...panelCands.map((c) => c.fact), ...syntheticFacts()]) {
      const s = cardSpec(f, { site: ORIGIN });
      expect(JSON.stringify(s)).not.toMatch(/[→∞≤≥]/);
      expect(s.eli5.length).toBeLessThan(220);
    }
  });
});

describe("X client", () => {
  const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
  it("uploads the image as multipart and posts it with the media id", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const f = vi.fn(async (url: string, init: RequestInit) => { calls.push({ url, init }); return ok({ data: { id: url === X_MEDIA ? "m1" : "p1" } }); });
    const id = await uploadImage("tok", Buffer.from([1, 2, 3]), f as never);
    expect(id).toBe("m1");
    const fd = calls[0].init.body as FormData;
    expect(fd.get("media_category")).toBe("tweet_image");
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe("Bearer tok");
    expect(await createPost("tok", "hello", ["m1"], f as never)).toBe("p1");
    expect(calls[1].url).toBe(X_TWEETS);
    expect(JSON.parse(String(calls[1].init.body))).toEqual({ text: "hello", media: { media_ids: ["m1"] } });
  });
  it("refreshes an expiring token and saves the new refresh token without printing it", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xtok-"));
    const store = new TokenStore(path.join(dir, "t.json"));
    store.write({ access_token: "old", refresh_token: "r1", expires_at: Date.now() + 60_000 });
    const f = vi.fn(async (url: string, init: RequestInit) => {
      expect(url).toBe(X_TOKEN);
      expect(String((init.headers as Record<string, string>).Authorization)).toMatch(/^Basic /);
      expect(String(init.body)).toContain("grant_type=refresh_token");
      return ok({ access_token: "new", refresh_token: "r2", expires_in: 7200 });
    });
    expect(await accessToken({ clientId: "cid", clientSecret: "sec" }, store, f as never)).toBe("new");
    expect(store.read()!.refresh_token).toBe("r2");
    // a fresh token is used without a refresh
    expect(await accessToken({ clientId: "cid", clientSecret: "sec" }, store, f as never)).toBe("new");
    expect(f).toHaveBeenCalledTimes(1);
  });
  it("does not echo tokens in errors", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xtok-"));
    const store = new TokenStore(path.join(dir, "t.json"));
    store.write({ access_token: "old", refresh_token: "SECRET-REFRESH", expires_at: 0 });
    const f = vi.fn(async () => new Response(JSON.stringify({ error: "invalid_request" }), { status: 400 }));
    await expect(accessToken({ clientId: "cid", clientSecret: "sec" }, store, f as never)).rejects.toThrow(/invalid_request/);
    await accessToken({ clientId: "cid", clientSecret: "sec" }, store, f as never).catch((e) => expect(String(e)).not.toContain("SECRET"));
  });
  it("asks for the scopes needed to post with an image, with PKCE S256", () => {
    const { challenge } = pkce();
    const u = new URL(authorizeUrl({ clientId: "cid", clientSecret: "s" }, "http://127.0.0.1:8789/x/callback", "st", challenge));
    expect(u.origin + u.pathname).toBe("https://x.com/i/oauth2/authorize");
    expect(u.searchParams.get("scope")).toBe("tweet.read tweet.write users.read media.write offline.access");
    expect(u.searchParams.get("code_challenge_method")).toBe("S256");
  });
});

describe("committed panel", () => {
  it("every candidate is model-confidence, postable and has a unique key", () => {
    const keys = new Set<string>();
    for (const c of panelCands) {
      expect(c.fact.confidence).not.toBe("reduced");
      expect(postable(c.fact.type)).toBe(true);
      expect(keys.has(c.key)).toBe(false);
      keys.add(c.key);
    }
    expect(candidatesFrom(panelInputs(panel)).length).toBe(panelCands.length);
  });
});
