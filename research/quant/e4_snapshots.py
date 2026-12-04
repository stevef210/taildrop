"""
E4. Operators on full position snapshots: optimal transport (liquidity migration) and persistent homology
(liquidity islands), checked against the exact Shapley split in reports/change-study.json.

  OT. For two reads of one pool, mu_t = liquidity value per bin (quote units), on log price. We report
      W1 between the normalised profiles (in log-price units), the shift of the active price, the
      "follow ratio" W1 / |d log p|, the unbalanced mass change, and an owner-level transport cost:
      sum over owners of each owner's own W1 (mass-weighted), which separates LPs moving liquidity from
      the profile changing because trades converted bins. Band-restricted variant: only bins inside the
      sale band (spot*(1-eps) .. spot) on the sold side, which is where Exit Quorum is decided.
  PH. 0-dimensional superlevel-set persistence of the liquidity profile over bins (islands of liquidity
      separated by gaps). Features: number of islands with persistence >= 5% of peak, total persistence,
      the gap (empty bins) between the active bin and the nearest island below it.

  python research/quant/e4_snapshots.py
"""
import sys, os
sys.path.insert(0, os.path.dirname(__file__))
from lib import *
from scipy import stats

EPS = 0.05

def profile(s, band=False):
    """dict bin -> quote value of liquidity; band=True keeps only quote-side bins in the 5% sale band."""
    lo = s["activeId"] + np.log(1 - EPS) / np.log1p(s["binStep"] / 1e4)
    out = {}
    for b, (ax, ay) in s["bins"].items():
        v = ax * s["price"](b) + ay
        if v <= 0:
            continue
        if band and not (lo <= b <= s["activeId"]):
            continue
        out[b] = v
    return out

def owner_profiles(s, band=False):
    lo = s["activeId"] + np.log(1 - EPS) / np.log1p(s["binStep"] / 1e4)
    res = {}
    for o, bins in s["owners"].items():
        d = {}
        for b, (ax, ay) in bins.items():
            if band and not (lo <= b <= s["activeId"]):
                continue
            v = ax * s["price"](b) + ay
            if v > 0:
                d[b] = v
        if d:
            res[o] = d
    return res

def w1(p, q, step):
    """W1 between two normalised 1-D distributions on bin ids, in log-price units."""
    if not p or not q:
        return np.nan
    keys = np.array(sorted(set(p) | set(q)))
    a = np.array([p.get(k, 0.0) for k in keys]); b = np.array([q.get(k, 0.0) for k in keys])
    a /= a.sum(); b /= b.sum()
    cdf = np.cumsum(a - b)[:-1]
    return float(np.sum(np.abs(cdf) * np.diff(keys)) * np.log1p(step / 1e4))

def persistence(prof):
    """0-dim superlevel persistence on the contiguous bin line (missing bins = 0)."""
    if not prof:
        return []
    lo, hi = min(prof), max(prof)
    f = np.array([prof.get(b, 0.0) for b in range(lo, hi + 1)])
    order = np.argsort(-f)
    parent = -np.ones(len(f), int); birth = np.zeros(len(f)); pairs = []
    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]; i = parent[i]
        return i
    for i in order:
        if f[i] <= 0:
            break
        parent[i] = i; birth[i] = f[i]
        for j in (i - 1, i + 1):
            if 0 <= j < len(f) and parent[j] >= 0:
                ri, rj = find(i), find(j)
                if ri == rj:
                    continue
                young, old = (ri, rj) if birth[ri] < birth[rj] else (rj, ri)
                pairs.append((birth[young], f[i]))
                parent[young] = old
    roots = {find(i) for i in range(len(f)) if parent[i] >= 0}
    for r in roots:
        pairs.append((birth[r], 0.0))
    return pairs

def ph_features(s):
    prof = profile(s)
    pr = persistence(prof)
    if not pr:
        return {"islands5": 0, "tot_pers": 0.0, "gap_below": np.nan}
    peak = max(b for b, _ in pr)
    pers = np.array([b - d for b, d in pr]) / peak
    # gap: empty bins between active bin and the nearest non-empty bin below it on the quote side
    below = [b for b in prof if b < s["activeId"]]
    gap = (s["activeId"] - max(below) - 1) if below else np.nan
    return {"islands5": int((pers >= 0.05).sum()), "tot_pers": float(pers.sum()), "gap_below": gap}

def pair_metrics(a, b):
    step = a["binStep"]
    pa, pb = profile(a), profile(b)
    ba, bb = profile(a, True), profile(b, True)
    dlogp = (b["activeId"] - a["activeId"]) * np.log1p(step / 1e4)
    out = {"dt_min": (b["t"] - a["t"]) / 60, "dlogp": dlogp, "W1": w1(pa, pb, step), "W1_band": w1(ba, bb, step),
           "mass_change": (sum(pb.values()) - sum(pa.values())) / max(sum(pa.values()), 1e-12),
           "band_mass_change": (sum(bb.values()) - sum(ba.values())) / max(sum(ba.values()), 1e-12) if ba else np.nan}
    # owner-level transport (only owners present in both reads)
    oa, ob = owner_profiles(a), owner_profiles(b)
    common = set(oa) & set(ob)
    tot = sum(sum(oa[o].values()) for o in common) or 1.0
    out["owner_W1"] = float(sum(w1(oa[o], ob[o], step) * sum(oa[o].values()) for o in common) / tot) if common else np.nan
    out["owners_moved_share"] = float(np.mean([w1(oa[o], ob[o], step) > 1e-9 for o in common])) if common else np.nan
    out["owners_entered"] = len(set(ob) - set(oa)); out["owners_left"] = len(set(oa) - set(ob))
    return out

