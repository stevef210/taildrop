"""
E2. Does LP-structure information (Exit Quorum, worst-exit depth, concentration) add anything beyond
price, volume, momentum and plain liquidity for what happens in the next 30 minutes?

  python research/quant/e2_predict.py

Targets at t -> t+1 (one collector cycle, 30 min):
  move   |on-chain log return| > 3 sigma, sigma = the pool's own robust 30-min scale estimated from
         hourly OHLCV that ends before the collector window starts (no look-ahead)
  crunch depth with no withdrawals (5% band) falls by 25% or more
  fail   Q at $2,000 / 5% goes from >= 1 to 0 (the sale stops being executable with no withdrawals)
  qdrop  Q falls

Walk-forward over the three contiguous collector blocks (the collector has two long gaps):
  train block A -> test block B, train A+B -> test C.
Feature sets are nested; the TailDrop set is tested for incremental value with (i) a paired cycle-block
bootstrap of the AUC difference and (ii) a within-cycle permutation of the TailDrop features.
Writes research/quant/out/e2.json.
"""
import sys, os
sys.path.insert(0, os.path.dirname(__file__))
from lib import *
from scipy import stats
from sklearn.linear_model import LogisticRegression
from sklearn.preprocessing import StandardScaler
from sklearn.metrics import roc_auc_score
from sklearn.ensemble import HistGradientBoostingClassifier

rng = np.random.default_rng(20261204)
df = pd.read_pickle(os.path.join(DATA, "panel.pkl"))
df = df[df.Q.notna() & (df.reserve > 0) & (df.depth.notna())].copy().sort_values(["pool", "cycle"])

# per-pool robust 30-min scale from pre-window hourly OHLCV
oh = load_ohlcv("hour")
sig = {}
for p, x in oh.items():
    x = x[x.t < 1796256000]  # strictly before 2026-12-03 00:00 UTC
    r = np.diff(np.log(x.c.values[-24 * 30:]))
    r = r[np.isfinite(r)]
    if len(r) >= 48:
        s = 1.4826 * np.median(np.abs(r - np.median(r))) / np.sqrt(2)
        if s > 0:
            sig[p] = s
df["sig"] = df.pool.map(sig)

g = df.groupby("pool", sort=False)
def lag(c, k):
    return g[c].shift(k)
for c in ["cycle", "lp_bin", "depth", "Q", "worst1", "reserve", "fee", "ctrl", "vol24", "tx24", "top1", "e05_R5"]:
    df[c + "_m1"] = lag(c, 1)
    df[c + "_p1"] = lag(c, -1)
ok_prev = (df.cycle - df.cycle_m1).between(1790, 1810)
ok_next = (df.cycle_p1 - df.cycle).between(1790, 1810)
d = df[ok_prev & ok_next & df.sig.notna()].copy()

# ---- features (all known at the capture time t)
d["ret"] = d.lp_bin - d.lp_bin_m1
d["absret_z"] = d.ret.abs() / d.sig
d["chg24"] = d.chg24.fillna(0) / 100
d["lvol"] = np.log1p(d.vol24)
d["dlvol"] = np.log1p(d.vol24) - np.log1p(d.vol24_m1)
d["ltx"] = np.log1p(d.tx24)
d["lsig"] = np.log(d.sig)
d["lres"] = np.log(d.reserve)
d["dlres"] = np.log(d.reserve) - np.log(d.reserve_m1)
d["ldepth"] = np.log1p(d.depth)
d["dldepth"] = np.log1p(d.depth) - np.log1p(d.depth_m1)
d["lfee"] = np.log(d.fee)
d["dlfee"] = np.log(d.fee) - np.log(d.fee_m1)
d["lQ"] = np.log1p(d.Q)
d["dQ"] = d.Q - d.Q_m1
d["frag1"] = 1 - d.worst1.fillna(0) / d.depth.replace(0, np.nan)
d["frag5"] = 1 - d.e05_R5.fillna(0) / d.depth.replace(0, np.nan)
d["naive_gap"] = (d.e05_naive1 - d.worst1) / d.depth.replace(0, np.nan)
d["lQ500"] = np.log1p(d.e05_Q500)
d["lQ10k"] = np.log1p(d.e05_Q10000)
d["lctrl"] = np.log1p(d.ctrl)
d["dctrl"] = d.ctrl - d.ctrl_m1
d["exec_share"] = d.depth / d.reserve
d["band_shape"] = np.log1p(d.e02_R0) - np.log1p(d.e10_R0)
d["dtop1"] = d.top1 - d.top1_m1

