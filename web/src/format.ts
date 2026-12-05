export function usd(x: number | null | undefined, digits = 0): string {
  if (x === null || x === undefined || !isFinite(x)) return "—";
  const a = Math.abs(x);
  if (a >= 1e9) return `$${(x / 1e9).toFixed(1)}B`;
  if (a >= 1e6) return `$${(x / 1e6).toFixed(1)}M`;
  if (a >= 1e4) return `$${(x / 1e3).toFixed(1)}K`;
  if (a >= 1) return `$${x.toLocaleString("en-US", { maximumFractionDigits: digits })}`;
  // a caller asking for digits wants a price: keep significant figures even below a cent
  if (digits > 0 && a > 0) return `$${Number(x.toPrecision(Math.min(digits, 4))).toLocaleString("en-US", { maximumSignificantDigits: Math.min(digits, 4), maximumFractionDigits: 20 })}`;
  if (a < 0.005) return "$0";
  return `$${x.toFixed(2)}`;
}

/** usd() for axis ticks: round steps read "$600K" and "$1M", not "$600.0K" and "$1.0M". */
export function usdTick(x: number): string {
  return usd(x).replace(/\.0(?=[KMB]$)/, "");
}

export function num(x: number | null | undefined, sig = 4): string {
  if (x === null || x === undefined || !isFinite(x)) return "—";
  const a = Math.abs(x);
  if (a >= 1e9) return `${(x / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `${(x / 1e6).toFixed(2)}M`;
  if (a >= 1e4) return `${(x / 1e3).toFixed(1)}K`;
  if (a >= 100) return x.toLocaleString("en-US", { maximumFractionDigits: 0 });
  return Number(x.toPrecision(sig)).toLocaleString("en-US", { maximumSignificantDigits: sig });
}

export function pct(x: number | null | undefined, digits = 1): string {
  if (x === null || x === undefined || !isFinite(x)) return "—";
  return `${(x * 100).toFixed(digits)}%`;
}

export function short(addr: string, n = 4): string {
  return addr.length > 2 * n + 1 ? `${addr.slice(0, n)}…${addr.slice(-n)}` : addr;
}

export function quorumText(q: number | null | undefined): string {
  if (q === undefined) return "—";
  if (q === null || q === Infinity) return "∞";
  return String(q);
}

/**
 * How long before a read a wallet last touched one of its positions (the program's lastUpdatedAt, unix seconds):
 * "<1 h", "5 h", "12 d", "4 mo". null when unknown (older stored reads carry no lastUpdatedAt).
 */
export function touchedBefore(ts: number | null | undefined, readAt: string): { text: string; title: string } | null {
  if (ts === null || ts === undefined || !(ts > 0)) return null;
  const read = Date.parse(readAt) / 1000;
  if (!isFinite(read)) return null;
  const s = Math.max(0, read - ts), h = s / 3600, d = h / 24;
  const text = h < 1 ? "<1 h" : h < 48 ? `${Math.round(h)} h` : d < 60 ? `${Math.round(d)} d` : `${Math.round(d / 30.44)} mo`;
  const when = new Date(ts * 1000).toISOString().slice(0, 16).replace("T", " ");
  return { text, title: `Last touched one of its positions ${when} UTC (the position account's lastUpdatedAt), ${text} before this read` };
}

/** "Dec 4, 17:39 UTC": the site's one date format */
export const utcShort = (iso: string) => `${new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "UTC" })} UTC`;