res = {}
# ---------- study pair (29 minutes, 189 pools) joined with the exact Shapley split
cs = {r["address"]: r for r in json.load(open(os.path.join(ROOT, "reports", "change-study.json"), encoding="utf8"))["rows"]}
A = {s["pool"]: s for s in iter_study("2026-12-03-panel") if s["pool"] in cs}
rows = []
for s in iter_study("2026-12-03-b"):
    p = s["pool"]
    if p not in A:
        continue
    m = pair_metrics(A[p], s)
    r = cs[p]
    R0 = max(r["before"][0], 1e-9)
    m.update({"pool": p, "name": r["name"], "lps1": r["parts"]["lps"][1] / R0, "mkt1": r["parts"]["market"][1] / R0,
              "fee1": r["parts"]["fees"][1] / R0, "dQ": r["quorumAfter"] - r["quorumBefore"], "Qb": r["quorumBefore"],
              "owners_changed": r.get("ownersChanged", 0)})
    m.update({f"ph_{k}": v for k, v in ph_features(A[p]).items()})
    m["frag1"] = 1 - r["before"][1] / R0
    rows.append(m)
S = pd.DataFrame(rows).replace([np.inf, -np.inf], np.nan)
res["study_pairs"] = int(len(S))
def sp(x, y, data=S):
    z = data[[x, y]].dropna()
    r = stats.spearmanr(z[x], z[y])
    return {"rho": float(r.statistic), "p": float(r.pvalue), "n": int(len(z))}
res["ot_vs_shapley"] = {
    "W1_vs_|lps1|": sp("W1", "abs_lps1", S.assign(abs_lps1=S.lps1.abs())),
    "W1_band_vs_|lps1|": sp("W1_band", "abs_lps1", S.assign(abs_lps1=S.lps1.abs())),
    "owner_W1_vs_|lps1|": sp("owner_W1", "abs_lps1", S.assign(abs_lps1=S.lps1.abs())),
    "W1_vs_|mkt1|": sp("W1", "abs_mkt1", S.assign(abs_mkt1=S.mkt1.abs())),
    "|dlogp|_vs_|mkt1|": sp("adp", "abs_mkt1", S.assign(adp=S.dlogp.abs(), abs_mkt1=S.mkt1.abs())),
    "band_mass_change_vs_lps1": sp("band_mass_change", "lps1"),
    "mass_change_vs_lps1": sp("mass_change", "lps1"),
}
# Does any OT quantity separate "LP allocation dominates" pools? AUC of each for |lps1| > |mkt1|
from sklearn.metrics import roc_auc_score
y = (S.lps1.abs() > S.mkt1.abs()).astype(int)
res["auc_lp_dominant"] = {c: float(roc_auc_score(y[S[c].notna()], S[c].dropna().abs())) for c in ["W1", "W1_band", "owner_W1", "mass_change", "band_mass_change", "owners_moved_share"] if S[c].notna().sum() > 20}
res["auc_lp_dominant"]["base_rate"] = float(y.mean())
res["follow_ratio"] = {"pools_with_price_move": int((S.dlogp != 0).sum()),
                       "median_W1_over_|dlogp|": float((S.W1 / S.dlogp.abs())[S.dlogp != 0].median())}
# PH vs fragility (cross-section, before read)
res["ph_vs_structure"] = {
    "islands5_vs_frag1": sp("ph_islands5", "frag1"), "tot_pers_vs_frag1": sp("ph_tot_pers", "frag1"),
    "gap_below_vs_Q": sp("ph_gap_below", "Qb"), "islands5_vs_Q": sp("ph_islands5", "Qb"),
    "islands5_vs_|dQ|": sp("ph_islands5", "adq", S.assign(adq=S.dQ.abs())), "gap_below_vs_|dQ|": sp("ph_gap_below", "adq", S.assign(adq=S.dQ.abs())),
}
res["ph_summary"] = {"islands5_median": float(S.ph_islands5.median()), "islands5_max": int(S.ph_islands5.max()),
                     "share_gap_below_ge1": float((S.ph_gap_below >= 1).mean())}

# ---------- history: consecutive snapshots of the same pool (hours apart)
H = load_history()
hrows = []
for p, snaps in H.items():
    for a, b in zip(snaps, snaps[1:]):
        if b["t"] - a["t"] < 60:
            continue
        m = pair_metrics(a, b); m["pool"] = p
        hrows.append(m)
Hd = pd.DataFrame(hrows).replace([np.inf, -np.inf], np.nan)
res["history_pairs"] = {"n": int(len(Hd)), "pools": int(Hd.pool.nunique()) if len(Hd) else 0,
                        "dt_hours_median": float(Hd.dt_min.median() / 60) if len(Hd) else None,
                        "median_W1": float(Hd.W1.median()) if len(Hd) else None,
                        "median_owner_W1": float(Hd.owner_W1.median()) if len(Hd) else None,
                        "rho_W1_|dlogp|": sp("W1", "adp", Hd.assign(adp=Hd.dlogp.abs())) if len(Hd) > 5 else None,
                        "rho_ownerW1_dt": sp("owner_W1", "dt_min", Hd) if len(Hd) > 5 else None}
save("e4.json", res)
S.drop(columns=[]).to_csv(os.path.join(OUT, "e4_study_pairs.csv"), index=False, columns=[c for c in S.columns if c != "pool"])
print(json.dumps(res, indent=1, default=float))
