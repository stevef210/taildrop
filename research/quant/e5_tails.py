"""
E5. Tails, multifractality, extremal dependence and copulas.

  (a) Per pool, from hourly OHLCV ending before the collector window (Oct 7 - Dec 3): Hill tail index of
      |hourly log return| (top 5%), MF-DFA generalised Hurst width dh = h(-3) - h(3).
      Cross-sectional Spearman with the pool's executable structure measured later by the collector
      (median Q, median single-exit fragility, top LP share, controllers), plain and partial on log reserve.
  (b) Extremal dependence in the collector panel between a 30-min depth fall and |return|: empirical
      chi(u) = P(V > u | U > u) on pool-standardised ranks, against the Gaussian copula with the same
      Spearman rho (which has chi -> 0), with a cycle-block bootstrap.
  (c) Copula asymmetry: P(depth falls into its lowest decile | return in its lowest decile) vs the same
      conditional on the highest return decile.

  python research/quant/e5_tails.py
"""
import sys, os
sys.path.insert(0, os.path.dirname(__file__))
from lib import *
from scipy import stats

rng = np.random.default_rng(5)
out = {}

def hill(x, frac=0.05):
    x = np.sort(np.abs(x[np.isfinite(x) & (x != 0)]))[::-1]
    k = max(10, int(len(x) * frac))
    if len(x) <= k + 1:
        return np.nan
    return 1.0 / np.mean(np.log(x[:k] / x[k]))

def mfdfa(r, qs=(-3, 3), scales=(8, 12, 16, 24, 32, 48, 64, 96, 128)):
    y = np.cumsum(r - r.mean())
    H = {}
    for q in qs:
        F = []
        for s in scales:
            n = len(y) // s
            if n < 4:
                F.append(np.nan); continue
            seg = y[: n * s].reshape(n, s)
            t = np.arange(s)
            var = []
            for v in seg:
                c = np.polyfit(t, v, 1)
                var.append(np.mean((v - np.polyval(c, t)) ** 2))
            var = np.array(var); var = var[var > 0]
            F.append((np.mean(var ** (q / 2))) ** (1 / q))
        F = np.array(F); ok = np.isfinite(F) & (F > 0)
        H[q] = np.polyfit(np.log(np.array(scales)[ok]), np.log(F[ok]), 1)[0] if ok.sum() >= 4 else np.nan
    return H[qs[0]] - H[qs[1]], H

oh = load_ohlcv("hour")
pan = pd.read_pickle(os.path.join(DATA, "panel.pkl"))
pan["frag1"] = (1 - pan.worst1 / pan.depth.replace(0, np.nan)).clip(0, 1)
agg = pan.groupby("pool").agg(Qm=("Q", "median"), frag1=("frag1", "median"), top1=("top1", "median"), ctrl=("ctrl", "median"),
                              lres=("reserve", lambda x: np.log(x).median()), name=("name", "first"))
rows = []
for p, x in oh.items():
    x = x[x.t < 1796256000]
    r = np.diff(np.log(x.c.values)); r = r[np.isfinite(r)]
    if len(r) < 500 or p not in agg.index:
        continue
    dh, H = mfdfa(r)
    # shuffled surrogate width: multifractality from the distribution alone vs from temporal structure
    dhs = np.nanmean([mfdfa(rng.permutation(r))[0] for _ in range(5)])
    rows.append({"pool": p, "hill": hill(r), "dh": dh, "dh_shuffled": dhs, "h2": H[3], "n": len(r)})
T = pd.DataFrame(rows).set_index("pool").join(agg, how="inner")
res_a = {"pools": int(len(T)), "hill_median": float(T.hill.median()), "dh_median": float(T.dh.median()),
         "dh_shuffled_median": float(T.dh_shuffled.median()),
         "share_dh_gt_shuffled": float((T.dh > T.dh_shuffled).mean())}
