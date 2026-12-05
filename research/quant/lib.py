"""
Shared loaders for the quant-anomaly research (docs/research/QUANT-ANOMALIES.md).

Inputs (read-only copies, never committed; data/ is gitignored):
  data/src/collector/2026-12-0{3,4}.jsonl   per-cycle pool rows written by scripts/collector.ts
  data/src/collector/tokens-*.jsonl         per-token risk rows
  data/src/collector/ohlcv/<pool>.json      hourly CoinGecko OHLCV fetched once on 2026-12-02 (Oct 7 - Dec 3)
  data/src/history/<pool>/*.json.gz         full pool snapshots (every position) kept by the server
  data/study/<stamp>/snapshots.jsonl        two full panel reads 29 minutes apart (main checkout, read in place)
  data/src/ohlcv15/<pool>.json              15-minute OHLCV fetched by fetch-ohlcv.ts for the collector window

Nothing here identifies people. Wallet addresses only appear as opaque keys and are truncated in outputs.
"""
from __future__ import annotations

import glob
import gzip
import json
import math
import os
from datetime import datetime, timezone

import numpy as np
import pandas as pd

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
DATA = os.path.join(ROOT, "data", "src")
OUT = os.path.join(ROOT, "research", "quant", "out")
STUDY = os.environ.get("TAILDROP_STUDY_DIR", r"C:/exit quorum/data/study")
os.makedirs(OUT, exist_ok=True)

SIZES = [500, 2000, 10000, 50000]


def iso(s: str) -> float:
    return datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp()


def _eps_block(row: dict, eps: float):
    for e in row.get("eps", []):
        if abs(e["eps"] - eps) < 1e-9:
            return e
    return None


def load_panel() -> pd.DataFrame:
    """One row per (pool, cycle). Columns are flattened; missing schema fields are NaN."""
    recs = []
    for f in sorted(glob.glob(os.path.join(DATA, "collector", "20*.jsonl"))):
        with open(f, encoding="utf8") as fh:
            for line in fh:
                if not line.strip():
                    continue
                r = json.loads(line)
                if r.get("kind") == "token" or "pool" not in r:
                    continue
                cg, ch = r.get("cg") or {}, r.get("chain") or {}
                d = {
                    "pool": r["pool"], "name": r["name"], "base": r.get("baseToken"), "schema": r.get("schema"),
                    "cycle": iso(r["cycle"]), "t": iso(r.get("captureStartedAt") or r["ts"]),
                    "flags": len(r.get("qualityFlags") or []),
                    "reserve": cg.get("reserveUsd"), "vol24": cg.get("volume24hUsd"), "px": cg.get("baseUsd"),
                    "qpx": cg.get("quoteUsd"), "chg24": cg.get("priceChange24h"), "tx24": cg.get("tx24h"),
                    "fdv": cg.get("fdvUsd"), "mcap": cg.get("marketCapUsd"),
                    "buyvol24": cg.get("buyVolume24hUsd"), "sellvol24": cg.get("sellVolume24hUsd"),
                    "lockedPct": cg.get("lockedLiquidityPct"),
                    "side": ch.get("side"), "quoteMint": ch.get("quoteMint"), "slot": ch.get("slot"),
                    "activeId": ch.get("activeId"), "binStep": ch.get("binStep"), "spot": ch.get("spot"),
                    "fee": ch.get("activeFee"), "soldUsd": ch.get("soldUsd"), "ctrl": ch.get("controllers"),
                    "positions": ch.get("positions"), "limitOrders": ch.get("limitOrders"), "hhi": ch.get("hhi"),
                    "top1": ch.get("top1"), "top3": ch.get("top3"), "locked": ch.get("locked"),
                    "progOwned": ch.get("programOwned"), "reserveX": ch.get("reserveX"), "reserveY": ch.get("reserveY"),
                    "down2Usd": ch.get("down2pctUsd"), "quoteTotal": ch.get("quoteTotal"),
                }
                for w in ("m5", "m15", "m30", "h1", "h6", "h24"):
                    d[f"v_{w}"] = (cg.get("volumeUsd") or {}).get(w)
                    d[f"p_{w}"] = (cg.get("priceChangePct") or {}).get(w)
                for k in ("buys", "sells", "buyers", "sellers"):
                    d[f"h1_{k}"] = (cg.get("txH1") or {}).get(k)
                for eps in (0.02, 0.05, 0.10):
                    e = _eps_block(r, eps)
                    tag = f"e{int(round(eps * 100)):02d}"
                    if not e:
                        continue
                    rk = e.get("RkUsd") or []
                    for k in range(min(len(rk), 11)):
                        d[f"{tag}_R{k}"] = rk[k]
                    # naive1 is in sold-token units; convert with R0's unit ratio
                    if e.get("Rk") and e["Rk"][0] and rk:
                        unit = rk[0] / e["Rk"][0]
                        d[f"{tag}_naive1"] = (e.get("naive1") or np.nan) * unit
                    for q in e.get("q", []):
                        d[f"{tag}_Q{q['usd']}"] = q["Q"]
                        d[f"{tag}_M{q['usd']}"] = q.get("margin")
                recs.append(d)
    df = pd.DataFrame(recs)
    df = df.sort_values(["pool", "cycle", "t"]).drop_duplicates(["pool", "cycle"], keep="last").reset_index(drop=True)
    # on-chain log price of the base token in quote units, from the active bin (exact up to one bin)
    df["lp_bin"] = df["activeId"] * np.log1p(df["binStep"] / 1e4)
    df["lpx"] = np.log(df["px"].where(df["px"] > 0))
    df["Q"] = df["e05_Q2000"]
    df["depth"] = df["e05_R0"]
    df["worst1"] = df["e05_R1"]
    return df


