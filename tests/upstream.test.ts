/**
 * Upstream services that answer with an HTML page where JSON was expected (an overloaded public
 * RPC, a CDN error or challenge page). Before this, web3.js and the CoinGecko client JSON-parsed the
 * page and a cohort-scan row failed with "Unexpected token '<', "<!DOCTYPE "... is not valid JSON".
 * Now the page is retried like a 5xx, and a persistent one gives a plain message naming the service.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createConnection, looksLikeHtml } from "../src/data/rpc.js";
import { CoinGecko } from "../src/data/coingecko.js";

const HTML = "<!DOCTYPE html><html><body>502 Bad Gateway</body></html>";
const html = () => new Response(HTML, { status: 200, headers: { "content-type": "text/html" } });

afterEach(() => vi.unstubAllGlobals());

describe("HTML where JSON was expected", () => {
  it("recognizes an HTML page, not a JSON body", () => {
    expect(looksLikeHtml(HTML)).toBe(true);
    expect(looksLikeHtml("  \n<html>")).toBe(true);
    expect(looksLikeHtml('{"jsonrpc":"2.0","result":1}')).toBe(false);
    expect(looksLikeHtml("")).toBe(false);
  });

  it("Solana RPC: an HTML page is retried and the next JSON answer is used", async () => {
    let calls = 0;
    vi.stubGlobal("fetch", vi.fn(async (_url: unknown, init: any) => {
      calls++;
      if (calls === 1) return html();
      const { id } = JSON.parse(init.body);
      return new Response(JSON.stringify({ jsonrpc: "2.0", id, result: 4242 }), { status: 200, headers: { "content-type": "application/json" } });
    }));
    const { conn, stats } = createConnection("http://rpc.test/", { maxRetries: 3 });
    expect(await conn.getSlot()).toBe(4242);
    expect(calls).toBe(2);
    expect(stats.retries).toBe(1);
  });

  it("Solana RPC: a page that keeps coming back fails with a plain message, not a JSON parse error", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => html()));
    const { conn, stats } = createConnection("http://rpc.test/", { maxRetries: 1 });
    const err = await conn.getSlot().then(() => null, (e: Error) => e);
    expect(err).not.toBe(null);
    expect(err!.message).toContain("web page instead of JSON");
    expect(err!.message).not.toContain("Unexpected token");
    expect(stats.failures).toBe(1);
  });

  it("CoinGecko: an HTML page is retried and the next JSON answer is used", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cg-"));
    const prev = process.env.CACHE_DIR;
    process.env.CACHE_DIR = dir;
    try {
      let calls = 0;
      vi.stubGlobal("fetch", vi.fn(async () => (++calls === 1 ? html() : new Response(JSON.stringify({ data: { ok: 1 } }), { status: 200 }))));
      const cg = new CoinGecko("test-key", "pro" as any, 0);
      expect(await cg.get("/networks/solana/pools/x")).toEqual({ data: { ok: 1 } });
      expect(calls).toBe(2);
    } finally {
      process.env.CACHE_DIR = prev;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
