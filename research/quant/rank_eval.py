"""
Ranking architectures for a possible opportunity ("Trading") ranking, evaluated walk-forward with costed
counterfactual execution. Research prototype only: no UI, no advice, and the evaluation is about whether
any ranking survives costs on this sample, not about profit.

Setting. At each collector cycle t (30 min), for each pool, decide whether buying $2,000 of the base token
and selling it at t+1 would have been worthwhile. Long-only (spot DEX). Everything used to rank is known at t.

Costs (approximations, labelled in the doc):
  entry  = fee_t + eps/2 * min(1, S / depth_t)            (buy-side depth is not collected; sell-side used)
  exit   = fee_{t+1} + eps/2 * f + eps * (1 - f), f = min(1, depth_{t+1} / S), realised at t+1.
           When the sale does not fit in the 5% band (f < 1) the remainder is charged exactly eps, a lower
           bound (it trades at a discount of at least eps), and the row is flagged "exit failed".
  Impact inside the band assumes liquidity spread evenly over the band (average discount eps/2 * S/D).
  S = $2,000, eps = 5%. Gross = on-chain 30-min log return of the base in quote units.

Signal selection happens inside each training fold (per-cycle cross-sectional rank IC with BH at q = 0.10),
so the test fold never influences which signals are used.

Architectures
  W   weighted z-sum of the selected signals (the baseline the brief warns against)
  A1  gated funnel: Unusual -> Significant -> Actionable -> Executable, rank by net lower confidence bound
  A2  Bayesian decision rule: expected net edge with an exit-failure penalty, P(exit ok) from a logit
  A3  Pareto layers over (edge LCB, -cost, P(exit ok), Q) with bootstrap-averaged layer
  A4  sequential e-process gate per signal (betting martingale on the sign of the top-minus-bottom spread),
      signals switch on only while their e-value >= 1/alpha_on; rank by A2 inside the gate
Baselines: random, top 24h volume, top 1h momentum, top isolation-forest anomaly, top |past return|.

  python research/quant/rank_eval.py
"""
import sys, os
sys.path.insert(0, os.path.dirname(__file__))
from lib import *
from scipy import stats
from sklearn.linear_model import Ridge, LogisticRegression
from sklearn.preprocessing import StandardScaler
from sklearn.ensemble import IsolationForest

rng = np.random.default_rng(2026)
S_USD, EPS, N_TOP = float(os.environ.get("SALE_USD", 2000)), 0.05, 5
d = pd.read_pickle(os.path.join(DATA, "e2_rows.pkl"))
d = d[d.ret_next.notna()].copy()
g = d.groupby("pool", sort=False)
# realised next-cycle state for the exit
pan = pd.read_pickle(os.path.join(DATA, "panel.pkl"))[["pool", "cycle", "fee", "depth", "Q"]]
nxt = pan.rename(columns={"fee": "fee_n", "depth": "depth_n", "Q": "Q_n"}).assign(cycle=lambda x: x.cycle - 1800)
d = d.merge(nxt, on=["pool", "cycle"], how="left")
fE = np.minimum(1, d.depth.clip(lower=0) / S_USD)
d["cost_entry"] = np.where(fE < 1, d.fee + EPS / 2 * fE + EPS * (1 - fE), d.fee + EPS / 2 * S_USD / d.depth.clip(lower=1))
d["exit_failed"] = (d.depth_n < S_USD).astype(int)
fN = np.minimum(1, d.depth_n.clip(lower=0) / S_USD)
d["cost_exit"] = np.where(d.exit_failed == 1, d.fee_n + EPS / 2 * fN + EPS * (1 - fN), d.fee_n + EPS / 2 * S_USD / d.depth_n.clip(lower=1))
d["net"] = d.ret_next - d.cost_entry - d.cost_exit
d["exp_cost"] = 2 * d.cost_entry  # known at t (assumes the exit state equals the entry state)
d["exit_ok_next"] = (d.Q_n >= 1).astype(int) if S_USD == 2000 else (d.depth_n >= S_USD).astype(int)

