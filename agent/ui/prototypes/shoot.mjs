// Screenshots every prototype at desktop and phone width, light and dark, with headless Edge or Chrome.
// Needs the static server: node agent/ui/serve.mjs 5178   then: node agent/ui/prototypes/shoot.mjs
// `node agent/ui/prototypes/shoot.mjs live` shoots Shareware Lab reading the store instead (files d-live-*.png).
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, 'screens');
mkdirSync(out, { recursive: true });
const browser = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/chromium', '/usr/bin/google-chrome'
].find(existsSync);
if (!browser) throw new Error('no Edge or Chrome found');
const base = process.env.UI_BASE || 'http://localhost:5178/prototypes/';
const pages = [
  ['a-cracktro', ''], ['b-tidepool', ''], ['c-nfo', ''], ['d-shareware-lab', 'hypotheses'], ['d-shareware-lab', 'experiments'], ['d-shareware-lab', 'rejected'],
  ['d-shareware-lab', ''], ['e-decora-deck', ''], ['about-undertow', '']
];
const sizes = [['desktop', '1440,1100'], ['phone', '440,1480']];
const only = process.argv[2];
const isLive = only === 'live';
// live views: [page, hash, desktop height] (long views get a taller window)
const livePages = [['d-shareware-lab', '', 1300], ['d-shareware-lab', 'rankings', 2600], ['d-shareware-lab', 'health', 2300], ['d-shareware-lab', 'logs', 1300],
  ['d-shareware-lab', 'hypotheses', 900], ['d-shareware-lab', 'books', 900], ['d-shareware-lab', 'models', 900],
  // the Decora skin (View → Skin) over the same live data
  ['d-shareware-lab', '', 1400, 'decora'], ['d-shareware-lab', 'rankings', 1400, 'decora'], ['d-shareware-lab', 'health', 2400, 'decora'], ['d-shareware-lab', 'logs', 1300, 'decora']];
for (const [page, hash, h, skin] of isLive ? livePages : pages) {
  if (only && !isLive && !page.includes(only)) continue;
  for (const [sz, win0] of sizes) for (const theme of ['light', 'dark']) {
    if (page === 'about-undertow' && theme === 'light') continue; // the About window is dark by design
    if (isLive && sz === 'phone' && hash && hash !== 'health') continue; // phones: home and health only
    const win = isLive && sz === 'desktop' && h ? `1440,${h}` : win0;
    const name = `${isLive ? 'd-live' + (skin ? '-' + skin : '') : page}${hash ? '-' + hash : ''}-${sz}-${theme}.png`;
    const url = `${base}${page}.html?theme=${theme}${isLive ? '&skin=' + (skin || 'lab') : ''}${hash ? '#' + hash : ''}`;
    // phones: headless windows cannot be 390px wide, so frame the page in a 390px iframe
    const target = sz === 'phone' ? `${base}screens/phone-frame.html?src=${encodeURIComponent(url)}` : url;
    execFileSync(browser, [
      '--headless=new', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=1',
      `--user-data-dir=${join(tmpdir(), 'undertow-shoot')}`, `--window-size=${win}`, `--virtual-time-budget=${isLive ? 4000 : 1500}`,
      `--screenshot=${join(out, name)}`, target
    ], { stdio: 'ignore' });
    console.log(name);
  }
}
