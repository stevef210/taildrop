"""
E9. The known leads from the change study, re-checked on the collector history, and robustness of the one
directional signal found in E2b.

  (a) Fixed-fee pools: share of pools whose active fee never changes across cycles.
  (b) Single-LP / two-LP pools: how much they weigh in the panel and whether E2's findings survive without them.
  (c) Pegged pairs (both sides staked SOL / stablecoins): depth volatility vs the rest.
  (d) KLED/SOL and BTC/SOL: Q path and where they sit in the flicker ranking.
  (e) dldepth -> next return: does it survive (i) controlling for the past return and bin bounce,
      (ii) excluding pools with <= 2 controllers, (iii) per block?

  python research/quant/e9_leads.py
"""
import sys, os
sys.path.insert(0, os.path.dirname(__file__))
from lib import *
from scipy import stats

rng = np.random.default_rng(9)
out = {}
pan = pd.read_pickle(os.path.join(DATA, "panel.pkl"))
pan = pan[pan.depth.notna()]
d = pd.read_pickle(os.path.join(DATA, "e2_rows.pkl"))

# (a) fixed fee
fs = pan.groupby("pool").fee.agg(lambda s: s.nunique())
out["a_fixed_fee"] = {"pools": int(len(fs)), "fee_never_changes": int((fs == 1).sum()), "share": float((fs == 1).mean())}

# (b) thin-controller pools
cm = pan.groupby("pool").ctrl.median()
out["b_controllers"] = {"pools_ctrl_le_1": int((cm <= 1).sum()), "pools_ctrl_le_2": int((cm <= 2).sum()),
                        "rows_share_ctrl_le_2": float((pan.ctrl <= 2).mean()),
                        "Q_values_when_ctrl_le_1": pan[pan.ctrl <= 1].Q.value_counts().to_dict()}

# (c) pegged pairs
PEG = ["SOL", "USDC", "USDT", "USD", "INF", "JUP", "MSOL", "BSOL", "JITO", "HSOL", "BNSOL", "DSOL", "VSOL", "PYUSD", "USDS", "USDE"]
def pegged(name):
    a, b = [x.strip().upper() for x in name.split("/")]
    stable = {"USDC", "USDT", "PYUSD", "USDS", "USDE", "USD1", "USDG", "FDUSD"}
    lst = lambda x: x.endswith("SOL") or x in ("INF",)
    return (a in stable and b in stable) or (lst(a) and lst(b))
pan["peg"] = pan.name.map(pegged)
pp = pd.read_pickle(os.path.join(DATA, "pairs.pkl")).replace([np.inf, -np.inf], np.nan)
pp["peg"] = pp.name.map(pegged)
vol = pp.groupby("pool").agg(sd_dld=("dld", "std"), sd_ret=("dret", "std"), peg=("peg", "first"), name=("name", "first"))
out["c_pegged"] = {"pegged_pools": vol[vol.peg].name.tolist(),
                   "median_sd_depth_change_pegged": float(vol[vol.peg].sd_dld.median()),
                   "median_sd_depth_change_other": float(vol[~vol.peg].sd_dld.median()),
                   "median_sd_return_pegged": float(vol[vol.peg].sd_ret.median()),
                   "median_sd_return_other": float(vol[~vol.peg].sd_ret.median()),
                   "ratio_depthvol_to_returnvol_pegged": float((vol[vol.peg].sd_dld / vol[vol.peg].sd_ret.replace(0, np.nan)).median()),
                   "ratio_depthvol_to_returnvol_other": float((vol[~vol.peg].sd_dld / vol[~vol.peg].sd_ret.replace(0, np.nan)).median()),
                   "mannwhitney_p_depthvol": float(stats.mannwhitneyu(vol[vol.peg].sd_dld.dropna(), vol[~vol.peg].sd_dld.dropna()).pvalue) if vol.peg.sum() >= 3 else None}
