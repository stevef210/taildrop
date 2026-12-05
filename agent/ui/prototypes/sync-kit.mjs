// Copies the shared kit into every prototype so each page stays one self-contained file (no build step to view).
// Rewrites only what sits between the markers:
//   /*BASE:start*/ … /*BASE:end*/       inside a <style>: ../kit/base.css
//   /*KIT:start*/ … /*KIT:end*/         inside a <script>: ../kit/kit.js + data.js + panels.js
// Run after editing anything in agent/ui/kit: node agent/ui/prototypes/sync-kit.mjs
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const kit = (f) => readFileSync(join(here, '../kit', f), 'utf8').trim();
const base = kit('base.css');
const js = ['kit.js', 'data.js', 'panels.js'].map(kit).join('\n');

for (const f of readdirSync(here).filter((n) => n.endsWith('.html'))) {
  const p = join(here, f);
  let s = readFileSync(p, 'utf8');
  const before = s;
  s = s.replace(/\/\*BASE:start\*\/[\s\S]*?\/\*BASE:end\*\//, () => `/*BASE:start*/\n${base}\n/*BASE:end*/`);
  s = s.replace(/\/\*KIT:start\*\/[\s\S]*?\/\*KIT:end\*\//, () => `/*KIT:start*/\n${js}\n/*KIT:end*/`);
  if (s !== before) { writeFileSync(p, s); console.log('synced', f, (Buffer.byteLength(s) / 1024).toFixed(1) + ' KB'); }
}
