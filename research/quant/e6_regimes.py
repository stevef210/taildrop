"""
E6. Regimes, change points, sequential detection, persistence and decay.

  (a) Bayesian online change-point detection (Adams & MacKay 2007; Normal model with unknown mean and
      variance, Normal-Gamma prior, constant hazard 1/24) on each pool's log depth (5% band, no
      withdrawals) within contiguous collector blocks, and on each pool's 15-minute log |return| from OHLCV.
      Change point = MAP run length drops to < 2. Lead/lag: share of depth change points followed within
      2 h by a volatility change point vs preceded within 2 h, against circularly shifted placebos.
  (b) MDL segmentation of each pool's Q series (piecewise constant, two-part code: Gaussian residual code
      + log2(n) bits per segment boundary + per-segment level), number of regimes per pool.
  (c) Sequential early warning of exit failure (Q at $2,000 / 5% reaching 0 from >= 1): one-sided CUSUM on
      30-min log depth decrements vs two plain rules (Q <= 1 now; depth < 1.5 x sale). Precision, recall,
      lead time. Thresholds are set on block A+B and evaluated on block C.
  (d) Decay: impulse response of pool-demeaned log depth and Q after a large move (|ret| > 3 sigma) and after
      a crunch (depth -25%), h = 0..6 cycles, with matched placebo times in the same pools.

  python research/quant/e6_regimes.py
"""
import sys, os
sys.path.insert(0, os.path.dirname(__file__))
from lib import *
from scipy import stats

rng = np.random.default_rng(6)
out = {}
pan = pd.read_pickle(os.path.join(DATA, "panel.pkl"))
pan = pan[pan.depth.notna()].sort_values(["pool", "cycle"])
cyc_all = np.sort(pan.cycle.unique())
blk_edges = np.r_[0, np.where(np.diff(cyc_all) > 3 * 3600)[0] + 1, len(cyc_all)]
cyc_block = {}
for i in range(len(blk_edges) - 1):
    for c in cyc_all[blk_edges[i]:blk_edges[i + 1]]:
        cyc_block[c] = i
pan["block"] = pan.cycle.map(cyc_block)

def bocpd(x, hazard=1 / 24, mu0=0.0, k0=0.1, a0=1.0, b0=None):
    """Adams & MacKay (2007) with Normal-Gamma conjugate prior. Returns MAP run length per step."""
    x = np.asarray(x, float)
    if b0 is None:
        b0 = max(np.var(x), 1e-6) * a0
    T = len(x)
    R = np.zeros(T + 1); R[0] = 1
    mu, k, a, b = np.array([mu0 if mu0 else x[0]]), np.array([k0]), np.array([a0]), np.array([b0])
    maprl = []
    for t, xt in enumerate(x):
        scale = np.sqrt(b * (k + 1) / (a * k))
        pred = stats.t.pdf(xt, 2 * a, loc=mu, scale=scale)
        r = R[: t + 1]
        growth = r * pred * (1 - hazard)
        cp = np.sum(r * pred * hazard)
        newR = np.r_[cp, growth]
        newR /= newR.sum()
        R = np.zeros(T + 1); R[: t + 2] = newR
        mu_n = (k * mu + xt) / (k + 1); k_n = k + 1; a_n = a + 0.5; b_n = b + k * (xt - mu) ** 2 / (2 * (k + 1))
        mu = np.r_[x[0] if not mu0 else mu0, mu_n]; k = np.r_[k0, k_n]; a = np.r_[a0, a_n]; b = np.r_[b0, b_n]
        maprl.append(int(np.argmax(newR)))
    return np.array(maprl)

def cps_from_rl(rl, min_gap=2):
    idx = [i for i in range(1, len(rl)) if rl[i] < 2 and rl[i - 1] >= 2]
    return idx

# ---------- (a) depth change points (collector) and volatility change points (15-min OHLCV)
o15 = load_ohlcv("m15")
dcp, vcp = {}, {}
n_series = 0
for (p, b), g in pan.groupby(["pool", "block"]):
    if len(g) < 10:
        continue
    n_series += 1
    x = np.log1p(g.depth.values)
    rl = bocpd(x)
    dcp.setdefault(p, []).extend(g.cycle.values[i] for i in cps_from_rl(rl))
