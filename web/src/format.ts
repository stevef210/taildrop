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
