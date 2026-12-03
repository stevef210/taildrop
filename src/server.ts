import "dotenv/config";
import express from "express";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { ExitQuorumService } from "./service.js";

const svc = new ExitQuorumService();
const app = express();
const here = path.dirname(fileURLToPath(import.meta.url));

const n = (v: unknown, d?: number) => (v === undefined || v === "" ? d : Number(v));
const wrap = (fn: (req: express.Request) => Promise<unknown>) => async (req: express.Request, res: express.Response) => {
  try {
    res.json(await fn(req));
  } catch (e) {
    console.error(e);
    res.status(400).json({ error: (e as Error).message });
  }
};

app.get("/api/status", wrap(() => svc.status()));

app.get("/api/discover", wrap((req) => svc.discover(n(req.query.min, 10_000)!, n(req.query.max, 2_000_000)!, Math.min(50, n(req.query.limit, 20)!))));

app.get("/api/pool/:address", wrap((req) =>
  svc.analyze({
    pool: String(req.params.address),
    sell: req.query.sell ? String(req.query.sell) : undefined,
    eps: n(req.query.eps, 0.05)!,
    size: n(req.query.size),
    sizeUsd: n(req.query.sizeUsd),
    reference: req.query.ref === "market" ? "market" : "pool",
    verify: req.query.verify === "1",
  }),
));

app.get("/api/venues/:mint", wrap((req) => svc.venues(String(req.params.mint))));
app.get("/api/context/:address", wrap((req) => svc.context(String(req.params.address), req.query.sell ? String(req.query.sell) : undefined)));
app.get("/api/trending", wrap(async () => svc.cg.trendingPools("24h").then((p) => p.filter((x) => x.dex === "meteora"))));

app.get("/api/compare", wrap(async (req) => {
  const eps = n(req.query.eps, 0.05)!;
  const sizeUsd = n(req.query.sizeUsd, 1000)!;
  const pools = req.query.pools
    ? String(req.query.pools).split(",").filter(Boolean).slice(0, 25)
    : await svc.discover(n(req.query.min, 20_000)!, n(req.query.max, 1_000_000)!, Math.min(25, n(req.query.limit, 12)!));
  return { eps, sizeUsd, rows: await svc.compare(pools, eps, sizeUsd) };
}));

// Static web app (built by `npm run build:web`)
const webDist = path.resolve(here, "../web/dist");
if (fs.existsSync(webDist)) {
  app.use(express.static(webDist));
  app.get(/^\/(?!api).*/, (_req, res) => res.sendFile(path.join(webDist, "index.html")));
}

const port = n(process.env.PORT, 8787)!;
app.listen(port, () => console.log(`Exit Quorum listening on http://localhost:${port}`));
