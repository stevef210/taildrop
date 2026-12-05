/**
 * The pool route for an address that is not a Meteora DLMM pool: a token mint lists its DLMM pools (CoinGecko
 * /api/venues), anything else says plainly what was pasted. No pool layout, tabs or raw decoder errors.
 */
import { useEffect, useState } from "react";
import { api, type PoolSummary } from "./api";
import { short, usd } from "./format";

export const SOLANA_ADDR = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/** API codes the pool page answers with this view (src/address-kind.ts) */
export const NOT_A_POOL_CODES = new Set(["token_mint", "not_dlmm_pool", "not_found"]);

function TokenPools({ mint }: { mint: string }) {
  const [pools, setPools] = useState<PoolSummary[] | null>(null);
  const [err, setErr] = useState(false);
  useEffect(() => {
    let cancel = false;
    api.venues(mint).then((r) => { if (!cancel) setPools(r.pools.filter((p) => p.supported)); }).catch(() => { if (!cancel) setErr(true); });
    return () => { cancel = true; };
  }, [mint]);
  if (err) return <p className="sub">Its pools could not be looked up right now. Paste one of its Meteora DLMM pool addresses instead.</p>;
  if (!pools) return <div className="busy"><span className="spinner" />Looking up this token's Meteora DLMM pools on CoinGecko…</div>;
  if (!pools.length) return <p className="sub">CoinGecko lists no Meteora DLMM pool for this token, so there is no pool here for TailDrop to read.</p>;
  return (
    <>
      <p className="sub">Its Meteora DLMM pools, from CoinGecko, largest first. Pick one to see how many LP wallets could stop your sale.</p>
      <ul className="not-pool-list">
        {[...pools].sort((a, b) => (b.reserveUsd ?? 0) - (a.reserveUsd ?? 0)).slice(0, 8).map((p) => (
          <li key={p.address}>
            <a href={`#/pool/${p.address}?sell=${mint}`}><b>{p.name}</b></a>
            <span className="faint"> {short(p.address)}</span>
            {p.reserveUsd !== null && <span className="muted"> · CoinGecko reserve {usd(p.reserveUsd)}</span>}
          </li>
        ))}
      </ul>
    </>
  );
}

export function NotAPool({ address, code, message }: { address: string; code: string; message?: string | null }) {
  const valid = SOLANA_ADDR.test(address);
  const shown = address.length > 60 ? `${address.slice(0, 60)}…` : address;
  return (
    <div className="stack not-pool">
      <div className="crumbs"><a href="#/">Pools</a><span aria-hidden>›</span><span className="here">{valid ? short(address, 6) : "Not an address"}</span></div>
      <section className="panel" role="status">
        <h1>{code === "token_mint" ? "That's a token, not a pool" : valid ? "Not a Meteora DLMM pool" : "That isn't a Solana address"}</h1>
        <p className="lede">
          {!valid
            ? <>"{shown}" isn't a Solana address. A pool or token address is 32 to 44 letters and digits, such as one copied from Solscan or CoinGecko.</>
            : code === "token_mint" ? "You pasted a token's address. TailDrop reads one pool at a time: the LP wallets of that pool, and whether they could stop your sale."
            : message ?? "TailDrop reads Meteora DLMM pools only."}
        </p>
        {code === "token_mint" && <TokenPools mint={address} />}
        <p className="sub">Or <a href="#/">search the ranked pools by token name</a>, or open one of the examples there.</p>
      </section>
    </div>
  );
}
