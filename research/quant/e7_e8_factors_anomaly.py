"""
E7. Tensor decomposition: pool x cycle x change-variable tensor (block B, the longest contiguous block),
    CP rank 1..4 by alternating least squares. Is there a common "executable liquidity" factor that is
    separate from the price factor?
E8. Unsupervised anomaly scoring and information measures.
    (a) Isolation forest on pool-standardised state and change features (fit on blocks A+B, score block C)
        vs a max-|robust z| baseline vs random: forward event rates in the top 5% of scores.
    (b) kNN mutual information of each feature with each forward target, permutation null, BH.

  python research/quant/e7_e8_factors_anomaly.py
"""
import sys, os
sys.path.insert(0, os.path.dirname(__file__))
from lib import *
from scipy import stats
from sklearn.ensemble import IsolationForest
from sklearn.feature_selection import mutual_info_classif

rng = np.random.default_rng(8)
out = {}
d = pd.read_pickle(os.path.join(DATA, "e2_rows.pkl"))

# ---------- E7 tensor
VARS = ["ret", "dldepth", "dlres", "dlfee", "dctrl", "dQ", "dtop1"]
blk = d.block.value_counts().idxmax()
b = d[d.block == blk]
pools = sorted(b.pool.unique()); cycles = sorted(b.cycle.unique())
X = np.zeros((len(pools), len(cycles), len(VARS)))
pi = {p: i for i, p in enumerate(pools)}; ci = {c: i for i, c in enumerate(cycles)}
Z = b[VARS].copy()
for v in VARS:  # robust standardisation per variable
    med, mad = Z[v].median(), (Z[v] - Z[v].median()).abs().median() * 1.4826 or Z[v].std()
    Z[v] = ((Z[v] - med) / (mad if mad > 0 else 1)).clip(-6, 6)
for (p, c), row in zip(zip(b.pool, b.cycle), Z.values):
    X[pi[p], ci[c], :] = row
def cp_als(X, R, iters=300):
    I, J, K = X.shape
    A, B, C = rng.normal(size=(I, R)), rng.normal(size=(J, R)), rng.normal(size=(K, R))
    X1 = X.reshape(I, J * K); X2 = X.transpose(1, 0, 2).reshape(J, I * K); X3 = X.transpose(2, 0, 1).reshape(K, I * J)
    kr = lambda U, V: np.einsum("ir,jr->ijr", U, V).reshape(-1, U.shape[1])
    for _ in range(iters):
        A = X1 @ kr(B, C) @ np.linalg.pinv((B.T @ B) * (C.T @ C))
        B = X2 @ kr(A, C) @ np.linalg.pinv((A.T @ A) * (C.T @ C))
        C = X3 @ kr(A, B) @ np.linalg.pinv((A.T @ A) * (B.T @ B))
    Xh = np.einsum("ir,jr,kr->ijk", A, B, C)
    return 1 - np.sum((X - Xh) ** 2) / np.sum(X ** 2), A, B, C
res7 = {"block": int(blk), "pools": len(pools), "cycles": len(cycles), "vars": VARS, "fits": {}}
for R in (1, 2, 3, 4):
    fit, A, B, C = max((cp_als(X, R) for _ in range(3)), key=lambda t: t[0])
    res7["fits"][R] = float(fit)
    if R == 3:
        Cn = C / np.linalg.norm(C, axis=0)
        mkt = np.array([b[b.cycle == c].ret.mean() for c in cycles])
        comps = []
        for r in range(R):
            comps.append({"var_loadings": dict(zip(VARS, Cn[:, r].round(3).tolist())),
                          "time_corr_with_mean_return": float(np.corrcoef(B[:, r], mkt)[0, 1]),
                          "pool_loading_concentration_top10_share": float(np.sort(A[:, r] ** 2)[::-1][:10].sum() / np.sum(A[:, r] ** 2))})
        res7["rank3_components"] = comps
# matrix baseline: variance share of first principal component of the unfolded (pool*cycle) x var matrix
M = X.reshape(-1, len(VARS)); ev = np.linalg.eigvalsh(np.cov(M.T))[::-1]
res7["pca_unfolded_var_share"] = (ev / ev.sum()).round(3).tolist()
out["e7_tensor"] = res7
print(json.dumps(res7, indent=1, default=float))

