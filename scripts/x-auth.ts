/**
 * One-time X authorization for the TailDrop bot account (OAuth 2.0 Authorization Code with PKCE).
 *
 *   npm run x:auth
 *
 * 1. Reads X_CLIENT_ID and X_CLIENT_SECRET from .env (OAuth 2.0 keys of the X app).
 * 2. Listens on http://127.0.0.1:8789/x/callback (X_REDIRECT_URI overrides; it must match the callback URL
 *    registered in the app's User authentication settings exactly).
 * 3. Prints an authorize link: open it while signed in to the account that should post, and approve.
 * 4. Exchanges the code and saves the tokens to <X_STATE_DIR>/x-tokens.json. Tokens are never printed.
 */
import "dotenv/config";
import http from "node:http";
import crypto from "node:crypto";
import path from "node:path";
import { credsFromEnv, pkce, authorizeUrl, exchangeCode, TokenStore, X_SCOPES } from "../src/xpost/x-client.js";
import { configFromEnv } from "../src/xpost/autopost.js";

const creds = credsFromEnv();
if (!creds) {
  console.error("Set X_CLIENT_ID and X_CLIENT_SECRET in .env first (docs/X_AUTOPOST.md, Going live).");
  process.exit(1);
}
const redirect = new URL(process.env.X_REDIRECT_URI ?? "http://127.0.0.1:8789/x/callback");
const store = new TokenStore(path.join(configFromEnv().stateDir, "x-tokens.json"));
const { verifier, challenge } = pkce();
const state = crypto.randomBytes(16).toString("hex");

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url ?? "/", redirect);
  if (u.pathname !== redirect.pathname) { res.writeHead(404).end(); return; }
  if (u.searchParams.get("state") !== state) { res.writeHead(400).end("State mismatch: start again with npm run x:auth."); return; }
  const code = u.searchParams.get("code");
  if (!code) { res.writeHead(400).end(`No code: ${u.searchParams.get("error") ?? "denied"}`); return; }
  try {
    const t = await exchangeCode(creds, code, verifier, redirect.toString());
    store.write(t);
    res.writeHead(200, { "Content-Type": "text/plain" }).end("TailDrop is authorized to post. You can close this tab.");
    console.log(`Saved X tokens to ${store.file} (scopes: ${t.scope ?? X_SCOPES.join(" ")}).`);
  } catch (e) {
    res.writeHead(500).end((e as Error).message);
    console.error((e as Error).message);
  }
  server.close();
});
server.listen(Number(redirect.port || 80), redirect.hostname, () => {
  console.log("Open this link while signed in to the X account that should post, and approve:\n");
  console.log(authorizeUrl(creds, redirect.toString(), state, challenge));
  console.log(`\nWaiting on ${redirect} (the code is valid for 30 seconds after you approve).`);
});
