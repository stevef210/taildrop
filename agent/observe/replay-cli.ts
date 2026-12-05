/**
 * Replay checks on a real store (Phase 2). The store given is never written: it is opened read-only and copied
 * (VACUUM INTO) to a temporary folder, and every check runs on copies, so this is safe on a store a running
 * observer is writing (migrations apply to the copies only).
 *
 *   npx tsx agent/observe/replay-cli.ts replay  --db <file> [--as-of <iso>]       recompute every stored value; report mismatches and leaks
 *   npx tsx agent/observe/replay-cli.ts leakage --db <file> [--every-hours 12] [--max-cutoffs 6]
 *       cutoffs from the first value on: delete everything knowable after the cutoff, recompute what is left, and
 *       check the truncated store equals the full store as of the cutoff
 *   npx tsx agent/observe/replay-cli.ts hash    --db <file> [--as-of <iso>]       value hash (compare two runs of the same inputs)
 *
 * --legacy-lineage: for stores written before Phase 2 (input_obs holds only the snapshot), infer each value's previous
 * read by the loop's rule so "what changed" values can be replayed (counted as inferredPrev).
 *
 * Exit code 1 when a replay finds a mismatch or a leak. Read-only; no network, no .env.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Store } from "../store/db.js";
import { loadFeatures } from "./registry.js";
import { replayFeatures, truncatedCopy, valueHash, type ReplayResult } from "./replay.js";

const [cmd, ...args] = process.argv.slice(2);
const val = (n: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
const src = val("db");
if (!cmd || !src || !["replay", "leakage", "hash"].includes(cmd)) { console.error("usage: replay|leakage|hash --db <file> [--as-of <iso>] [--every-hours 12] [--max-cutoffs 6]"); process.exit(2); }
if (!fs.existsSync(src)) { console.error(`${src}: no such store`); process.exit(2); }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "undertow-replay-"));
const ro = new DatabaseSync(src, { readOnly: true });
const copyOf = (t: string, name: string) => { const f = path.join(tmp, name); truncatedCopy({ db: ro }, f, t); return new Store(f); };
const FAR = "9999-12-31T23:59:59.999Z";
const brief = (r: ReplayResult) => ({ checked: r.checked, identical: r.identical, mismatched: r.mismatched, leaks: r.leaks.length, skipped: r.skipped, ...(legacy ? { inferredPrev: r.inferredPrev } : {}) });
const legacy = args.includes("--legacy-lineage");
let bad = false;

try {
  const defs = await loadFeatures();
  if (cmd === "hash") {
    const s = copyOf(FAR, "full.sqlite");
    console.log(JSON.stringify(valueHash(s, val("as-of"))));
    s.db.close();
  } else if (cmd === "replay") {
    const s = copyOf(val("as-of") ?? FAR, "full.sqlite");
    const r = replayFeatures(s, defs, { legacyLineage: legacy });
    console.log(JSON.stringify({ ...brief(r), firstMismatches: r.mismatches.slice(0, 10), firstLeaks: r.leaks.slice(0, 10) }, null, 2));
    bad = r.mismatched > 0 || r.leaks.length > 0;
    s.db.close();
  } else {
    const span = ro.prepare("SELECT min(available_at) AS a, max(available_at) AS b FROM features").get() as any;
    if (!span?.a) { console.log("no feature values"); process.exit(0); }
    const every = Number(val("every-hours") ?? 12) * 3_600_000, maxCuts = Number(val("max-cutoffs") ?? 6);
    const cuts: string[] = [];
    for (let t = Date.parse(span.a) + every; t < Date.parse(span.b) && cuts.length < maxCuts; t += every) cuts.push(new Date(t).toISOString());
    const full = copyOf(FAR, "full.sqlite");
    const out: any[] = [];
    for (const [i, t] of cuts.entries()) {
      const s = copyOf(t, `cut-${i}.sqlite`);
      const r = replayFeatures(s, defs, { legacyLineage: legacy });
      const same = valueHash(s).hash === valueHash(full, t).hash;
      out.push({ cutoff: t, ...brief(r), sameAsFullStoreAsOfCutoff: same });
      bad ||= r.mismatched > 0 || r.leaks.length > 0 || !same;
      s.db.close();
      console.error(`cutoff ${t}: ${r.identical}/${r.checked} identical, ${r.leaks.length} leaks`);
    }
    console.log(JSON.stringify(out, null, 2));
    full.db.close();
  }
} finally {
  ro.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}
process.exit(bad ? 1 : 0);
