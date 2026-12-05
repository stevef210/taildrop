// Verbatim copy of agent/observe/rpc-guard.ts at claude/undertow-observe-7f9b9d commit ca6e5af (read with git show, not merged).
// Keep in step with that file; Phase 4 integration should import it instead.
/**
 * Read-only RPC guard. Undertow only reads chain state: every JSON-RPC call the Connection makes (HTTP single and
 * batch requests, and websocket calls) is checked against an allowlist of read methods before it reaches the
 * network; anything else throws. The guard sits on the Connection's own request functions, so it also covers
 * code that calls them directly (src/data/meteora.ts gpaWithContext uses _rpcRequest).
 */
import type { Connection } from "@solana/web3.js";

/** Methods Undertow may send today. */
export const READ_METHODS = new Set(["getProgramAccounts", "getMultipleAccounts", "getAccountInfo", "getSlot"]);
/** Read methods planned for later phases (transaction history). Not allowed until a caller passes them explicitly. */
export const LATER_READ_METHODS = ["getSignaturesForAddress", "getTransaction"] as const;

export class BlockedRpcMethodError extends Error {
  constructor(readonly method: string) { super(`Undertow is read-only: RPC method "${method}" is not on the allowlist`); }
}

const check = (allowed: Set<string>, method: unknown) => {
  if (typeof method !== "string" || !allowed.has(method)) throw new BlockedRpcMethodError(String(method));
};

/** Wrap a Connection in place (and return it) so only `allowed` methods can be sent. */
export function guardConnection<C extends Connection>(conn: C, allowed: Iterable<string> = READ_METHODS): C {
  const ok = new Set(allowed);
  const c = conn as any;
  if (c.__undertowGuard) return conn;
  const single = c._rpcRequest, batch = c._rpcBatchRequest;
  if (typeof single !== "function" || typeof batch !== "function") throw new Error("rpc-guard: this @solana/web3.js Connection has no _rpcRequest/_rpcBatchRequest to guard");
  // async: a blocked call rejects like a failed request does, it does not throw synchronously
  c._rpcRequest = async (method: string, args: unknown[]) => { check(ok, method); return single.call(conn, method, args); };
  c._rpcBatchRequest = async (requests: Array<{ methodName: string; args: unknown[] }>) => { for (const r of requests) check(ok, r?.methodName); return batch.call(conn, requests); };
  const ws = c._rpcWebSocket;
  if (ws) {
    // subscriptions are not used: no websocket method is allowed
    ws.call = (method: string) => Promise.reject(new BlockedRpcMethodError(`websocket:${method}`));
    ws.notify = (method: string) => Promise.reject(new BlockedRpcMethodError(`websocket:${method}`));
  }
  Object.defineProperty(c, "__undertowGuard", { value: [...ok], enumerable: false });
  return conn;
}