# bin-crossing share for pegged pools: how often the active bin changes, and depth move when it does vs not
pk = pp[pp.peg]
out["c_pegged"]["share_pairs_bin_moved"] = float((pk.dret != 0).mean()) if len(pk) else None
out["c_pegged"]["median_|dld|_bin_moved"] = float(pk[pk.dret != 0].dld.abs().median()) if len(pk) else None
out["c_pegged"]["median_|dld|_bin_still"] = float(pk[pk.dret == 0].dld.abs().median()) if len(pk) else None

# (d) named pools
named = {}
fl = pp.groupby("pool").agg(flips=("dQ", lambda x: float((x != 0).mean())), n=("dQ", "size"), name=("name", "first"))
fl["rank"] = fl.flips.rank(ascending=False)
for key in ["KLED", "BTC", "JupSOL"]:
    for p, r in fl[fl.name.str.contains(key, case=False)].iterrows():
        q = pan[pan.pool == p].sort_values("cycle").Q.astype(int).tolist()
        named[f"{r['name']} {p[:4]}"] = {"Q_path": q, "flip_rate": r.flips, "flip_rank_of": f"{int(r['rank'])}/{len(fl)}"}
out["d_named"] = named

# (e) robustness of dldepth -> next return
def ic_by_cycle(fr, col):
    v = fr.groupby("cycle").apply(lambda x: stats.spearmanr(x[col], x.ret_next).statistic if x[col].std() > 0 else np.nan, include_groups=False).dropna()
    bs = [rng.choice(v.values, len(v)).mean() for _ in range(2000)]
    return {"mean_ic": float(v.mean()), "ci95": [float(x) for x in np.percentile(bs, [2.5, 97.5])], "cycles": int(len(v))}
# residualise dldepth on ret, |ret|, and bin bounce indicator per cycle
def resid(fr):
    fr = fr.copy()
    out_ = np.full(len(fr), np.nan)
    for c, ix in fr.groupby("cycle").indices.items():
        x = fr.iloc[ix]
        X = np.column_stack([np.ones(len(x)), x.ret, x.ret.abs(), np.sign(x.ret), x.dlres, x.dlfee])
        beta, *_ = np.linalg.lstsq(X, x.dldepth.values, rcond=None)
        out_[ix] = x.dldepth.values - X @ beta
    fr["dld_res"] = out_
    return fr
dr = resid(d)
res_e = {"raw": ic_by_cycle(d, "dldepth"), "residualised_on_ret_absret_sign_dlres_dlfee": ic_by_cycle(dr, "dld_res"),
         "excluding_ctrl_le_2": ic_by_cycle(d[d.ctrl > 2], "dldepth")}
for b in sorted(d.block.unique()):
    res_e[f"block{int(b)}"] = ic_by_cycle(d[d.block == b], "dldepth")
# economic size: top-minus-bottom quintile spread in next return, gross, per cycle
spr = []
for c, x in d.groupby("cycle"):
    q = x.dldepth.rank(pct=True)
    spr.append(x[q >= 0.8].ret_next.mean() - x[q <= 0.2].ret_next.mean())
spr = np.array(spr)
res_e["top_minus_bottom_quintile_gross_30min"] = {"mean": float(spr.mean()), "ci95": [float(x) for x in np.percentile([rng.choice(spr, len(spr)).mean() for _ in range(2000)], [2.5, 97.5])]}
# direction split: depth up vs depth down
res_e["mean_next_ret_when_depth_rose_10pct"] = float(d[d.dldepth > np.log(1.1)].ret_next.mean())
res_e["mean_next_ret_when_depth_fell_10pct"] = float(d[d.dldepth < np.log(0.9)].ret_next.mean())
res_e["mean_next_ret_all"] = float(d.ret_next.mean())
out["e_dldepth_robustness"] = res_e
save("e9.json", out)
print(json.dumps(out, indent=1, default=float)[:7000])