t0, t1 = cyc_all[0] - 6 * 3600, cyc_all[-1] + 3600
for p, x in o15.items():
    x = x[(x.t >= t0) & (x.t <= t1)]
    if len(x) < 40:
        continue
    r = np.diff(np.log(x.c.values))
    lv = np.log(np.abs(r) + 1e-5)
    rl = bocpd(lv)
    vcp[p] = [x.t.values[i + 1] for i in cps_from_rl(rl)]
def leadlag(dcp, vcp, shift=0.0, win=7200):
    after = before = tot = 0
    for p, ds in dcp.items():
        vs = np.array(vcp.get(p, []))
        if not len(vs):
            continue
        for d in ds:
            d2 = d + shift
            tot += 1
            after += np.any((vs > d2) & (vs <= d2 + win))
            before += np.any((vs < d2) & (vs >= d2 - win))
    return tot, after / max(tot, 1), before / max(tot, 1)
tot, a_, b_ = leadlag(dcp, vcp)
plac = [leadlag(dcp, vcp, shift=s) for s in rng.uniform(-12 * 3600, 12 * 3600, 200)]
out["a_change_points"] = {
    "depth_series": n_series, "depth_cps": int(sum(len(v) for v in dcp.values())),
    "pools_with_depth_cp": int(sum(1 for v in dcp.values() if v)),
    "vol_series": len(vcp), "vol_cps": int(sum(len(v) for v in vcp.values())),
    "depth_cps_with_vol_data": tot,
    "share_vol_cp_within_2h_after_depth_cp": a_, "share_vol_cp_within_2h_before_depth_cp": b_,
    "placebo_after_mean": float(np.mean([x[1] for x in plac])), "placebo_after_q95": float(np.percentile([x[1] for x in plac], 95)),
    "placebo_before_mean": float(np.mean([x[2] for x in plac])), "placebo_before_q95": float(np.percentile([x[2] for x in plac], 95)),
}
print(json.dumps(out["a_change_points"], indent=1, default=float))

# ---------- (b) MDL segmentation of Q
def mdl_segments(q, max_k=8):
    q = np.asarray(q, float); n = len(q)
    best = None
    # dynamic programming over segmentations with k segments minimising SSE
    cs, cs2 = np.r_[0, np.cumsum(q)], np.r_[0, np.cumsum(q * q)]
    def sse(i, j):
        m = j - i; s = cs[j] - cs[i]
        return (cs2[j] - cs2[i]) - s * s / m
    INF = 1e18
    D = np.full((max_k + 1, n + 1), INF); D[0, 0] = 0
    for k in range(1, max_k + 1):
        for j in range(k, n + 1):
            D[k, j] = min(D[k - 1, i] + sse(i, j) for i in range(k - 1, j))
    for k in range(1, max_k + 1):
        s2 = max(D[k, n] / n, 0.25 / 12)  # quantisation floor for integer data
        L = 0.5 * n * np.log2(2 * np.pi * np.e * s2) + (k - 1) * np.log2(n) + k * 0.5 * np.log2(n)
        if best is None or L < best[1]:
            best = (k, L)
    return best[0]
segs = {}
for p, g in pan[pan.block == pan.groupby("pool").block.transform(lambda s: s.value_counts().idxmax())].groupby("pool"):
    q = g.Q.dropna().values
    if len(q) >= 12:
        segs[p] = mdl_segments(q)
sv = np.array(list(segs.values()))
out["b_mdl_Q_regimes"] = {"pools": len(sv), "share_1_regime": float((sv == 1).mean()), "share_2_regimes": float((sv == 2).mean()),
                          "share_3plus": float((sv >= 3).mean()), "max": int(sv.max())}
print(out["b_mdl_Q_regimes"])

# ---------- (c) sequential early warning of exit failure
pan["ld"] = np.log1p(pan.depth)
g = pan.groupby("pool", sort=False)
pan["consec"] = (pan.cycle - g.cycle.shift(1)).between(1790, 1810)
pan["dld"] = (pan.ld - g.ld.shift(1)).where(pan.consec, 0.0)
pan["Q_next"] = g.Q.shift(-1).where((g.cycle.shift(-1) - pan.cycle).between(1790, 1810))
pan["Q_next2"] = g.Q.shift(-2).where((g.cycle.shift(-2) - pan.cycle).between(3590, 3610))
# event: a failure onset within the next 2 cycles, from Q >= 1 now
pan["fail_soon"] = ((pan.Q >= 1) & ((pan.Q_next == 0) | (pan.Q_next2 == 0))).astype(int)
def cusum(series, k):
    s, out_ = 0.0, []
    for v in series:
        s = max(0.0, s + (-v) - k)
        out_.append(s)
    return np.array(out_)
