/**
 * Why does CoinGecko's composition differ from the chain? For a DLMM pool, compare the
 * reserve token accounts (what an indexer reading balances sees) with the amounts
 * actually in bins, and for Token-2022 mints read the withheld transfer fees held in
 * the reserve account (counted in its balance, never tradable).
 *
 *   npx tsx scripts/composition-check.ts <pool> [...]
 */
import "dotenv/config";
import { PublicKey } from "@solana/web3.js";
import { getAccount, getTransferFeeAmount, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { createConnection } from "../src/data/rpc.js";
import { loadPoolSnapshot } from "../src/data/meteora.js";
import { CoinGecko } from "../src/data/coingecko.js";

async function main() {
  const { conn } = createConnection(process.env.RPC_URL ?? "https://api.mainnet-beta.solana.com");
  const cg = new CoinGecko();
  for (const pool of process.argv.slice(2)) {
    const snap = await loadPoolSnapshot(conn, pool);
    const lb: any = (snap as any).dlmm.lbPair;
    const [cgPool] = await cg.poolsMulti([pool]);
    for (const [side, t, reserve] of [["X", snap.tokenX, lb.reserveX], ["Y", snap.tokenY, lb.reserveY]] as const) {
      const program = t.isToken2022 ? TOKEN_2022_PROGRAM_ID : TOKEN_PROGRAM_ID;
      const acct = await getAccount(conn, new PublicKey(reserve), "confirmed", program);
      const scale = 10 ** t.decimals;
      const balance = Number(acct.amount) / scale;
      const withheld = t.isToken2022 ? Number(getTransferFeeAmount(acct)?.withheldAmount ?? 0n) / scale : 0;
      let lp = 0n, lo = 0n;
      for (const b of snap.bins.values()) { lp += side === "X" ? b.amountX : b.amountY; lo += side === "X" ? b.orderAmountX : b.orderAmountY; }
      const inBins = Number(lp) / scale;
      console.log(`   limit-order amount ${(Number(lo) / scale).toFixed(4)} (${((Number(lo) / Number(lp)) * 100).toFixed(2)}% of bin amount)`);
      const cgBal = cgPool?.ext ? (cgPool.baseToken === t.mint ? cgPool.ext.baseBalance : cgPool.ext.quoteBalance) : null;
      const r = (a: number | null, b: number) => (a == null || !b ? "–" : `${((a / b - 1) * 100).toFixed(2)}%`);
      console.log(`${pool.slice(0, 8)} ${side} ${t.mint.slice(0, 6)}${t.isToken2022 ? " (Token-2022)" : ""}: reserve ${balance.toFixed(4)} · in bins ${inBins.toFixed(4)} (${r(inBins, balance)} vs reserve) · withheld fees ${withheld.toFixed(4)} · CoinGecko ${cgBal?.toFixed(4) ?? "–"} (${r(cgBal, balance)} vs reserve, ${r(cgBal, inBins)} vs bins)`);
    }
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