# ---- targets
d["ret_next"] = d.lp_bin_p1 - d.lp_bin
d["y_move"] = (d.ret_next.abs() / d.sig > 3).astype(int)
d["y_crunch"] = ((np.log1p(d.depth_p1) - np.log1p(d.depth)) < np.log(0.75)).astype(int)
d["y_fail"] = ((d.Q >= 1) & (d.Q_p1 == 0)).astype(int)
d["y_qdrop"] = (d.Q_p1 < d.Q).astype(int)

SETS = {
    "B0_price_volume_momentum": ["absret_z", "ret", "chg24", "lvol", "dlvol", "ltx", "lsig"],
    "B1_plus_liquidity": ["lres", "dlres", "ldepth", "dldepth", "exec_share"],
    "B2_plus_fee_state": ["lfee", "dlfee"],
    "TD_lp_structure": ["lQ", "dQ", "frag1", "frag5", "naive_gap", "lQ500", "lQ10k", "top1", "dtop1", "lctrl", "dctrl", "band_shape"],
}
ALL = sum(SETS.values(), [])
d = d.replace([np.inf, -np.inf], np.nan)
for c in ALL:
    d[c] = d[c].fillna(d[c].median())
d["frag1"] = d.frag1.clip(0, 1)
d["frag5"] = d.frag5.clip(0, 1)

# blocks
cyc = np.sort(d.cycle.unique())
gaps = np.where(np.diff(cyc) > 3600 * 3)[0]
edges = [cyc[0]] + [cyc[i + 1] for i in gaps] + [cyc[-1] + 1]
d["block"] = np.searchsorted(edges[1:], d.cycle, side="right")
blocks = sorted(d.block.unique())

def fit_pred(tr, te, cols, model="logit"):
    if model == "logit":
        sc = StandardScaler().fit(tr[cols])
        m = LogisticRegression(C=0.5, max_iter=2000, class_weight="balanced").fit(sc.transform(tr[cols]), tr.y)
        return m.predict_proba(sc.transform(te[cols]))[:, 1]
    m = HistGradientBoostingClassifier(max_depth=3, learning_rate=0.05, max_iter=200, l2_regularization=1.0, class_weight="balanced", random_state=0)
    m.fit(tr[cols], tr.y)
    return m.predict_proba(te[cols])[:, 1]

def boot_auc_diff(te, p1, p0, B=500):
    cycles = te.cycle.values
    uc = np.unique(cycles)
    idx = {c: np.where(cycles == c)[0] for c in uc}
    out = []
    y = te.y.values
    for _ in range(B):
        s = np.concatenate([idx[c] for c in rng.choice(uc, len(uc))])
        if y[s].min() == y[s].max():
            continue
        out.append(roc_auc_score(y[s], p1[s]) - roc_auc_score(y[s], p0[s]))
    return np.percentile(out, [2.5, 97.5]).tolist(), float(np.mean(np.array(out) <= 0))

def perm_null(tr, te, base, extra, model, B=100):
    """permute the extra (TailDrop) columns across pools within each cycle, in train and test alike."""
    out = []
    y = te.y.values
    for _ in range(B):
        tr2, te2 = tr.copy(), te.copy()
        for frame in (tr2, te2):
            for c, gidx in frame.groupby("cycle").indices.items():
                perm = rng.permutation(gidx)
                frame.iloc[gidx, [frame.columns.get_loc(x) for x in extra]] = frame.iloc[perm][extra].values
        out.append(roc_auc_score(y, fit_pred(tr2, te2, base + extra, model)))
    return out