CAND = ["absret_z", "ret", "chg24", "lvol", "dlvol", "ltx", "lres", "dlres", "ldepth", "dldepth", "exec_share", "lfee", "dlfee",
        "lQ", "dQ", "frag1", "frag5", "naive_gap", "lQ500", "lQ10k", "top1", "dtop1", "lctrl", "dctrl", "band_shape"]
EXIT_F = ["lQ", "ldepth", "lfee", "frag1", "lctrl", "absret_z", "lres", "dldepth", "dQ"]

def select_signals(tr):
    rows = []
    for f in CAND:
        ic = tr.groupby("cycle").apply(lambda x: stats.spearmanr(x[f], x.ret_next).statistic if x[f].std() > 0 else np.nan, include_groups=False).dropna()
        bs = [rng.choice(ic.values, len(ic)).mean() for _ in range(1000)]
        p = 2 * min(np.mean(np.array(bs) <= 0), np.mean(np.array(bs) >= 0))
        rows.append((f, ic.mean(), max(p, 1e-3)))
    rej, _ = bh([r[2] for r in rows], 0.10)
    sel = [(f, np.sign(m)) for (f, m, p), r in zip(rows, rej) if r]
    return sel, rows

def fit_models(tr, sel):
    cols = [f for f, _ in sel]
    sc = StandardScaler().fit(tr[cols])
    X = sc.transform(tr[cols])
    ridge = Ridge(alpha=50.0).fit(X, tr.ret_next)
    # bootstrap over cycles for coefficient uncertainty
    uc = tr.cycle.unique(); gi = tr.groupby("cycle").indices
    boots = []
    for _ in range(200):
        s = np.concatenate([gi[c] for c in rng.choice(uc, len(uc))])
        boots.append(Ridge(alpha=50.0).fit(X[s], tr.ret_next.values[s]))
    resid_sd = float(np.std(tr.ret_next - ridge.predict(X)))
    sc2 = StandardScaler().fit(tr[EXIT_F])
    ex = LogisticRegression(C=0.5, max_iter=2000).fit(sc2.transform(tr[EXIT_F]), tr.exit_ok_next)
    # pool-level robust baseline of the signals (for the "unusual" gate)
    med = tr.groupby("pool")[cols].median(); mad = tr.groupby("pool")[cols].apply(lambda x: (x - x.median()).abs().median() * 1.4826)
    return {"cols": cols, "signs": np.array([s for _, s in sel]), "sc": sc, "ridge": ridge, "boots": boots, "resid_sd": resid_sd,
            "sc2": sc2, "ex": ex, "med": med, "mad": mad}

def score(te, M):
    te = te.copy()
    X = M["sc"].transform(te[M["cols"]])
    te["mu"] = M["ridge"].predict(X)
    B = np.column_stack([b.predict(X) for b in M["boots"]])
    te["mu_lcb"] = np.percentile(B, 10, axis=1)
    te["mu_sd"] = np.sqrt(B.var(1) + M["resid_sd"] ** 2)
    te["p_exit"] = M["ex"].predict_proba(M["sc2"].transform(te[EXIT_F]))[:, 1]
    te["wz"] = (X * M["signs"]).sum(1)
    # family confirmation: ridge sign and rank-composite sign agree
    rk = te.groupby("cycle")[M["cols"]].rank(pct=True).values - 0.5
    te["rankcomp"] = (rk * M["signs"]).sum(1)
    te["confirm"] = (np.sign(te.mu - te.groupby("cycle").mu.transform("median")) == np.sign(te.rankcomp)).astype(int)
    m = M["med"].reindex(te.pool).values; s = M["mad"].reindex(te.pool).values
    z = np.abs((te[M["cols"]].values - m) / np.where(s > 0, s, np.nan))
    te["unusual_z"] = np.nan_to_num(np.nanmax(z, axis=1), nan=0.0)
    # significance of the unusual move per cycle: two-sided normal p of max-z with Bonferroni over signals, then BH per cycle
    p = np.minimum(1, 2 * stats.norm.sf(te.unusual_z) * len(M["cols"]))
    te["p_unusual"] = p
    te["sig"] = 0
    for c, ix in te.groupby("cycle").indices.items():
        rej, _ = bh(p[ix], 0.10)
        te.iloc[ix, te.columns.get_loc("sig")] = rej.astype(int)
    te["net_lcb"] = te.mu_lcb - te.exp_cost
    te["exp_net_A2"] = te.mu - te.exp_cost - (1 - te.p_exit) * EPS
    te["p_net_pos"] = stats.norm.cdf((te.mu - te.exp_cost) / te.mu_sd)
    return te