# ---------- E8a isolation forest
F = ["absret_z", "ret", "dlvol", "dlres", "dldepth", "dlfee", "dQ", "frag1", "frag5", "naive_gap", "dtop1", "dctrl", "exec_share", "band_shape", "lQ"]
tr, te = d[d.block < d.block.max()].copy(), d[d.block == d.block.max()].copy()
mu = tr.groupby("pool")[F].median(); sd = tr.groupby("pool")[F].apply(lambda g: (g - g.median()).abs().median() * 1.4826)
def zs(fr):
    m = mu.reindex(fr.pool).values; s = sd.reindex(fr.pool).values
    s = np.where((s > 0) & np.isfinite(s), s, np.nan)
    z = (fr[F].values - m) / s
    return np.nan_to_num(np.clip(z, -10, 10))
Ztr, Zte = zs(tr), zs(te)
iso = IsolationForest(n_estimators=400, contamination="auto", random_state=0).fit(Ztr)
te["iso"] = -iso.score_samples(Zte)
te["maxz"] = np.abs(Zte).max(1)
te["rand"] = rng.random(len(te))
res8a = {"test_rows": int(len(te))}
for score in ["iso", "maxz", "rand", "absret_z"]:
    top = te[te[score] >= te[score].quantile(0.95)]
    entry = {}
    for t in ["y_move", "y_crunch", "y_fail", "y_qdrop"]:
        bs = [top[t].sample(len(top), replace=True, random_state=int(rng.integers(1e9))).mean() for _ in range(300)]
        entry[t] = {"top5_rate": float(top[t].mean()), "ci95": np.percentile(bs, [2.5, 97.5]).round(4).tolist(), "base": float(te[t].mean())}
    res8a[score] = entry
res8a["overlap_iso_vs_maxz_top5"] = float(len(set(te.index[te.iso >= te.iso.quantile(0.95)]) & set(te.index[te.maxz >= te.maxz.quantile(0.95)])) / max(1, int((te.iso >= te.iso.quantile(0.95)).sum())))
out["e8a_isolation_forest"] = res8a
print(json.dumps(res8a, indent=1, default=float))

# ---------- E8b mutual information
FE = ["absret_z", "ret", "chg24", "lvol", "dlvol", "ltx", "lsig", "lres", "dlres", "ldepth", "dldepth", "exec_share", "lfee", "dlfee",
      "lQ", "dQ", "frag1", "frag5", "naive_gap", "lQ500", "lQ10k", "top1", "dtop1", "lctrl", "dctrl", "band_shape"]
samp = d.sample(min(4000, len(d)), random_state=1)
res8b = []
for t in ["y_move", "y_crunch", "y_qdrop"]:
    mi = mutual_info_classif(samp[FE].values, samp[t].values, n_neighbors=5, random_state=0)
    # null: permute the target within each pool, which keeps every pool's own event rate. A plain shuffle
    # would let near-constant per-pool features (sigma, reserve, depth level) "predict" through pool identity.
    gi = samp.groupby("pool").indices
    def within_pool_perm(y):
        y = y.copy()
        for ix in gi.values():
            y[ix] = rng.permutation(y[ix])
        return y
    null = np.array([mutual_info_classif(samp[FE].values, within_pool_perm(samp[t].values), n_neighbors=5, random_state=0) for _ in range(200)])
    for j, f in enumerate(FE):
        p = (np.sum(null[:, j] >= mi[j]) + 1) / (len(null) + 1)
        res8b.append({"target": t, "feature": f, "mi_bits": float(mi[j] / np.log(2)), "null_q95_bits": float(np.percentile(null[:, j], 95) / np.log(2)), "p": float(p),
                      "spearman": float(stats.spearmanr(samp[f], samp[t]).statistic)})
rej, adj = bh([r["p"] for r in res8b])
for r, j, a in zip(res8b, rej, adj):
    r["p_bh"] = float(a); r["reject"] = bool(j)
# non-monotone candidates: MI significant while |spearman| small
nonmono = [r for r in res8b if r["reject"] and abs(r["spearman"]) < 0.05]
out["e8b_mutual_information"] = {"tests": len(res8b), "rejections": int(sum(r["reject"] for r in res8b)),
                                 "top_by_target": {t: sorted([r for r in res8b if r["target"] == t], key=lambda r: -r["mi_bits"])[:6] for t in ["y_move", "y_crunch", "y_qdrop"]},
                                 "nonmonotone_candidates": nonmono, "note": "p-values from 200 within-pool permutations (resolution 1/201); BH over all tests. A plain shuffle rejected 55 of 78 through pool identity (see doc)."}
print(json.dumps(out["e8b_mutual_information"], indent=1, default=float)[:4000])
save("e7_e8.json", out)
