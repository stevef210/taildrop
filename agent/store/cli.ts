/**
 * Undertow store CLI.
 *
 *   npx tsx agent/store/cli.ts migrate                       create or upgrade the store
 *   npx tsx agent/store/cli.ts stats                         row counts, schema version, recent runs
 *   npx tsx agent/store/cli.ts backfill [--collector <dir>]  ingest baselines/, examples/, reports/ (and collector
 *                                                            history only when its directory is passed explicitly)
 *   npx tsx agent/store/cli.ts asof <pool> <iso-time>        feature values knowable at that time
 *
 * --db <file> overrides the store file (default agent/data/undertow.sqlite or UNDERTOW_DB).
 */
import { openStore } from "./db.js";
import { backfillAll } from "./backfill.js";

const args = process.argv.slice(2);
const val = (n: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
const pos = args.filter((a, i) => !a.startsWith("--") && !(i > 0 && args[i - 1].startsWith("--")));
const cmd = pos[0];
const store = openStore(val("db"));

if (cmd === "migrate") {
  console.log(`store ${store.file} at schema ${store.schemaVersion()}`);
} else if (cmd === "stats") {
  console.log(JSON.stringify({ file: store.file, schema: store.schemaVersion(), counts: store.counts(), runs: store.db.prepare("SELECT id, kind, status, started_at, ended_at FROM runs ORDER BY started_at DESC LIMIT 10").all() }, null, 2));
} else if (cmd === "backfill") {
  const r = await backfillAll(store, { collectorDir: val("collector") });
  console.log(JSON.stringify(r, null, 2));
} else if (cmd === "asof") {
  const [, pool, at] = pos;
  if (!pool || !at) { console.error("asof <pool> <iso-time>"); process.exit(2); }
  for (const r of store.featuresAsOf(pool, new Date(at).toISOString())) console.log(`${r.name}@${r.version} ${r.params_key || "-"} = ${JSON.stringify(r.value).slice(0, 120)}  (available ${r.available_at})`);
} else {
  console.error("commands: migrate | stats | backfill [--collector <dir>] | asof <pool> <iso-time>");
  process.exit(2);
}
store.close();
