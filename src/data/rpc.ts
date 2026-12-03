/**
 * Solana connection with a polite, retrying fetch.
 *
 * Public RPC endpoints throttle bursts (and getProgramAccounts in particular).
 * Requests are queued with a concurrency cap and minimum spacing, and
 * transient failures (network errors, 429, 5xx) are retried with backoff.
 */
import { Connection } from "@solana/web3.js";

export interface RpcStats { requests: number; retries: number; failures: number }

export function createConnection(url: string, opts: { concurrency?: number; minSpacingMs?: number; maxRetries?: number } = {}) {
  const concurrency = opts.concurrency ?? (url.includes("mainnet-beta.solana.com") ? 2 : 8);
  const minSpacing = opts.minSpacingMs ?? (url.includes("mainnet-beta.solana.com") ? 120 : 0);
  const maxRetries = opts.maxRetries ?? 5;
  const stats: RpcStats = { requests: 0, retries: 0, failures: 0 };
  let active = 0;
  let last = 0;
  const waiters: Array<() => void> = [];

  const acquire = async () => {
    while (active >= concurrency) await new Promise<void>((r) => waiters.push(r));
    active++;
    const wait = last + minSpacing - Date.now();
    last = Math.max(Date.now(), last + minSpacing);
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  };
  const release = () => {
    active--;
    waiters.shift()?.();
  };

  const politeFetch = async (input: any, init?: any): Promise<Response> => {
    for (let attempt = 0; ; attempt++) {
      await acquire();
      stats.requests++;
      try {
        const res = await fetch(input, { ...init, signal: AbortSignal.timeout(45_000) });
        if ((res.status === 429 || res.status >= 500) && attempt < maxRetries) {
          stats.retries++;
          release();
          await new Promise((r) => setTimeout(r, 500 * 2 ** attempt + Math.random() * 250));
          continue;
        }
        release();
        return res;
      } catch (e) {
        release();
        if (attempt >= maxRetries) {
          stats.failures++;
          throw e;
        }
        stats.retries++;
        await new Promise((r) => setTimeout(r, 500 * 2 ** attempt + Math.random() * 250));
      }
    }
  };

  const conn = new Connection(url, { commitment: "confirmed", fetch: politeFetch as any, disableRetryOnRateLimit: true });
  return { conn, stats };
}
