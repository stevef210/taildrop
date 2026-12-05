/**
 * The latest complete collector cycle as a small ranked table, for the landing page
 * (served by GET /api/panel-latest, so the tiles are filled before any live scan).
 *
 *   npx tsx scripts/panel-latest.ts [--size 2000] [--eps 0.05] [--days 2]
 *                                   [--cycle <ISO time>] [--retrieved-until <ISO time>]
 *                                   [--dir data/collector] [--out reports/panel-latest.json]
 * Reads the newest --days daily files of <dir>/*.jsonl (with --cycle: that cycle's UTC day and the next),
 * writes <out>. Without --cycle the newest complete cycle is used, so a later run gives a later table; to
 * rebuild a published file, pass its `cycle` (and `source.retrievedUntil`, when set).
 *
 * One row per pool: if a pool was written twice in the cycle, the newest schema wins, then the
 * latest timestamp. Only collector fields are used (reserve, depth, worst-exit depth, Q, the
 * largest-LP Q and HHI): no predictive study, no raw CoinGecko holder data. The table logic is
 * scripts/lib/panel-latest.ts.
 */
import fs from "node:fs";
import path from "node:path";
import { panelFiles, panelLatest, type PanelRow, type CollectorStatus } from "./lib/panel-latest.js";

const arg = (k: string, d: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const SIZE = Number(arg("size", "2000")), EPS = Number(arg("eps", "0.05"));
const dir = arg("dir", "data/collector");
const out = arg("out", "reports/panel-latest.json");
const CYCLE = arg("cycle", "") || null, RETRIEVED_UNTIL = arg("retrieved-until", "") || null;

// Only the newest daily files: the latest complete cycle is at most a day old with a 30-minute cadence, and
// the second file covers a cycle that started before midnight UTC. Reading every day would grow without bound.
const DAYS = Math.max(2, Number(arg("days", "2")));
const files = panelFiles(fs.readdirSync(dir), DAYS, CYCLE);
const rows: PanelRow[] = files.flatMap((f) =>
  fs.readFileSync(path.join(dir, f), "utf8").split("\n").filter(Boolean).flatMap((l) => { try { return [JSON.parse(l) as PanelRow]; } catch { return []; } }));
if (!rows.length) throw new Error(`no collector rows in ${dir}`);

// A cycle is complete once a later cycle has started, or the collector reports itself idle after it.
let status: CollectorStatus = {};
try { status = JSON.parse(fs.readFileSync(path.join(dir, "status.json"), "utf8")); } catch { /* no status file */ }

const table = panelLatest(rows, status, { sizeUsd: SIZE, eps: EPS, cycle: CYCLE, retrievedUntil: RETRIEVED_UNTIL }, files);
const result = { cycle: table.cycle, sizeUsd: table.sizeUsd, eps: table.eps, generatedAt: new Date().toISOString(), pools: table.pools, source: table.source };
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify(result, null, 1) + "\n");
const ok = table.pools.filter((p) => !("error" in p));
console.log(`${out}: cycle ${table.cycle}, ${ok.length} pools (${table.pools.length - ok.length} failed)`);
