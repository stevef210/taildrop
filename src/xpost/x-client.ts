/**
 * Minimal X API v2 client for one bot account: OAuth 2.0 user context (Authorization Code with PKCE,
 * confidential client), media upload, create post. No SDK: three endpoints and node:crypto.
 *
 * Why OAuth 2.0: OAuth 1.0a is disabled for newly created apps (docs.x.com, OAuth 2.0 page, read
 * 2026-12-04; the developer console says the same for apps created on or after Dec 1, 2026).
 *
 * Tokens: the access token lasts about two hours; with the `offline.access` scope X also returns a refresh
 * token. Each refresh may return a new refresh token, so the newest one is always written back to the token
 * file (never printed, never committed: it lives in the state directory, which is gitignored).
 *
 * Endpoints (docs.x.com/x-api/..., read 2026-12-04):
 * - authorize: https://x.com/i/oauth2/authorize
 * - token:     POST https://api.x.com/2/oauth2/token (Basic auth with client id and secret)
 * - media:     POST https://api.x.com/2/media/upload (multipart: media, media_category=tweet_image) → data.id
 * - post:      POST https://api.x.com/2/tweets ({ text, media: { media_ids } }) → data.id
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const X_AUTHORIZE = "https://x.com/i/oauth2/authorize";
export const X_TOKEN = "https://api.x.com/2/oauth2/token";
export const X_MEDIA = "https://api.x.com/2/media/upload";
export const X_TWEETS = "https://api.x.com/2/tweets";
export const X_SCOPES = ["tweet.read", "tweet.write", "users.read", "media.write", "offline.access"];

export interface XAppCreds { clientId: string; clientSecret: string }
export interface XTokens { access_token: string; refresh_token?: string; expires_at: number; scope?: string }

type Fetch = typeof fetch;

export function credsFromEnv(env: NodeJS.ProcessEnv = process.env): XAppCreds | null {
  const clientId = env.X_CLIENT_ID?.trim(), clientSecret = env.X_CLIENT_SECRET?.trim();
  return clientId && clientSecret ? { clientId, clientSecret } : null;
}

const b64url = (b: Buffer) => b.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** PKCE verifier and S256 challenge */
export function pkce() {
  const verifier = b64url(crypto.randomBytes(32));
  return { verifier, challenge: b64url(crypto.createHash("sha256").update(verifier).digest()) };
}

export function authorizeUrl(creds: XAppCreds, redirectUri: string, state: string, challenge: string): string {
  const q = new URLSearchParams({
    response_type: "code", client_id: creds.clientId, redirect_uri: redirectUri, scope: X_SCOPES.join(" "),
    state, code_challenge: challenge, code_challenge_method: "S256",
  });
  return `${X_AUTHORIZE}?${q}`;
}

const basic = (c: XAppCreds) => `Basic ${Buffer.from(`${encodeURIComponent(c.clientId)}:${encodeURIComponent(c.clientSecret)}`).toString("base64")}`;

async function tokenRequest(creds: XAppCreds, body: Record<string, string>, f: Fetch): Promise<XTokens> {
  const r = await f(X_TOKEN, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Authorization: basic(creds) },
    body: new URLSearchParams({ ...body, client_id: creds.clientId }),
  });
  const j = await r.json().catch(() => ({})) as Record<string, unknown>;
  if (!r.ok || typeof j.access_token !== "string") {
    // never echo tokens; X's error fields are safe to show
    throw new Error(`X token request failed (${r.status}): ${String(j.error ?? "")} ${String(j.error_description ?? "")}`.trim());
  }
  return {
    access_token: j.access_token,
    refresh_token: typeof j.refresh_token === "string" ? j.refresh_token : body.refresh_token,
    expires_at: Date.now() + 1000 * (Number(j.expires_in) || 7200),
    scope: typeof j.scope === "string" ? j.scope : undefined,
  };
}

export const exchangeCode = (creds: XAppCreds, code: string, verifier: string, redirectUri: string, f: Fetch = fetch) =>
  tokenRequest(creds, { grant_type: "authorization_code", code, redirect_uri: redirectUri, code_verifier: verifier }, f);

export const refreshTokens = (creds: XAppCreds, refreshToken: string, f: Fetch = fetch) =>
  tokenRequest(creds, { grant_type: "refresh_token", refresh_token: refreshToken }, f);

/** Token file in the state directory, written with owner-only permissions where the OS supports it. */
export class TokenStore {
  constructor(readonly file: string) {}
  read(): XTokens | null {
    try { return JSON.parse(fs.readFileSync(this.file, "utf8")) as XTokens; } catch { return null; }
  }
  write(t: XTokens) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(t), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }
}

/** A valid access token: refreshed (and the new tokens saved) when less than 5 minutes remain. */
export async function accessToken(creds: XAppCreds, store: TokenStore, f: Fetch = fetch): Promise<string> {
  const t = store.read();
  if (!t) throw new Error(`No X tokens at ${store.file}. Run "npm run x:auth" once to authorize the TailDrop account.`);
  if (t.expires_at - Date.now() > 5 * 60_000) return t.access_token;
  if (!t.refresh_token) throw new Error(`X access token expired and no refresh token is stored. Run "npm run x:auth" again.`);
  const n = await refreshTokens(creds, t.refresh_token, f);
  store.write(n);
  return n.access_token;
}

async function xError(r: Response, what: string): Promise<Error> {
  const body = await r.text().catch(() => "");
  return new Error(`X ${what} failed (${r.status}): ${body.slice(0, 400)}`);
}

/** POST /2/media/upload (one-shot, images up to 5 MB) → media id */
export async function uploadImage(token: string, png: Buffer, f: Fetch = fetch): Promise<string> {
  const form = new FormData();
  form.append("media", new Blob([new Uint8Array(png)], { type: "image/png" }), "card.png");
  form.append("media_category", "tweet_image");
  const r = await f(X_MEDIA, { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: form });
  if (!r.ok) throw await xError(r, "media upload");
  const j = await r.json() as { data?: { id?: string } };
  if (!j.data?.id) throw new Error("X media upload returned no data.id");
  return j.data.id;
}

/** POST /2/tweets → post id */
export async function createPost(token: string, text: string, mediaIds: string[], f: Fetch = fetch): Promise<string> {
  const r = await f(X_TWEETS, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(mediaIds.length ? { text, media: { media_ids: mediaIds } } : { text }),
  });
  if (!r.ok) throw await xError(r, "create post");
  const j = await r.json() as { data?: { id?: string } };
  if (!j.data?.id) throw new Error("X create post returned no data.id");
  return j.data.id;
}