def pareto_layers(F):
    n = len(F); layer = np.zeros(n, int); remaining = np.arange(n); L = 0
    while len(remaining):
        sub = F[remaining]
        dom = np.array([np.any(np.all(sub >= sub[i], 1) & np.any(sub > sub[i], 1)) for i in range(len(sub))])
        layer[remaining[~dom]] = L; remaining = remaining[dom]; L += 1
    return layer

def evaluate(te, rankcol, gate=None, ascending=False, n=N_TOP):
    picks = []
    for c, x in te.groupby("cycle"):
        if gate is not None:
            x = x[gate.loc[x.index]]
        if not len(x):
            continue
        picks.append(x.sort_values(rankcol, ascending=ascending).head(n))
    if not picks:
        return {"selections": 0}
    P = pd.concat(picks)
    per_cycle = P.groupby("cycle").net.mean()
    bs = [rng.choice(per_cycle.values, len(per_cycle)).mean() for _ in range(2000)]
    return {"selections": int(len(P)), "cycles_with_pick": int(per_cycle.size),
            "mean_gross": float(P.ret_next.mean()), "mean_cost": float((P.cost_entry + P.cost_exit).mean()),
            "mean_net": float(P.net.mean()), "net_ci95_cycle_boot": [float(x) for x in np.percentile(bs, [2.5, 97.5])],
            "hit_rate_net_pos": float((P.net > 0).mean()), "exit_failed_rate": float(P.exit_failed.mean()),
            "next_Q0_rate": float((P.Q_n == 0).mean()), "median_Q": float(P.Q.median())}

