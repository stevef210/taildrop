import { describe, expect, it } from "vitest";
import { classifyAsset, poolAssetTags, NO_REDEMPTION_IMPLIED } from "../src/asset-kind.js";
import type { CoinFacts, CoinGecko, PoolSummary } from "../src/data/coingecko.js";

// categories and platforms as CoinGecko's /coins/solana/contract/{mint} returned them (cached 2026-12-04)
const coin = (id: string, assetPlatformId: string | null, categories: string[]): CoinFacts => ({ id, assetPlatformId, categories });
const NVDAX = coin("nvidia-xstock", "arbitrum-one", ["Tokenized Assets", "Solana Ecosystem", "Tokenized Stocks", "Real World Assets (RWA)", "BackedFi xStocks Ecosystem"]);
const DJT = coin("trump-media-technology-group-corp-common-stock-backpack-securities", "solana", ["Tokenized Assets", "Solana Ecosystem", "Real World Assets (RWA)", "Backpack Securities Ecosystem"]);
const ANTHROPIC_PRE = coin("anthropic-prestocks-2", "solana", ["Tokenized Assets", "Solana Ecosystem", "Real World Assets (RWA)", "Solana Token-2022", "PreStocks Ecosystem", "Tokenized Pre-IPO Stocks"]);
const GOLDX = coin("gold-xstock", "arbitrum-one", ["Tokenized Assets", "Solana Ecosystem", "Real World Assets (RWA)", "Tokenized Exchange-Traded Funds (ETFs)", "BackedFi xStocks Ecosystem"]);
const HYPE = coin("wormhole-bridged-hype", "unichain", ["Solana Ecosystem", "Wormhole Assets", "Base Ecosystem", "Bridged-Tokens", "Unichain Ecosystem"]);
const ZEC = coin("omnibridge-bridged-zcash-solana", "solana", []);
const AAVE = coin("aave", "ethereum", ["Decentralized Finance (DeFi)", "Solana Ecosystem", "Ethereum Ecosystem"]);
const BONK = coin("bonk", "solana", ["Solana Ecosystem", "Meme", "Ethereum Ecosystem", "Dog-Themed"]);
const GOLD_SOL = coin("gold-11", "solana", ["Solana Ecosystem", "Real World Assets (RWA)"]);

describe("classifyAsset", () => {
  it("names tokenized stocks from CoinGecko's categories, public and pre-IPO", () => {
    expect(classifyAsset(NVDAX).kind).toBe("tokenized-stock");
    expect(classifyAsset(DJT).kind).toBe("tokenized-stock");
    expect(classifyAsset(ANTHROPIC_PRE)).toMatchObject({ kind: "tokenized-stock", evidence: "CoinGecko category" });
    expect(classifyAsset(ANTHROPIC_PRE).why).toMatch(/^CoinGecko category: Tokenized Pre-IPO Stocks\./);
  });
  it("never implies a redemption right from a tokenized-stock or tokenized-asset category", () => {
    for (const c of [NVDAX, DJT, ANTHROPIC_PRE, GOLDX]) {
      const t = classifyAsset(c);
      expect(t.why).toContain(NO_REDEMPTION_IMPLIED);
      expect(t.why).not.toMatch(/can (also )?be redeemed|may (also )?be redeemed/i);
    }
  });
  it("keeps tokenized ETFs apart from stocks, and checks tokenized before the home chain", () => {
    expect(classifyAsset(GOLDX).kind).toBe("tokenized-asset");
  });
  it("marks coins from another chain by category, coin id or home platform", () => {
    expect(classifyAsset(HYPE)).toMatchObject({ kind: "bridged", why: "CoinGecko category: Bridged-Tokens", evidence: "CoinGecko category" });
    expect(classifyAsset(ZEC)).toMatchObject({ kind: "bridged", why: "CoinGecko coin id omnibridge-bridged-zcash-solana", evidence: "CoinGecko coin record" });
    expect(classifyAsset(AAVE)).toMatchObject({ kind: "bridged", why: "CoinGecko lists it as issued on ethereum", evidence: "CoinGecko coin record" });
    expect(classifyAsset(coin("near", null, [])).why).toBe("CoinGecko lists it as another chain's own coin");
  });
  it("leaves Solana tokens untagged, even when they are bridged out or called RWA", () => {
    expect(classifyAsset(BONK)).toMatchObject({ kind: "solana", evidence: "CoinGecko coin record" });
    expect(classifyAsset(GOLD_SOL).kind).toBe("solana");
  });
  it("treats USDC, USDT, EURC and PYUSD as Solana tokens: their issuers mint them on Solana, not through a bridge", () => {
    for (const id of ["usd-coin", "tether", "euro-coin", "paypal-usd"]) expect(classifyAsset(coin(id, "ethereum", ["Stablecoins"])).kind).toBe("solana");
    // a bridged copy is still bridged
    expect(classifyAsset(coin("wormhole-bridged-usdc", "solana", ["Bridged-Tokens"])).kind).toBe("bridged");
  });
  it("uses the token's own name only when CoinGecko has no coin", () => {
    // wNEAR's "From another chain" rests on its name alone: the tag says so
    expect(classifyAsset(null, { name: "Wrapped NEAR fungible token", symbol: "wNEAR" })).toMatchObject({ kind: "bridged", evidence: "name suggests wrapped (unverified)" });
    expect(classifyAsset(null, { name: "Wrapped SOL", symbol: "SOL" })).toMatchObject({ kind: "unlisted", evidence: "unknown" });
    expect(classifyAsset(null, { name: "TheMuskToken", symbol: "MUSK" }).kind).toBe("unlisted");
  });
});

describe("poolAssetTags", () => {
  const pool = (address: string, base: string, quote: string, baseSymbol: string, quoteSymbol: string): PoolSummary =>
    ({ address, name: `${baseSymbol} / ${quoteSymbol}`, dex: "meteora", baseToken: base, quoteToken: quote, baseSymbol, quoteSymbol } as PoolSummary);
  it("looks each mint up once and tags both sides of every pool CoinGecko returns", async () => {
    const cg = { poolsMulti: async () => [pool("P1", "mNVDA", "mSOL", "NVDAx", "SOL"), pool("P2", "mBONK", "mSOL", "Bonk", "SOL")] } as unknown as CoinGecko;
    const looked: string[] = [];
    const coins: Record<string, CoinFacts | null> = { mNVDA: NVDAX, mBONK: BONK, mSOL: coin("wrapped-solana", "solana", []) };
    const out = await poolAssetTags(cg, ["P1", "P2", "P3"], async (m) => { looked.push(m); return coins[m] ?? null; });
    expect(looked.sort()).toEqual(["mBONK", "mNVDA", "mSOL"]);
    expect(Object.keys(out).sort()).toEqual(["P1", "P2"]);
    expect(out.P1.base).toMatchObject({ symbol: "NVDAx", tag: { kind: "tokenized-stock" } });
    expect(out.P2.quote.tag.kind).toBe("solana");
  });
  it("leaves out a pool whose coin lookup failed instead of guessing", async () => {
    const cg = { poolsMulti: async () => [pool("P1", "mX", "mSOL", "X", "SOL")] } as unknown as CoinGecko;
    const out = await poolAssetTags(cg, ["P1"], async (m) => { if (m === "mX") throw new Error("CoinGecko 500"); return null; });
    expect(out).toEqual({});
  });
});
