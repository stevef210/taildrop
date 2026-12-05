// Builds every Ebb file from code: vector SVGs, pixel SVGs, pixel PNGs (1x and 8x) and an NFO block-art file.
// No dependencies. Run: node agent/ui/mascot/make-mascot.mjs
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const ctx = { globalThis: {} };
ctx.globalThis = ctx;
vm.runInNewContext(readFileSync(join(here, '../kit/kit.js'), 'utf8'), ctx);
const UT = ctx.UT;
mkdirSync(join(here, 'px'), { recursive: true });

// ---- PNG writer (RGBA, filter 0) ----
const CRC = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
function crc32(buf) { let c = -1; for (const b of buf) c = CRC[(c ^ b) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; }
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(grid, colors, s) {
  const w = grid[0].length * s, h = grid.length * s, raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0;
    for (let x = 0; x < w; x++) {
      const c = grid[(y / s) | 0][(x / s) | 0], hex = c !== '.' && colors[c];
      const o = y * (w * 4 + 1) + 1 + x * 4;
      if (hex) { raw[o] = parseInt(hex.slice(1, 3), 16); raw[o + 1] = parseInt(hex.slice(3, 5), 16); raw[o + 2] = parseInt(hex.slice(5, 7), 16); raw[o + 3] = 255; }
    }
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

// ---- NFO block art: two pixel rows per text line, outline pixels only ----
function nfo(grid) {
  const dark = (x, y) => y < grid.length && 'KSP'.includes(grid[y][x]);
  const fill = (x, y) => y < grid.length && grid[y][x] !== '.' && !'KSP'.includes(grid[y][x]);
  const lines = [];
  for (let y = 0; y < grid.length; y += 2) {
    let l = '';
    for (let x = 0; x < grid[0].length; x++) {
      const a = dark(x, y), b = dark(x, y + 1);
      l += a && b ? '█' : a ? '▀' : b ? '▄' : (fill(x, y) || fill(x, y + 1)) ? '░' : ' ';
    }
    lines.push(l.replace(/\s+$/, ''));
  }
  return lines;
}

// ---- vector Ebb ----
const K = '#0d1b2a';
function vector(state) {
  const l = UT.LURE[state];
  const lure = l[0], halo = l[1], acc = l[2];
  const eye = {
    idle: `<circle cx="176" cy="122" r="18" fill="#f4fbff" stroke="${K}" stroke-width="5"/><circle cx="182" cy="124" r="8" fill="${K}"/><circle cx="185" cy="119" r="3" fill="#fff"/>`,
    think: `<circle cx="176" cy="122" r="18" fill="#f4fbff" stroke="${K}" stroke-width="5"/><circle cx="181" cy="113" r="8" fill="${K}"/><circle cx="184" cy="109" r="3" fill="#fff"/><path d="M158 112 q18 -10 36 0" fill="none" stroke="${K}" stroke-width="5" stroke-linecap="round"/>`,
    warn: `<circle cx="176" cy="122" r="21" fill="#f4fbff" stroke="${K}" stroke-width="5"/><circle cx="178" cy="122" r="4" fill="${K}"/>`,
    fail: `<circle cx="176" cy="122" r="18" fill="#f4fbff" stroke="${K}" stroke-width="5"/><path d="M167 113 l18 18 M185 113 l-18 18" stroke="${K}" stroke-width="5" stroke-linecap="round"/>`,
    party: `<path d="M160 128 q16 -20 32 0" fill="none" stroke="${K}" stroke-width="6" stroke-linecap="round"/>`,
    decora: `<circle cx="176" cy="122" r="18" fill="#f4fbff" stroke="${K}" stroke-width="5"/><circle cx="182" cy="124" r="8" fill="${K}"/><circle cx="185" cy="119" r="3" fill="#fff"/>`
  }[state];
  const mouth = state === 'fail'
    ? `<path d="M186 164 q10 -8 20 0" fill="none" stroke="${K}" stroke-width="5" stroke-linecap="round"/>`
    : state === 'party'
      ? `<path d="M182 156 q12 18 26 -2 z" fill="${K}" stroke="${K}" stroke-width="4" stroke-linejoin="round"/><path d="M190 158 l4 7 l4 -6 z" fill="#f4fbff"/>`
      : `<path d="M184 160 q12 7 22 -3" fill="none" stroke="${K}" stroke-width="5" stroke-linecap="round"/><path d="M192 163 l4 8 l4 -6 z" fill="#f4fbff" stroke="${K}" stroke-width="2" stroke-linejoin="round"/>`;
  const extras = {
    idle: '',
    think: `<g fill="none" stroke="#4fb3d9" stroke-width="4"><circle cx="120" cy="60" r="7"/><circle cx="100" cy="38" r="5"/><circle cx="88" cy="20" r="3"/></g>
      <text x="48" y="74" font-family="ui-monospace,Consolas,monospace" font-weight="700" font-size="44" fill="${acc}" stroke="${K}" stroke-width="2">?</text>`,
    warn: `<path d="M150 70 q-9 14 0 20 q9 -6 0 -20 z" fill="#c4f7ff" stroke="${K}" stroke-width="3"/>
      <path d="M58 30 l22 40 h-44 z" fill="${acc}" stroke="${K}" stroke-width="4" stroke-linejoin="round"/><path d="M58 44 v12" stroke="${K}" stroke-width="5" stroke-linecap="round"/><circle cx="58" cy="63" r="3" fill="${K}"/>`,
    fail: `<g fill="none" stroke="#8b97a5" stroke-width="4" stroke-linecap="round"><path d="M214 24 q-8 -6 0 -12 q8 -6 0 -12"/><path d="M232 30 q-6 -5 0 -10"/></g>
      <path d="M206 44 l6 6 l-4 4 l6 6" fill="none" stroke="${K}" stroke-width="3"/>
      <rect x="28" y="30" width="58" height="26" fill="#ff5a5a" stroke="${K}" stroke-width="4"/><text x="57" y="50" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-weight="700" font-size="17" fill="#fff">ERR</text>`,
    party: `<g stroke="${K}" stroke-width="2"><rect x="40" y="30" width="10" height="10" fill="#c8f25a" transform="rotate(20 45 35)"/><rect x="90" y="16" width="8" height="12" fill="#ff6fb5" transform="rotate(-25 94 22)"/><rect x="238" y="96" width="9" height="9" fill="#5ee7ff"/><rect x="20" y="96" width="8" height="8" fill="#ffb020" transform="rotate(35 24 100)"/><circle cx="132" cy="30" r="5" fill="#c8f25a"/></g>
      <g transform="rotate(-8 70 220)"><rect x="14" y="196" width="128" height="34" rx="3" fill="#fff" stroke="#ff6fb5" stroke-width="4"/><text x="78" y="219" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-weight="700" font-size="16" fill="#d0357f">FALSIFIED ✓</text></g>`,
    decora: `<g stroke="${K}" stroke-width="3"><rect x="150" y="56" width="16" height="8" rx="3" fill="#ffd1ec" transform="rotate(-30 158 60)"/><rect x="162" y="40" width="16" height="8" rx="3" fill="#fff27a" transform="rotate(-20 170 44)"/>
      <path d="M118 92 l5 10 l11 1 l-8 7 l3 11 l-11 -6 l-10 6 l3 -11 l-8 -7 l11 -1 z" fill="#fff27a"/>
      <path d="M150 100 l3 6 l7 1 l-5 4 l2 7 l-7 -4 l-6 4 l2 -7 l-5 -4 l7 -1 z" fill="#b98cff"/>
      <path d="M106 182 c-6 -8 -18 -2 -12 8 l12 10 l12 -10 c6 -10 -6 -16 -12 -8 z" fill="#ff8fd0"/></g>`
  }[state];
  const glow = halo ? `<circle cx="214" cy="48" r="34" fill="url(#glow-${state})"/>` : '';
  const title = { idle: 'Ebb, idle', think: 'Ebb, thinking', warn: 'Ebb, warning', fail: 'Ebb, experiment failed', party: 'Ebb, celebrating a falsified hypothesis', decora: 'Ebb in decora clips' }[state];
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" width="256" height="256" role="img">
  <title>${title}</title>
  <defs>
    <radialGradient id="glow-${state}"><stop offset="0" stop-color="${halo || lure}" stop-opacity=".95"/><stop offset=".45" stop-color="${lure}" stop-opacity=".45"/><stop offset="1" stop-color="${lure}" stop-opacity="0"/></radialGradient>
    <linearGradient id="skin-${state}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2387ab"/><stop offset="1" stop-color="#1b6f8f"/></linearGradient>
    <clipPath id="bodyclip-${state}"><ellipse cx="136" cy="140" rx="76" ry="60"/></clipPath>
  </defs>
  <path d="M0 8 q16 -6 32 0 t32 0 t32 0 t32 0 t32 0 t32 0 t32 0 t32 0" fill="none" stroke="#8fd3ea" stroke-width="3" opacity=".7"/>
  <path d="M72 140 L20 92 L42 140 L20 188 Z" fill="#2b93b0" stroke="${K}" stroke-width="6" stroke-linejoin="round"/>
  <ellipse cx="136" cy="140" rx="76" ry="60" fill="url(#skin-${state})"/>
  <g clip-path="url(#bodyclip-${state})">
    <ellipse cx="146" cy="204" rx="96" ry="44" fill="#8fe0d0"/>
    <g fill="none" stroke="#14566f" stroke-width="5" stroke-linecap="round">
      <path d="M84 110 q16 -8 32 0 t32 0"/><path d="M68 140 q14 -7 28 0 t28 0"/><path d="M98 166 q12 -6 24 0"/>
    </g>
  </g>
  <ellipse cx="118" cy="102" rx="38" ry="12" fill="#ffffff" opacity=".16" clip-path="url(#bodyclip-${state})"/>
  <path d="M132 168 q-28 4 -38 28 q24 -4 44 -16 z" fill="#2b93b0" stroke="${K}" stroke-width="5" stroke-linejoin="round"/>
  <ellipse cx="136" cy="140" rx="76" ry="60" fill="none" stroke="${K}" stroke-width="7"/>
  ${eye}
  ${mouth}
  <path d="M150 82 C 146 46, 176 26, 204 40" fill="none" stroke="${K}" stroke-width="7" stroke-linecap="round"/>
  <path d="M150 82 C 146 46, 176 26, 204 40" fill="none" stroke="#4a86a3" stroke-width="3" stroke-linecap="round"/>
  ${glow}
  <circle cx="214" cy="48" r="12" fill="${lure}" stroke="${K}" stroke-width="4"/>
  ${halo ? '<circle cx="210" cy="44" r="3.5" fill="#fff"/>' : ''}
  <g fill="none" stroke="#4fb3d9" stroke-width="4" stroke-linecap="round" opacity=".85">
    <path d="M40 226 q20 -8 40 0 t40 0 t40 0 t40 0 t40 0"/><path d="M40 226 l10 -7 M40 226 l10 7"/>
    <path d="M70 244 q20 -8 40 0 t40 0 t40 0 t40 0"/><path d="M70 244 l10 -7 M70 244 l10 7"/>
  </g>
  ${extras}
</svg>
`;
}

const nfoOut = [];
for (const s of UT.STATES) {
  const grid = UT.ebbGrid(s), colors = UT.ebbColors(s);
  if (grid.some((r) => r.length !== 32) || grid.length !== 32) throw new Error('grid size ' + s);
  writeFileSync(join(here, `ebb-${s}.svg`), vector(s));
  writeFileSync(join(here, 'px', `ebb-${s}.svg`), UT.gridToSVG(grid, colors, 8, 'Ebb, ' + s + ' (pixel)') + '\n');
  writeFileSync(join(here, 'px', `ebb-${s}.png`), png(grid, colors, 8));
  writeFileSync(join(here, 'px', `ebb-${s}@1x.png`), png(grid, colors, 1));
  nfoOut.push(`  -- ${s} --`, ...nfo(grid).map((l) => '  ' + l), '');
}
writeFileSync(join(here, 'px', 'ebb.nfo.txt'), nfoOut.join('\n'));
console.log('wrote', UT.STATES.length, 'states');