def add_lags(df: pd.DataFrame, cols, lags=(1,)) -> pd.DataFrame:
    g = df.groupby("pool", sort=False)
    for c in cols:
        for L in lags:
            df[f"{c}_lag{L}"] = g[c].shift(L)
    return df


def load_tokens() -> pd.DataFrame:
    recs = []
    for f in sorted(glob.glob(os.path.join(DATA, "collector", "tokens-*.jsonl"))):
        with open(f, encoding="utf8") as fh:
            for line in fh:
                if not line.strip():
                    continue
                r = json.loads(line)
                risk = r.get("risk") or {}
                hd = risk.get("holdersDistribution") or {}
                recs.append({
                    "mint": r.get("mint"), "t": iso(r["ts"]), "gtScore": risk.get("gtScore"),
                    "holders": risk.get("holdersCount"), "top10": hd.get("top_10"),
                    "mintAuth": risk.get("mintAuthority"), "freezeAuth": risk.get("freezeAuthority"),
                    "honeypot": risk.get("isHoneypot"), "devPct": risk.get("developerHoldingPct"),
                })
    return pd.DataFrame(recs)


def load_ohlcv(kind="hour") -> dict:
    """pool -> DataFrame[t, o, h, l, c, v]. kind='hour' (Oct 7 - Dec 3) or 'm15' (collector window)."""
    d = os.path.join(DATA, "collector", "ohlcv") if kind == "hour" else os.path.join(DATA, "ohlcv15")
    out = {}
    for f in glob.glob(os.path.join(d, "*.json")):
        a = json.load(open(f))
        if isinstance(a, dict):
            a = a.get("ohlcv") or a.get("rows") or []
        if not a:
            continue
        x = pd.DataFrame(a, columns=["t", "o", "h", "l", "c", "v"]).drop_duplicates("t").sort_values("t").reset_index(drop=True)
        out[os.path.basename(f)[:-5]] = x
    return out


# ---------------------------------------------------------------- full snapshots

def _big(v):
    if isinstance(v, dict) and "$big" in v:
        return int(v["$big"])
    return v