results = {"n_rows": int(len(d)), "blocks": {int(b): {"cycles": int(d[d.block == b].cycle.nunique()), "rows": int((d.block == b).sum())} for b in blocks},
           "base_rates": {t: float(d[t].mean()) for t in ["y_move", "y_crunch", "y_fail", "y_qdrop"]},
           "pools_with_sigma": len(sig), "targets": {}}
nested = []
acc = []
for k in SETS:
    acc = acc + SETS[k]
    nested.append((k, list(acc)))
nested.append(("TD_only", SETS["TD_lp_structure"]))

for target in ["y_move", "y_crunch", "y_fail", "y_qdrop"]:
    d["y"] = d[target]
    pop = d if target != "y_fail" else d[d.Q >= 1]
    tr_te = [(pop[pop.block == blocks[0]], pop[pop.block == blocks[1]]), (pop[pop.block <= blocks[1]], pop[pop.block == blocks[2]])]
    tres = {}
    for model in ["logit", "gbm"]:
        mres = {}
        for name, cols in nested:
            aucs = []
            for tr, te in tr_te:
                if te.y.nunique() < 2 or tr.y.nunique() < 2:
                    aucs.append(None); continue
                aucs.append(float(roc_auc_score(te.y, fit_pred(tr, te, cols, model))))
            mres[name] = aucs
        # incremental test of TD over B2 on the last fold (train A+B, test C) and on fold 1
        inc = []
        base = SETS["B0_price_volume_momentum"] + SETS["B1_plus_liquidity"] + SETS["B2_plus_fee_state"]
        for fi, (tr, te) in enumerate(tr_te):
            if te.y.nunique() < 2:
                inc.append(None); continue
            p0, p1 = fit_pred(tr, te, base, model), fit_pred(tr, te, base + SETS["TD_lp_structure"], model)
            ci, p_le0 = boot_auc_diff(te, p1, p0)
            entry = {"fold": fi, "auc_base": float(roc_auc_score(te.y, p0)), "auc_full": float(roc_auc_score(te.y, p1)),
                     "diff_ci95": ci, "boot_p_diff_le_0": p_le0, "test_events": int(te.y.sum()), "test_rows": int(len(te))}
            if model == "logit":
                null = perm_null(tr, te, base, SETS["TD_lp_structure"], model, B=100)
                entry["perm_null_auc_q95"] = float(np.percentile(null, 95))
                entry["perm_p"] = float((np.sum(np.array(null) >= entry["auc_full"]) + 1) / (len(null) + 1))
            inc.append(entry)
        mres["incremental_TD_over_B2"] = inc
        tres[model] = mres
    # single-feature rank IC (in-sample, all rows) as a descriptive screen
    ic = {}
    for c in ALL:
        r = stats.spearmanr(pop[c], pop.y)
        ic[c] = float(r.statistic)
    tres["univariate_spearman"] = dict(sorted(ic.items(), key=lambda kv: -abs(kv[1])))
    results["targets"][target] = tres
    print(target, json.dumps({m: {k: v for k, v in tres[m].items()} for m in ["logit", "gbm"]}, default=float)[:2500])

# multiple testing over every incremental test reported
pv, labels = [], []
for t, tr in results["targets"].items():
    for m in ["logit", "gbm"]:
        for e in tr[m]["incremental_TD_over_B2"]:
            if e:
                pv.append(e.get("perm_p", e["boot_p_diff_le_0"])); labels.append(f"{t}/{m}/fold{e['fold']}")
rej, adj = bh(pv, 0.05)
results["bh"] = [{"test": l, "p": p, "p_bh": a, "reject": bool(r)} for l, p, a, r in zip(labels, pv, adj, rej)]
save("e2.json", results)
d.to_pickle(os.path.join(DATA, "e2_rows.pkl"))
print(json.dumps(results["bh"], indent=0))
print(results["base_rates"], results["blocks"])
