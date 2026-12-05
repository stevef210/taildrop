"""
E1. Reported vs executable liquidity, and the dynamics of Exit Quorum.

  python research/quant/e1_gap_dynamics.py

Writes research/quant/out/e1.json. Unit of analysis: (pool, collector cycle); consecutive pairs are
cycles exactly 30 minutes apart (pairs across the two long collector gaps are dropped).
"""
import sys, os
sys.path.insert(0, os.path.dirname(__file__))
from lib import *
from scipy import stats

df = pd.read_pickle(os.path.join(DATA, "panel.pkl"))
df = df[df.Q.notna() & (df.reserve > 0)].copy()
res = {}

# ---------- A. cross-section: how much of executable depth does reported TVL explain?
cs = []
for c, g in df.groupby("cycle"):
    if len(g) < 100:
        continue
    lr, ld, l1 = np.log(g.reserve), np.log1p(g.depth), np.log1p(g.worst1.fillna(0))
    cs.append({
        "rho_res_depth": stats.spearmanr(g.reserve, g.depth).statistic,
        "rho_res_worst1": stats.spearmanr(g.reserve, g.worst1, nan_policy="omit").statistic,
        "rho_res_Q": stats.spearmanr(g.reserve, g.Q).statistic,
        "rho_vol_Q": stats.spearmanr(g.vol24, g.Q).statistic,
        "rho_ctrl_Q": stats.spearmanr(g.ctrl, g.Q).statistic,
        "r2_logdepth_on_logres": np.corrcoef(lr, ld)[0, 1] ** 2,
        "share_Q0": float((g.Q == 0).mean()),
        "share_Q0_res100k": float(((g.Q == 0) & (g.reserve >= 1e5)).sum() / max(1, (g.reserve >= 1e5).sum())),
        "median_exec_share": float(np.median(g.depth / g.reserve)),
    })
cs = pd.DataFrame(cs)
res["cross_section"] = {k: {"median": float(cs[k].median()), "min": float(cs[k].min()), "max": float(cs[k].max())} for k in cs}
res["cross_section"]["cycles"] = len(cs)

# reserve decile vs Q distribution (pooled)
df["res_dec"] = pd.qcut(np.log(df.reserve), 10, labels=False)
res["Q_by_reserve_decile"] = df.groupby("res_dec").agg(
    reserve_med=("reserve", "median"), Q_med=("Q", "median"), Q0=("Q", lambda x: float((x == 0).mean())),
    exec_share=("depth", "median")).assign(exec_share=lambda x: x.exec_share / x.reserve_med).reset_index().to_dict("records")

# ---------- B. consecutive 30-min pairs: changes
g = df.groupby("pool", sort=False)
for c in ["cycle", "Q", "depth", "worst1", "reserve", "lp_bin", "ctrl", "fee", "hhi", "top1", "vol24", "positions"]:
    df[c + "_prev"] = g[c].shift(1)
pp = df[(df.cycle - df.cycle_prev).between(1790, 1810)].copy()
pp["dQ"] = pp.Q - pp.Q_prev
pp["dld"] = np.log1p(pp.depth) - np.log1p(pp.depth_prev)
pp["dl1"] = np.log1p(pp.worst1) - np.log1p(pp.worst1_prev)
pp["dlr"] = np.log(pp.reserve) - np.log(pp.reserve_prev)
pp["dret"] = pp.lp_bin - pp.lp_bin_prev  # on-chain log return of base in quote, exact to one bin
pp["dctrl"] = pp.ctrl - pp.ctrl_prev
pp["dfee"] = np.log(pp.fee) - np.log(pp.fee_prev)
pp = pp.replace([np.inf, -np.inf], np.nan)
res["pairs"] = int(len(pp))
res["share_Q_changed"] = float((pp.dQ != 0).mean())
res["share_depth_moved_5pct"] = float((pp.dld.abs() > np.log(1.05)).mean())
res["share_reserve_flat_depth_moved"] = float(((pp.dlr.abs() < 0.01) & (pp.dld.abs() > np.log(1.05))).mean())

# within-pool R^2 of depth changes on reported TVL change vs on-chain price change vs both
def r2(y, X):
    X = np.column_stack([np.ones(len(y))] + X)
    beta, *_ = np.linalg.lstsq(X, y, rcond=None)
    e = y - X @ beta
    return 1 - e.var() / y.var()