blocks = sorted(d.block.unique())
folds = [(d[d.block == blocks[0]], d[d.block == blocks[1]]), (d[d.block <= blocks[1]], d[d.block == blocks[2]])]
report = {"setting": {"sale_usd": S_USD, "eps": EPS, "top_n": N_TOP, "horizon_min": 30}, "folds": []}
for fi, (tr, te) in enumerate(folds):
    sel, ictab = select_signals(tr)
    fold = {"fold": fi, "train_cycles": int(tr.cycle.nunique()), "test_cycles": int(te.cycle.nunique()),
            "selected": [(f, int(s)) for f, s in sel], "train_ic": [(f, float(m), float(p)) for f, m, p in sorted(ictab, key=lambda r: r[2])[:8]]}
    if not sel:
        fold["note"] = "no signal survived BH on the training fold"
        report["folds"].append(fold)
        continue
    M = fit_models(tr, sel)
    T = score(te, M)
    # isolation forest baseline (fit on train)
    zf = ["absret_z", "dlres", "dldepth", "dlfee", "dQ", "dtop1", "dctrl"]
    iso = IsolationForest(n_estimators=300, random_state=0).fit(tr[zf])
    T["iso"] = -iso.score_samples(T[zf])
    T["rand"] = rng.random(len(T))
    # A1 gates
    U = T.unusual_z >= 2
    Sg = U & (T.sig == 1)
    A = Sg & (T.mu_lcb > 0) & (T.confirm == 1)
    E = A & (T.Q >= 2) & (T.net_lcb > 0) & (T.flags == 0)
    fold["funnel_rows"] = {"all": int(len(T)), "unusual": int(U.sum()), "significant": int(Sg.sum()), "actionable": int(A.sum()), "executable": int(E.sum())}
    # A3 Pareto (bootstrap-averaged layer)
    layers = np.zeros(len(T))
    T["_i"] = np.arange(len(T))
    for c, ix in T.groupby("cycle").indices.items():
        sub = T.iloc[ix]
        acc = np.zeros(len(ix))
        Bmu = np.column_stack([b.predict(M["sc"].transform(sub[M["cols"]])) for b in M["boots"][:40]])
        for j in range(Bmu.shape[1]):
            F = np.column_stack([Bmu[:, j] - sub.exp_cost.values, -sub.exp_cost.values, sub.p_exit.values, sub.Q.values])
            acc += pareto_layers(F)
        layers[ix] = acc / Bmu.shape[1]
    T["pareto_layer"] = layers
    # A4 e-process gate on each selected signal, updated sequentially through the test fold (no look-ahead:
    # the e-value used at cycle t only includes outcomes up to t-1)
    lam = 0.5
    cycles = sorted(T.cycle.unique())
    e = {f: 1.0 for f in M["cols"]}
    active_log, active = [], {}
    for c in cycles:
        x = T[T.cycle == c]
        active[c] = [f for f in M["cols"] if e[f] >= 0.5]  # switch off once evidence has fallen to 1/2 (loss of confidence)
        active_log.append({"cycle": datetime.fromtimestamp(c, timezone.utc).isoformat()[:16], **{f: round(e[f], 3) for f in M["cols"]}})
        for f, s in zip(M["cols"], M["signs"]):
            q = x[f].rank(pct=True) * s
            top, bot = x[q >= q.quantile(0.8)].ret_next.mean(), x[q <= q.quantile(0.2)].ret_next.mean()
            e[f] *= 1 + lam * np.sign(top - bot)
    T["a4_on"] = [len(active[c]) > 0 for c in T.cycle]
    fold["a4_e_values"] = active_log[-1]
    fold["a4_e_path"] = active_log
    fold["results"] = {
        "random": evaluate(T, "rand"),
        "top_volume24h": evaluate(T, "lvol"),
        "top_momentum_1h_ret": evaluate(T, "ret"),
        "top_abs_past_return": evaluate(T, "absret_z"),
        "top_isolation_forest": evaluate(T, "iso"),
        "W_weighted_z": evaluate(T, "wz"),
        "A1_funnel_executable": evaluate(T, "net_lcb", gate=E),
        "A1_without_exec_gate(actionable)": evaluate(T, "net_lcb", gate=A),
        "A2_bayes_exp_net": evaluate(T, "exp_net_A2"),
        "A2_only_if_exp_net_pos": evaluate(T, "exp_net_A2", gate=T.exp_net_A2 > 0),
        "A3_pareto": evaluate(T, "pareto_layer", ascending=True),
        "A4_eprocess_gate_then_A2": evaluate(T, "exp_net_A2", gate=pd.Series(T.a4_on.values, index=T.index)),
        "oracle_gross_top": evaluate(T, "ret_next"),
        "oracle_net_top": evaluate(T, "net"),
    }
    # anomaly vs opportunity: rank correlation and top-N overlap within cycle
    ov, rc = [], []
    for c, x in T.groupby("cycle"):
        ta = set(x.sort_values("iso", ascending=False).head(10).index); tb = set(x.sort_values("exp_net_A2", ascending=False).head(10).index)
        ov.append(len(ta & tb) / 10); rc.append(stats.spearmanr(x.iso, x.net).statistic)
    fold["anomaly_vs_opportunity"] = {"top10_overlap_iso_vs_A2": float(np.mean(ov)), "spearman_iso_vs_realised_net": float(np.nanmean(rc))}
    # calibration of P(exit ok)
    fold["exit_model_brier"] = float(np.mean((T.p_exit - T.exit_ok_next) ** 2)); fold["exit_base"] = float(T.exit_ok_next.mean())
    fold["cost_summary"] = {"median_round_trip_cost": float((T.cost_entry + T.cost_exit).median()), "median_abs_gross": float(T.ret_next.abs().median()),
                            "share_rows_gross_gt_cost": float((T.ret_next > T.cost_entry + T.cost_exit).mean())}
    report["folds"].append(fold)
    print(json.dumps({k: v for k, v in fold.items() if k not in ("a4_e_path",)}, indent=1, default=float)[:6000])
save(f"rank_eval_{int(S_USD)}.json", report)
