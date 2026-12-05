"""
E2b. Robustness checks for E2.

  (a) Q-drop with Q's own level in the baseline (is anything beyond mean reversion of Q?), on Q >= 1,
      and a material target (Q halves or worse).
  (b) Longer horizons with 15-minute OHLCV (continuous through the collector gaps): forward 2 h and 6 h
      large moves (|return| > 3 sigma * sqrt(h)), forward realised volatility rank.
  (c) Direction: per-cycle cross-sectional rank IC of each feature with the next 30-minute signed return,
      averaged over cycles, with a cycle-block bootstrap; Benjamini-Hochberg over all features.

  python research/quant/e2b_robust.py      (needs e2_predict.py output rows)
"""
import sys, os
sys.path.insert(0, os.path.dirname(__file__))
from lib import *
from scipy import stats
from sklearn.linear_model import LogisticRegression
from sklearn.preprocessing import StandardScaler
from sklearn.metrics import roc_auc_score

rng = np.random.default_rng(7)
d = pd.read_pickle(os.path.join(DATA, "e2_rows.pkl"))
B0 = ["absret_z", "ret", "chg24", "lvol", "dlvol", "ltx", "lsig"]
B1 = ["lres", "dlres", "ldepth", "dldepth", "exec_share"]
B2 = ["lfee", "dlfee"]
TD = ["lQ", "dQ", "frag1", "frag5", "naive_gap", "lQ500", "lQ10k", "top1", "dtop1", "lctrl", "dctrl", "band_shape"]
blocks = sorted(d.block.unique())
out = {}

def logit_auc(tr, te, cols, y):
    sc = StandardScaler().fit(tr[cols])
    m = LogisticRegression(C=0.5, max_iter=2000, class_weight="balanced").fit(sc.transform(tr[cols]), tr[y])
    p = m.predict_proba(sc.transform(te[cols]))[:, 1]
    return roc_auc_score(te[y], p), p

def boot(te, y, p1, p0, B=400):
    uc = te.cycle.unique(); idx = te.groupby("cycle").indices
    o = []
    for _ in range(B):
        s = np.concatenate([idx[c] for c in rng.choice(uc, len(uc))])
        yy = te[y].values[s]
        if yy.min() == yy.max(): continue
        o.append(roc_auc_score(yy, p1[s]) - roc_auc_score(yy, p0[s]))
    return [float(x) for x in np.percentile(o, [2.5, 97.5])]

# ---------- (a)
q = d[d.Q >= 1].copy()
q["y_half"] = (q.Q_p1 <= q.Q / 2).astype(int)
res_a = {}
for y in ["y_qdrop", "y_half"]:
    folds = [(q[q.block == blocks[0]], q[q.block == blocks[1]]), (q[q.block <= blocks[1]], q[q.block == blocks[2]])]
    rows = []
    for fi, (tr, te) in enumerate(folds):
        base = B0 + B1 + B2 + ["lQ"]
        a0, p0 = logit_auc(tr, te, base, y)
        a1, p1 = logit_auc(tr, te, base + [c for c in TD if c != "lQ"], y)
        rows.append({"fold": fi, "events": int(te[y].sum()), "rows": int(len(te)), "auc_base_with_Q": a0, "auc_full": a1, "diff_ci95": boot(te, y, p1, p0)})
    res_a[y] = rows
out["a_qdrop_beyond_Q_level"] = res_a
print("a", json.dumps(res_a, default=float))

# ---------- (b) longer horizons from 15-minute OHLCV
o15 = load_ohlcv("m15")
def fwd(pool, t, h):
    x = o15.get(pool)
    if x is None: return np.nan
    tt = x.t.values
    i0 = np.searchsorted(tt, t, side="right") - 1  # last candle that opened at or before t
    i1 = np.searchsorted(tt, t + h * 3600, side="right") - 1
    if i0 < 0 or i1 <= i0 or tt[i1] - tt[i0] < h * 3600 - 900: return np.nan
    return np.log(x.c.values[i1] / x.c.values[i0])
for h in (2, 6):
    d[f"fret{h}"] = [fwd(p, t, h) for p, t in zip(d.pool.values, d.t.values)]
res_b = {"coverage": {h: float(d[f"fret{h}"].notna().mean()) for h in (2, 6)}}
for h in (2, 6):
    e = d[d[f"fret{h}"].notna()].copy()
    e["y"] = (e[f"fret{h}"].abs() / (e.sig * np.sqrt(2 * h)) > 3).astype(int)
    folds = [(e[e.block == blocks[0]], e[e.block == blocks[1]]), (e[e.block <= blocks[1]], e[e.block == blocks[2]])]
    rows = []
    for fi, (tr, te) in enumerate(folds):
        if te.y.nunique() < 2: continue
        a0, p0 = logit_auc(tr, te, B0 + B1 + B2, "y")
        a1, p1 = logit_auc(tr, te, B0 + B1 + B2 + TD, "y")
        rows.append({"fold": fi, "events": int(te.y.sum()), "rows": int(len(te)), "auc_base": a0, "auc_full": a1, "diff_ci95": boot(te, "y", p1, p0)})
    res_b[f"h{h}_large_move"] = rows
    # downside only: big falls
    e["y"] = (e[f"fret{h}"] / (e.sig * np.sqrt(2 * h)) < -3).astype(int)
    rows = []
    for fi, (tr, te) in enumerate([(e[e.block == blocks[0]], e[e.block == blocks[1]]), (e[e.block <= blocks[1]], e[e.block == blocks[2]])]):
        if te.y.nunique() < 2 or tr.y.nunique() < 2: continue
        a0, p0 = logit_auc(tr, te, B0 + B1 + B2, "y")
        a1, p1 = logit_auc(tr, te, B0 + B1 + B2 + TD, "y")
        rows.append({"fold": fi, "events": int(te.y.sum()), "rows": int(len(te)), "auc_base": a0, "auc_full": a1, "diff_ci95": boot(te, "y", p1, p0)})
    res_b[f"h{h}_large_fall"] = rows
out["b_longer_horizons"] = res_b
print("b", json.dumps(res_b, default=float))

# ---------- (c) direction: cross-sectional rank IC with next signed return
feats = B0 + B1 + B2 + TD
ics = {c: [] for c in feats}
cycles = []
for c, g in d.groupby("cycle"):
    if len(g) < 50: continue
    cycles.append(c)
    for f in feats:
        ics[f].append(stats.spearmanr(g[f], g.ret_next).statistic)
res_c = []
for f in feats:
    a = np.array(ics[f]); a = a[np.isfinite(a)]
    bs = [rng.choice(a, len(a)).mean() for _ in range(2000)]
    p = 2 * min(np.mean(np.array(bs) <= 0), np.mean(np.array(bs) >= 0))
    res_c.append({"feature": f, "mean_ic": float(a.mean()), "ci95": [float(x) for x in np.percentile(bs, [2.5, 97.5])], "p": float(max(p, 1 / 2000))})
rej, adj = bh([r["p"] for r in res_c])
for r, j, a in zip(res_c, rej, adj):
    r["p_bh"] = float(a); r["reject"] = bool(j)
out["c_direction_ic"] = sorted(res_c, key=lambda r: r["p"])
out["c_cycles"] = len(cycles)
print("c", json.dumps(out["c_direction_ic"][:8], default=float))
save("e2b.json", out)
d.to_pickle(os.path.join(DATA, "e2_rows.pkl"))
