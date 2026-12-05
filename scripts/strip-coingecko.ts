/**
 * The repository side of CoinGecko retention (src/cg-retention.ts): write copies of the committed recordings
 * with CoinGecko's own figures removed, exactly as the server serves them after 24 h. It never writes into
 * examples/: pass --out <dir> (a new or empty directory), review the copies, and replace the committed files only
 * once that is decided.
 *
 *   npx tsx scripts/strip-coingecko.ts --out <dir> [--examples examples]
 *
 * Untouched: certificate.json (its digest binds the prices a result was computed at), architect.json,
 * wallets.json, series.json, manifest.json. passport.json gets a recomputed digest for the stripped document.
 * reports/panel-latest.json and reports/matched-markets*.json are not handled here: their reserves are inputs to
 * rankings and pair selection, so dropping them is a regeneration decision, not a copy.
 */
import fs from "node:fs";
import path from "node:path";
import { redactRecorded } from "../src/cg-retention.js";

const arg = (k: string, d: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const SRC = path.resolve(arg("examples", "examples"));
const OUT = arg("out", "");
if (!OUT) throw new Error("--out <dir> is required (this script never writes into examples/)");
const out = path.resolve(OUT);
if (out === SRC || out.startsWith(SRC + path.sep)) throw new Error("--out must be outside the examples directory");
if (fs.existsSync(out) && fs.readdirSync(out).length) throw new Error(`--out ${out} is not empty`);

const CG_FILES = ["pool", "changes", "context", "venues", "token", "passport"];
let n = 0;
for (const dir of fs.readdirSync(SRC).filter((d) => fs.existsSync(path.join(SRC, d, "manifest.json"))).sort()) {
  fs.mkdirSync(path.join(out, dir), { recursive: true });
  for (const name of CG_FILES) {
    const file = path.join(SRC, dir, `${name}.json`);
    if (!fs.existsSync(file)) continue;
    const before = fs.readFileSync(file, "utf8");
    const after = JSON.stringify(redactRecorded(name, JSON.parse(before)));
    fs.writeFileSync(path.join(out, dir, `${name}.json`), after);
    console.log(`${dir}/${name}.json: ${before.length} → ${after.length} bytes`);
    n++;
  }
}
console.log(`${n} files written under ${out}; examples/ unchanged`);
