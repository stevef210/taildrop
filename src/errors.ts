/**
 * Errors with an HTTP meaning, thrown below the server (service, data loaders) and answered by
 * src/server.ts with their status, a stable `code`, and Retry-After when there is one.
 */
export class HttpError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly details: Record<string, unknown> = {}, readonly retryAfterSec?: number) {
    super(message);
    this.name = "HttpError";
  }
  body() { return { error: this.message, code: this.code, ...this.details }; }
}

/** The request's parameters are invalid: answered with 400 before any RPC or CoinGecko call. */
export class BadRequestError extends HttpError {
  constructor(readonly issues: Array<{ field: string; message: string }>) {
    super(400, "bad_request", `Invalid request: ${issues.map((i) => i.message).join(" ")}`, { issues });
    this.name = "BadRequestError";
  }
}

/** The analysis worker's queue is full: answered with 503 and Retry-After instead of queueing without bound. */
export class BusyError extends HttpError {
  constructor(queued: number, limit: number, retryAfterSec = 15) {
    super(503, "busy", `The server is busy (${queued} analyses queued, limit ${limit}). Please retry in about ${retryAfterSec} s.`, { queued, limit }, retryAfterSec);
    this.name = "BusyError";
  }
}

/** The pool has more position and limit-order accounts than this deployment analyzes. */
export class PoolTooLargeError extends HttpError {
  constructor(pool: string, accounts: number, limit: number) {
    super(422, "pool_too_large", `This pool has ${accounts.toLocaleString("en-US")} position and limit-order accounts; this deployment analyzes pools with at most ${limit.toLocaleString("en-US")}.`, { pool, accounts, limit });
    this.name = "PoolTooLargeError";
  }
}

/** position + limit-order accounts a pool may have before it is refused (env MAX_POOL_ACCOUNTS) */
export const maxPoolAccounts = () => {
  const v = Number(process.env.MAX_POOL_ACCOUNTS);
  return Number.isFinite(v) && v > 0 ? v : 5000;
};