pan["sale_ratio"] = pan.depth / 2000.0
def eval_rule(fr, alarm):
    a = fr[alarm & (fr.Q >= 1)]
    ev = fr[(fr.Q >= 1)]
    prec = float(a.fail_soon.mean()) if len(a) else np.nan
    rec = float(alarm[ev.index][ev.fail_soon == 1].mean()) if (ev.fail_soon == 1).any() else np.nan
    return {"alarms": int(len(a)), "precision": prec, "recall": rec, "base_rate": float(ev.fail_soon.mean())}
res_c = {}
train, test = pan[pan.block <= 1], pan[pan.block == 2]
best = None
for k in (0.0, 0.02, 0.05, 0.1):
    cs_ = pan.groupby(["pool", "block"], sort=False).dld.transform(lambda s: pd.Series(cusum(s.values, k), index=s.index))
    for h in (0.1, 0.2, 0.3, 0.5, 0.8):
        alarm = cs_ > h
        e = eval_rule(train, alarm)
        f1 = 2 * e["precision"] * e["recall"] / (e["precision"] + e["recall"]) if e["alarms"] and e["precision"] + e["recall"] > 0 else 0
        if best is None or f1 > best[0]:
            best = (f1, k, h, cs_)
f1, k, h, cs_ = best
res_c["cusum_selected_on_train"] = {"k": k, "h": h, "train_f1": f1, "test": eval_rule(test, cs_ > h)}
res_c["rule_Q_le_1"] = {"test": eval_rule(test, pan.Q <= 1)}
res_c["rule_depth_lt_1.5x_sale"] = {"test": eval_rule(test, pan.sale_ratio < 1.5)}
res_c["rule_Q_le_1_and_cusum"] = {"test": eval_rule(test, (pan.Q <= 1) & (cs_ > h))}
out["c_sequential_warning"] = res_c
print(json.dumps(res_c, indent=1, default=float))

# ---------- (d) decay after shocks
pp = pd.read_pickle(os.path.join(DATA, "e2_rows.pkl"))
sig = pp.groupby("pool").sig.first()
pan["sig"] = pan.pool.map(sig)
pan["ret"] = (pan.lp_bin - g.lp_bin.shift(1)).where(pan.consec)
pan["ldm"] = pan.ld - g.ld.transform("mean")
pan["Qm"] = np.log1p(pan.Q) - g.Q.transform(lambda s: np.log1p(s).mean())
H = 6
def impulse(mask):
    res = {"n": 0, "depth": [], "Q": []}
    D, Qs = [], []
    for p, gg in pan.groupby("pool", sort=False):
        cyc = gg.cycle.values; ldm = gg.ldm.values; qm = gg.Qm.values; m = mask.loc[gg.index].values
        for i in np.where(m)[0]:
            if i + H >= len(cyc) or i < 1:
                continue
            if not np.all(np.diff(cyc[i - 1: i + H + 1]) == 1800):
                continue
            D.append(ldm[i - 1: i + H + 1] - ldm[i - 1]); Qs.append(qm[i - 1: i + H + 1] - qm[i - 1])
    D, Qs = np.array(D), np.array(Qs)
    return D, Qs
res_d = {}
for lab, mask in (("large_move", (pan.ret.abs() / pan.sig > 3)), ("crunch25", (pan.dld < np.log(0.75)))):
    D, Qs = impulse(mask.fillna(False))
    # placebo: same pools, random times with no trigger
    PD, PQ = impulse(((~mask.fillna(False)) & (pd.Series(rng.random(len(pan)), index=pan.index) < mask.mean())))
    res_d[lab] = {"events": int(len(D)), "h": list(range(-1, H + 1)),
                  "depth_mean": D.mean(0).round(4).tolist(), "depth_placebo": PD.mean(0).round(4).tolist(),
                  "depth_ci95_h6": np.percentile([D[rng.integers(0, len(D), len(D))].mean(0)[-1] for _ in range(500)], [2.5, 97.5]).round(4).tolist(),
                  "logQ_mean": Qs.mean(0).round(4).tolist(), "logQ_placebo": PQ.mean(0).round(4).tolist(),
                  "share_recovered_half_by_h6": float(np.mean((D[:, -1] - D[:, 1]) >= -0.5 * D[:, 1])) if lab == "crunch25" else None}
out["d_decay"] = res_d
print(json.dumps(res_d, indent=1, default=float))
save("e6.json", out)