def parse_snapshot(s: dict) -> dict:
    """Per-bin token amounts and each owner's amounts per bin (float, raw units scaled by decimals)."""
    dx, dy = s["tokenX"]["decimals"], s["tokenY"]["decimals"]
    step = s["binStep"]
    bins = {}
    for bid, b in s["bins"]["$map"]:
        bins[int(bid)] = (_big(b["amountX"]), _big(b["amountY"]), _big(b["liquiditySupply"]))
    owners: dict[str, dict[int, list]] = {}
    for p in s["positions"]:
        o = p["owner"]
        lo = p["lowerBinId"]
        for i, sh in enumerate(p["shares"]):
            sh = _big(sh)
            if not sh:
                continue
            bid = lo + i
            b = bins.get(bid)
            if not b or not b[2]:
                continue
            fx = sh / b[2]
            ax, ay = b[0] * fx / 10 ** dx, b[1] * fx / 10 ** dy
            od = owners.setdefault(o, {})
            cur = od.setdefault(bid, [0.0, 0.0])
            cur[0] += ax
            cur[1] += ay
    price = lambda bid: (1 + step / 1e4) ** bid * 10 ** (dx - dy)  # quote per base
    return {
        "pool": s["pool"], "t": iso(s["fetchedAt"]), "binStep": step, "activeId": s["activeId"],
        "mintX": s["tokenX"]["mint"], "mintY": s["tokenY"]["mint"],
        "bins": {k: (v[0] / 10 ** dx, v[1] / 10 ** dy) for k, v in bins.items()},
        "owners": owners, "price": price,
    }


def load_history():
    """pool -> list of parsed snapshots (time ordered), from data/src/history plus baselines/."""
    out = {}
    paths = glob.glob(os.path.join(DATA, "history", "*", "*.json.gz")) + glob.glob(os.path.join(ROOT, "baselines", "*", "*.json.gz"))
    seen = set()
    for f in sorted(paths):
        key = (os.path.basename(os.path.dirname(f)), os.path.basename(f))
        if key in seen:
            continue
        seen.add(key)
        try:
            d = json.load(gzip.open(f))
        except Exception:
            continue
        s = d.get("snapshot", d)
        if "bins" not in s:
            continue
        out.setdefault(s["pool"], []).append(parse_snapshot(s))
    for k in out:
        out[k].sort(key=lambda x: x["t"])
    return out


def iter_study(stamp: str):
    f = os.path.join(STUDY, stamp, "snapshots.jsonl")
    with open(f, encoding="utf8") as fh:
        for line in fh:
            if not line.strip():
                continue
            r = json.loads(line)
            s = r.get("snapshot")
            if s and "bins" in s:
                yield parse_snapshot(s)


def short(addr: str) -> str:
    return addr[:4] + "…" if isinstance(addr, str) else str(addr)


def bh(pvals, q=0.05):
    """Benjamini-Hochberg: returns boolean mask of discoveries and adjusted p-values."""
    p = np.asarray(pvals, float)
    n = len(p)
    order = np.argsort(p)
    ranked = p[order] * n / (np.arange(n) + 1)
    adj = np.minimum.accumulate(ranked[::-1])[::-1]
    out = np.empty(n)
    out[order] = np.minimum(adj, 1)
    return out <= q, out


def save(name: str, obj):
    def conv(o):
        if isinstance(o, (np.integer,)):
            return int(o)
        if isinstance(o, (np.floating,)):
            return None if not np.isfinite(o) else float(round(float(o), 6))
        if isinstance(o, np.ndarray):
            return [conv(x) for x in o.tolist()]
        if isinstance(o, float):
            return None if not math.isfinite(o) else round(o, 6)
        if isinstance(o, dict):
            return {str(k): conv(v) for k, v in o.items()}
        if isinstance(o, (list, tuple)):
            return [conv(x) for x in o]
        return o
    with open(os.path.join(OUT, name), "w", encoding="utf8") as fh:
        json.dump(conv(obj), fh, indent=1)
