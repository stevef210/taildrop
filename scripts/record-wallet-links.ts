/**
 * Record wallet links (src/wallet-links.ts) for each committed recording, as examples/<dir>/wallets.json,
 * so a recorded page shows them with no Solana or CoinGecko call.
 *
 *   npx tsx scripts/record-wallet-links.ts [dir ...]
 *
 * The wallets are the recording's Exit Anatomy common wallets (src/wallet-pick.ts). "Here" is the
 * committed baselines of the pool plus the recording itself (present = a controller in its
 * certificate); "elsewhere" and the account kind are read from Solana when this script runs, and
 * stamped with that time and slot; pool names come from CoinGecko.
 */
import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { PublicKey } from "@solana/web3.js";
import { createConnection } from "../src/data/rpc.js";
import { CoinGecko } from "../src/data/coingecko.js";
import { walletDlmmAccounts } from "../src/data/meteora.js";
import { anatomyFromCertificate } from "../src/anatomy.js";
import { SnapshotHistory } from "../src/history.js";
import { WALLET_LINKS_FORMAT, LINK_NOTES, presence, otherPools, accountKind, loadNexus, firstSeen, type WalletLinks } from "../src/wallet-links.js";
import { linkWallets } from "../src/wallet-pick.js";

const { conn } = createConnection(process.env.RPC_URL ?? "https://api.mainnet-beta.solana.com");
const cg = new CoinGecko();
const history = new SnapshotHistory("__no_history__", "baselines");
const nexus = loadNexus();
const only = process.argv.slice(2);

for (const dir of fs.readdirSync("examples").sort()) {
  if (only.length && !only.includes(dir)) continue;
  const mf = path.join("examples", dir, "manifest.json"), cf = path.join("examples", dir, "certificate.json");
  if (!fs.existsSync(mf) || !fs.existsSync(cf)) continue;
  const m = JSON.parse(fs.readFileSync(mf, "utf8")), cert = JSON.parse(fs.readFileSync(cf, "utf8"));
  const an = anatomyFromCertificate(cert, { maxMs: 120_000 });
  const ids = linkWallets(an);
  const holders = new Set<string>(cert.market.controllers.map((c: { id: string }) => c.id));
  const reads = [
    ...history.list(m.pool).filter((e) => Date.parse(e.at) < Date.parse(m.read.fetchedAt)).map((e) => ({ at: e.at, source: e.source, slot: e.slot ?? null, snap: history.load(e) })),
    { at: m.read.fetchedAt, source: "recording" as const, slot: m.read.slot ?? null, holders },
  ];
  const accounts: Array<Awaited<ReturnType<typeof walletDlmmAccounts>> & { readAt: string }> = [];
  for (const id of ids) accounts.push({ ...(await walletDlmmAccounts(conn, id)), readAt: new Date().toISOString() });
  const otherIds = [...new Set(accounts.flatMap((a) => a.accounts.map((x) => x.pool)))].filter((p) => p !== m.pool);
  const names = new Map<string, string>();
  for (let i = 0; i < otherIds.length; i += 50) for (const p of await cg.poolsMulti(otherIds.slice(i, i + 50)).catch(() => [])) names.set(p.address, p.name);
  const infos = ids.length ? await conn.getMultipleAccountsInfo(ids.map((w) => new PublicKey(w)), { dataSlice: { offset: 0, length: 0 } }) : [];
  const out: WalletLinks = {
    format: WALLET_LINKS_FORMAT, pool: m.pool, source: "recorded", computedAt: new Date().toISOString(),
    wallets: ids.map((id, i) => {
      const here = presence(reads, id);
      return {
        id, account: accountKind(infos[i] ? infos[i]!.owner.toBase58() : null, PublicKey.isOnCurve(new PublicKey(id).toBytes())), here, firstSeen: firstSeen(here),
        elsewhere: { at: accounts[i].readAt, slot: accounts[i].slot, pools: otherPools(accounts[i].accounts, m.pool, names) },
        nexus: nexus.byOwner.get(id) ?? null,
      };
    }),
    nexusStudy: nexus.byOwner.size ? { at: nexus.at, pools: nexus.pools, listed: nexus.byOwner.size, minShare: nexus.minShare, complete: nexus.complete } : null,
    notes: LINK_NOTES,
  };
  fs.writeFileSync(path.join("examples", dir, "wallets.json"), JSON.stringify(out, null, 2) + "\n");
  console.log(`${dir}: Q ${an.quorum.Q}, ${ids.length} wallets, ${out.wallets.map((w) => `${w.id.slice(0, 4)} ${w.account?.kind} first ${w.firstSeen?.slice(0, 16)} +${w.elsewhere!.pools.length} pools${w.nexus ? " nexus" : ""}`).join("; ")}`);
}