tests = []
def partial_spearman(a, b, c):
    ra, rb, rc = stats.rankdata(a), stats.rankdata(b), stats.rankdata(c)
    ea = ra - np.polyval(np.polyfit(rc, ra, 1), rc); eb = rb - np.polyval(np.polyfit(rc, rb, 1), rc)
    r = np.corrcoef(ea, eb)[0, 1]
    n = len(a); t = r * np.sqrt((n - 3) / (1 - r * r))
    return r, 2 * stats.t.sf(abs(t), n - 3)
for f in ["hill", "dh"]:
    for s in ["Qm", "frag1", "top1", "ctrl"]:
        z = T[[f, s, "lres"]].dropna()
        r = stats.spearmanr(z[f], z[s])
        pr, pp_ = partial_spearman(z[f].values, z[s].values, z.lres.values)
        tests.append({"x": f, "y": s, "rho": float(r.statistic), "p": float(r.pvalue), "partial_rho_given_logreserve": float(pr), "partial_p": float(pp_), "n": int(len(z))})
rej, adj = bh([t["partial_p"] for t in tests])
for t, j, a in zip(tests, rej, adj):
    t["partial_p_bh"] = float(a); t["reject"] = bool(j)
res_a["tests"] = tests
out["a_tails_multifractal_vs_structure"] = res_a
print(json.dumps(res_a, indent=1, default=float)[:3000])

# ---------- (b)/(c) extremal dependence in the panel
pp = pd.read_pickle(os.path.join(DATA, "pairs.pkl")).replace([np.inf, -np.inf], np.nan).dropna(subset=["dld", "dret"])
pp["u"] = pp.groupby("pool").dret.transform(lambda s: s.abs().rank(pct=True))
pp["v"] = pp.groupby("pool").dld.transform(lambda s: (-s).rank(pct=True))   # large = depth fell a lot
pp["rr"] = pp.groupby("pool").dret.transform(lambda s: s.rank(pct=True))
pp = pp[pp.groupby("pool").dld.transform("size") >= 20]
def chi(u, v, q):
    m = u > q
    return float((v[m] > q).mean()) if m.sum() else np.nan
rho = stats.spearmanr(pp.u, pp.v).statistic
# Gaussian copula with the same Spearman rho
rg = 2 * np.sin(np.pi * rho / 6)
z = rng.multivariate_normal([0, 0], [[1, rg], [rg, 1]], 200000)
gu, gv = stats.rankdata(z[:, 0]) / len(z), stats.rankdata(z[:, 1]) / len(z)
res_b = {"rows": int(len(pp)), "spearman_|ret|_depthfall": float(rho)}
uc = pp.cycle.unique(); gi = pp.groupby("cycle").indices
for q in (0.9, 0.95, 0.99):
    obs = chi(pp.u.values, pp.v.values, q)
    bs = []
    for _ in range(300):
        s = np.concatenate([gi[c] for c in rng.choice(uc, len(uc))])
        bs.append(chi(pp.u.values[s], pp.v.values[s], q))
    res_b[f"chi_{q}"] = {"empirical": obs, "ci95": np.nanpercentile(bs, [2.5, 97.5]).tolist(), "gaussian_copula": chi(gu, gv, q), "independence": 1 - q}
out["b_extremal_dependence"] = res_b
# (c) asymmetry
lo, hi = pp.rr < 0.1, pp.rr > 0.9
res_c = {"P(depth fall top decile | return bottom decile)": float((pp.v[lo] > 0.9).mean()),
         "P(depth fall top decile | return top decile)": float((pp.v[hi] > 0.9).mean()),
         "n_lo": int(lo.sum()), "n_hi": int(hi.sum())}
tab = [[int(((pp.v[lo] > 0.9)).sum()), int((pp.v[lo] <= 0.9).sum())], [int((pp.v[hi] > 0.9).sum()), int((pp.v[hi] <= 0.9).sum())]]
res_c["fisher_p"] = float(stats.fisher_exact(tab).pvalue)
out["c_copula_asymmetry"] = res_c
print(json.dumps(res_b, indent=1, default=float)); print(json.dumps(res_c, indent=1))
save("e5.json", out)
