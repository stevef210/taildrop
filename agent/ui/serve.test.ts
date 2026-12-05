/** The control centre's HTTP server: localhost only, static files stay under agent/ui, a bad request never crashes it. */
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { createUiServer, localHost, resolveStatic } from "./serve.mjs";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "undertow-serve-"));
const root = path.join(dir, "ui");
let server: http.Server;
let port = 0;

beforeAll(async () => {
  fs.mkdirSync(path.join(root, "prototypes"), { recursive: true });
  fs.writeFileSync(path.join(root, "prototypes", "index.html"), "<p>ok</p>");
  // a sibling folder whose name starts with the root's name, and a secret next to the root
  fs.mkdirSync(path.join(dir, "ui-private"));
  fs.writeFileSync(path.join(dir, "ui-private", "secret.txt"), "secret");
  fs.writeFileSync(path.join(dir, ".env"), "KEY=secret");
  server = createUiServer({ dbFile: path.join(dir, "missing.sqlite"), killFile: path.join(dir, "KILL"), verifyFile: path.join(dir, "v.json"), root });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as AddressInfo).port;
});
afterAll(async () => {
  await new Promise((r) => server.close(r));
  fs.rmSync(dir, { recursive: true, force: true });
});

/** A raw request, so the path goes out exactly as written (no client-side normalisation of .. or %-escapes). */
function raw(p: string, host = `localhost:${port}`, method = "GET"): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path: p, method, headers: { host } }, (res) => {
      let body = "";
      res.on("data", (c) => (body += c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on("error", reject);
    req.end();
  });
}

describe("static files", () => {
  test("serves files under its root; / goes to the control centre", async () => {
    expect(await raw("/prototypes/")).toMatchObject({ status: 200, body: "<p>ok</p>" });
    expect((await raw("/")).status).toBe(302);
  });
  test("nothing outside the root: .., encoded .., backslashes, a sibling folder with the same prefix", async () => {
    for (const p of ["/../.env", "/%2e%2e/.env", "/..%5c.env", "/..%5cui-private%5csecret.txt", "/../ui-private/secret.txt", "/prototypes/%2e%2e/%2e%2e/.env"]) {
      const r = await raw(p);
      expect(r.status, p).not.toBe(200);
      expect(r.body).not.toMatch(/secret/);
    }
    expect(resolveStatic(root, "/../ui-private/secret.txt")).toBeNull();
    expect(resolveStatic(root, "/..%5cui-private%5csecret.txt")).toBeNull();
    expect(resolveStatic(root, "/a%00.html")).toBeNull();
    expect(resolveStatic(root, "/prototypes/index.html")).toBe(path.join(root, "prototypes", "index.html"));
  });
  test("a malformed %-escape is a 400, and the server keeps answering", async () => {
    expect((await raw("/%E0%A4%A")).status).toBe(400);
    expect((await raw("/%")).status).toBe(400);
    expect((await raw("/prototypes/")).status).toBe(200);
    expect((await raw("/api/state")).status).toBe(503); // the API still answers (the store is missing here)
  });
});

describe("localhost only", () => {
  test("a request addressed to another host name (DNS rebinding) is refused, API included", async () => {
    expect((await raw("/api/state", "evil.example:80")).status).toBe(421);
    expect((await raw("/prototypes/", "attacker.test")).status).toBe(421);
    expect((await raw("/prototypes/", `127.0.0.1:${port}`)).status).toBe(200);
    expect(localHost("localhost")).toBe(true);
    expect(localHost("[::1]:5178")).toBe(true);
    expect(localHost("localhost.evil.example")).toBe(false);
    expect(localHost(undefined)).toBe(false);
  });
  test("the API is read-only: anything but GET or HEAD is refused", async () => {
    for (const m of ["POST", "PUT", "DELETE"]) expect((await raw("/api/state", undefined, m)).status).toBe(405);
    expect((await raw("/prototypes/", undefined, "POST")).status).toBe(405);
  });
});