q = pp.dropna(subset=["dld", "dlr", "dret", "dfee", "dctrl"])
q = q[q.dld.abs() < 5]
y = q.dld.values
res["depth_change_R2"] = {
    "reported_tvl": r2(y, [q.dlr.values]),
    "onchain_return": r2(y, [q.dret.values, q.dret.abs().values]),
    "tvl_and_return": r2(y, [q.dlr.values, q.dret.values, q.dret.abs().values]),
    "plus_fee_and_lp_count": r2(y, [q.dlr.values, q.dret.values, q.dret.abs().values, q.dfee.values, q.dctrl.values]),
    "n": int(len(q)),
}
y1 = q.dl1.replace([np.inf, -np.inf], np.nan).fillna(0).values
res["worst1_change_R2"] = {
    "reported_tvl": r2(y1, [q.dlr.values]),
    "tvl_and_return": r2(y1, [q.dlr.values, q.dret.values, q.dret.abs().values]),
    "plus_fee_and_lp_count": r2(y1, [q.dlr.values, q.dret.values, q.dret.abs().values, q.dfee.values, q.dctrl.values]),
}
# depth moves with flat TVL: how often does the price (bin) not move at all?
flat = q[(q.dlr.abs() < 0.01) & (q.dld.abs() > np.log(1.05))]
res["flat_tvl_depth_moves"] = {"n": int(len(flat)), "share_with_no_bin_move": float((flat.dret == 0).mean()),
                               "share_with_fee_move_gt10pct": float((flat.dfee.abs() > np.log(1.1)).mean())}

# ---------- C. Q dynamics
def bucket(x):
    return np.select([x == 0, x == 1, x <= 3, x <= 7], [0, 1, 2, 3], 4)
pp["b0"], pp["b1"] = bucket(pp.Q_prev), bucket(pp.Q)
T = pd.crosstab(pp.b0, pp.b1, normalize="index")
res["Q_transition"] = {"buckets": ["0", "1", "2-3", "4-7", "8+"], "matrix": T.values.round(4).tolist(),
                       "counts": pd.crosstab(pp.b0, pp.b1).values.tolist()}
per = pp.groupby("pool").agg(n=("dQ", "size"), flips=("dQ", lambda x: float((x != 0).mean())),
                             absdQ=("dQ", lambda x: float(x.abs().mean())), Qm=("Q", "mean"), name=("name", "first"))
per = per[per.n >= 20]
per["flicker"] = per.absdQ / (per.Qm + 1)
res["Q_flicker"] = {"pools": int(len(per)), "median_flip_rate": float(per.flips.median()),
                    "top": per.sort_values("flicker", ascending=False).head(12).reset_index()[["name", "pool", "n", "flips", "absdQ", "Qm", "flicker"]].assign(pool=lambda x: x.pool.str[:4]).to_dict("records")}
# lag-1 autocorrelation of Q within pool (pooled demeaned)
pp["Qd"] = pp.Q - pp.groupby("pool").Q.transform("mean")
pp["Qpd"] = pp.Q_prev - pp.groupby("pool").Q.transform("mean")
res["Q_within_ac1"] = float(np.corrcoef(pp.Qd, pp.Qpd)[0, 1])

# relation between Q moves and price moves: how often does Q move with no bin move?
res["Q_moves_without_bin_move"] = float(((pp.dQ != 0) & (pp.dret == 0)).sum() / max(1, (pp.dQ != 0).sum()))
res["Q_moves_without_bin_or_lp_count_move"] = float(((pp.dQ != 0) & (pp.dret == 0) & (pp.dctrl == 0)).sum() / max(1, (pp.dQ != 0).sum()))

# ---------- D. TVL up but Q down (reported improves, executable worsens): base rates vs chance
both = pp.dropna(subset=["dlr"])
up = both.dlr > np.log(1.05)
dn = both.dQ < 0
res["tvl_up5_Q_down"] = {"n_tvl_up": int(up.sum()), "P(Q down | TVL up 5%)": float(dn[up].mean()), "P(Q down)": float(dn.mean())}

save("e1.json", res)
pp.to_pickle(os.path.join(DATA, "pairs.pkl"))
print(json.dumps({k: v for k, v in res.items() if k not in ("Q_by_reserve_decile",)}, indent=1, default=float)[:6000])
