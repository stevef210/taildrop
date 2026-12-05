"""
E3. Cross-pool dependence and self-/cross-excitation of executable-liquidity events.

  (a) Same-token pools: correlation of 30-min depth changes and on-chain returns for pools sharing a base
      token, against random pool pairs (permutation null).
  (b) Shared-LP graph (from the full panel read 2026-12-03-b): pools are linked when one owner holds
      positions in both. Do linked pools co-move in depth more than unlinked pairs with the same
      token/quote structure? Spectral clustering of the graph Laplacian.
  (c) Discrete-time Hawkes / self-exciting logit: P(event in pool i at t+1) as a function of the pool's own
      event at t, events in same-token pools at t, events in LP-linked pools at t, and the market-wide event
      fraction at t. Event = depth with no withdrawals falls >= 10% in 30 min ("crunch10"), or Q falls.
      Fitted with pooled logit, coefficients with cycle-block bootstrap CIs.
  (d) Exponential-kernel Hawkes on the pooled crunch event times (continuous time, MLE), branching ratio.

  python research/quant/e3_crosspool.py
"""
import sys, os, itertools
sys.path.insert(0, os.path.dirname(__file__))
from lib import *
from scipy import stats, optimize
from sklearn.linear_model import LogisticRegression

rng = np.random.default_rng(11)
pp = pd.read_pickle(os.path.join(DATA, "pairs.pkl"))
pp = pp.replace([np.inf, -np.inf], np.nan)
out = {}

W = pp.pivot_table(index="cycle", columns="pool", values="dld")
R = pp.pivot_table(index="cycle", columns="pool", values="dret")
Qd = pp.pivot_table(index="cycle", columns="pool", values="dQ")
base_of = pp.groupby("pool").base.first()
quote_of = pp.groupby("pool").quoteMint.first()
name_of = pp.groupby("pool").name.first()
pools = [p for p in W.columns if W[p].notna().sum() >= 25]

def pair_corr(M, a, b):
    x = M[[a, b]].dropna()
    if len(x) < 20 or x[a].std() == 0 or x[b].std() == 0:
        return np.nan
    return stats.spearmanr(x[a], x[b]).statistic

# ---------- (a) same-token pairs
same = [(a, b) for a, b in itertools.combinations(pools, 2) if base_of[a] == base_of[b]]
allpairs = list(itertools.combinations(pools, 2))
rand = [allpairs[i] for i in rng.choice(len(allpairs), 3000, replace=False)]
res_a = {}
for lab, M in (("depth_change", W), ("return", R)):
    s = np.array([pair_corr(M, a, b) for a, b in same]); s = s[np.isfinite(s)]
    r = np.array([pair_corr(M, a, b) for a, b in rand]); r = r[np.isfinite(r)]
    # permutation: difference of means
    allv = np.concatenate([s, r]); obs = s.mean() - r.mean()
    null = []
    for _ in range(2000):
        perm = rng.permutation(allv)
        null.append(perm[:len(s)].mean() - perm[len(s):].mean())
    res_a[lab] = {"same_token_pairs": int(len(s)), "same_mean_rho": float(s.mean()), "random_mean_rho": float(r.mean()),
                  "perm_p": float((np.sum(np.abs(null) >= abs(obs)) + 1) / 2001),
                  "same_token_opposite_sign_share": float((s < 0).mean())}
# opposite movers detail (ZBCN-like): same-token pairs whose depth changes are negatively correlated
detail = []
for a, b in same:
    rd, rr = pair_corr(W, a, b), pair_corr(R, a, b)
    detail.append({"a": name_of[a] + " " + a[:4], "b": name_of[b] + " " + b[:4], "rho_depth": rd, "rho_return": rr})
res_a["pairs"] = sorted(detail, key=lambda x: (x["rho_depth"] if np.isfinite(x["rho_depth"]) else 9))
out["a_same_token"] = res_a
print("a", json.dumps({k: v for k, v in res_a.items() if k != "pairs"}))

# ---------- (b) shared-LP graph from a full panel read
owners_by_pool = {}
try:
    for s in iter_study("2026-12-03-b"):
        owners_by_pool[s["pool"]] = {o: sum(ax * s["price"](b) + ay for b, (ax, ay) in bins.items()) for o, bins in s["owners"].items()}
except FileNotFoundError:
    pass
res_b = {"pools_read": len(owners_by_pool)}
if owners_by_pool:
    P = [p for p in pools if p in owners_by_pool]
    idx = {p: i for i, p in enumerate(P)}
    A = np.zeros((len(P), len(P)))
    owner_pools = {}
    for p in P:
        for o in owners_by_pool[p]:
            owner_pools.setdefault(o, []).append(p)
    multi = {o: ps for o, ps in owner_pools.items() if len(ps) >= 2}
    for o, ps in multi.items():
        for a, b in itertools.combinations(ps, 2):
            A[idx[a], idx[b]] += 1; A[idx[b], idx[a]] += 1
    res_b["owners_in_2plus_pools"] = len(multi)
    res_b["max_pools_per_owner"] = max((len(v) for v in multi.values()), default=0)
    res_b["linked_pairs"] = int((A[np.triu_indices(len(P), 1)] > 0).sum())
    # co-movement: linked vs unlinked, excluding same-token pairs (those are explained by the token)
    linked, unlinked = [], []
    for a, b in itertools.combinations(P, 2):
        if base_of[a] == base_of[b]:
            continue
        (linked if A[idx[a], idx[b]] > 0 else unlinked).append((a, b))
    sub = [unlinked[i] for i in rng.choice(len(unlinked), min(4000, len(unlinked)), replace=False)]
    for lab, M in (("depth_change", W), ("return", R), ("dQ", Qd)):
        L_ = np.array([pair_corr(M, a, b) for a, b in linked]); L_ = L_[np.isfinite(L_)]
        U_ = np.array([pair_corr(M, a, b) for a, b in sub]); U_ = U_[np.isfinite(U_)]
        allv = np.concatenate([L_, U_]); obs = L_.mean() - U_.mean()
        null = [(lambda pm: pm[:len(L_)].mean() - pm[len(L_):].mean())(rng.permutation(allv)) for _ in range(2000)]
        # control for quote token: SOL-quoted pairs co-move through SOL
        sameq = np.array([quote_of[a] == quote_of[b] for a, b in linked])
        res_b[lab] = {"linked_pairs": int(len(L_)), "linked_mean_rho": float(L_.mean()), "unlinked_mean_rho": float(U_.mean()),
                      "perm_p": float((np.sum(np.abs(null) >= abs(obs)) + 1) / 2001), "linked_same_quote_share": float(sameq.mean())}
    # same comparison restricted to pairs with the same quote token
    for lab, M in (("depth_change", W), ("return", R)):
        Lq = [(a, b) for a, b in linked if quote_of[a] == quote_of[b]]
        Uq = [(a, b) for a, b in sub if quote_of[a] == quote_of[b]]
        L_ = np.array([pair_corr(M, a, b) for a, b in Lq]); L_ = L_[np.isfinite(L_)]
        U_ = np.array([pair_corr(M, a, b) for a, b in Uq]); U_ = U_[np.isfinite(U_)]
        allv = np.concatenate([L_, U_]); obs = L_.mean() - U_.mean()
        null = [(lambda pm: pm[:len(L_)].mean() - pm[len(L_):].mean())(rng.permutation(allv)) for _ in range(2000)]
        res_b[lab + "_same_quote_only"] = {"linked": int(len(L_)), "linked_mean_rho": float(L_.mean()), "unlinked_mean_rho": float(U_.mean()),
                                            "perm_p": float((np.sum(np.abs(null) >= abs(obs)) + 1) / 2001)}
    # spectral: normalized Laplacian of the largest component, Fiedler value and k-way clusters
    deg = (A > 0).sum(1)
    keep = np.where(deg > 0)[0]
    Ak = (A[np.ix_(keep, keep)] > 0).astype(float)
    Dm = np.diag(1 / np.sqrt(Ak.sum(1)))
    Lap = np.eye(len(keep)) - Dm @ Ak @ Dm
    ev = np.sort(np.linalg.eigvalsh(Lap))
    res_b["graph_nodes_with_links"] = int(len(keep))
    res_b["laplacian_zero_eigs_components"] = int((ev < 1e-8).sum())
    res_b["laplacian_first_eigs"] = ev[:10].round(4).tolist()
    # degree vs Q fragility: are hub pools (many shared LPs) more fragile?
    q_last = pp.groupby("pool").Q.median()
    degs = pd.Series({P[i]: int((A[i] > 0).sum()) for i in range(len(P))})
    r = stats.spearmanr(degs, q_last.reindex(degs.index))
    res_b["degree_vs_medianQ_spearman"] = {"rho": float(r.statistic), "p": float(r.pvalue)}
out["b_shared_lp_graph"] = res_b
print("b", json.dumps({k: v for k, v in res_b.items()}, default=float)[:1500])

# ---------- (c) discrete-time self/cross-excitation
E1 = (W < np.log(0.9)).astype(float).where(W.notna())   # crunch10
E2 = (Qd < 0).astype(float).where(Qd.notna())            # Q falls
cyc = W.index.values
consec = np.r_[False, np.diff(cyc) == 1800]
res_c = {}
token_groups = {}
for p in W.columns:
    token_groups.setdefault(base_of[p], []).append(p)
for lab, E in (("crunch10", E1), ("qdrop", E2)):
    rows = []
    mkt = E.mean(1)
    for i in range(1, len(cyc)):
        if not consec[i]:
            continue
        prev, cur = E.iloc[i - 1], E.iloc[i]
        for p in E.columns:
            if np.isnan(cur[p]) or np.isnan(prev[p]):
                continue
            sib = [q for q in token_groups[base_of[p]] if q != p]
            sv = prev[sib].dropna()
            rows.append({"y": cur[p], "own": prev[p], "sib": float(sv.max()) if len(sv) else 0.0, "has_sib": float(len(sv) > 0),
                         "mkt": float((prev.drop(p).mean())), "cycle": cyc[i], "pool": p})
    X = pd.DataFrame(rows)
    cols = ["own", "sib", "has_sib", "mkt"]
    def fit(Xs):
        m = LogisticRegression(C=1e6, max_iter=2000).fit(Xs[cols], Xs.y)
        return m.coef_[0]
    coef = fit(X)
    uc = X.cycle.unique(); gi = X.groupby("cycle").indices
    bs = []
    for _ in range(300):
        s = np.concatenate([gi[c] for c in rng.choice(uc, len(uc))])
        bs.append(fit(X.iloc[s]))
    bs = np.array(bs)
    base = X.y.mean()
    res_c[lab] = {"rows": int(len(X)), "base_rate": float(base),
                  "P(y|own=1)": float(X[X.own == 1].y.mean()), "P(y|own=0)": float(X[X.own == 0].y.mean()),
                  "P(y|sib=1,own=0)": float(X[(X.sib == 1) & (X.own == 0)].y.mean()) if ((X.sib == 1) & (X.own == 0)).any() else None,
                  "P(y|sib=0,has_sib,own=0)": float(X[(X.sib == 0) & (X.has_sib == 1) & (X.own == 0)].y.mean()),
                  "logit_coef": dict(zip(cols, coef.round(4).tolist())),
                  "coef_ci95": {c: np.percentile(bs[:, j], [2.5, 97.5]).round(4).tolist() for j, c in enumerate(cols)}}
out["c_discrete_excitation"] = res_c
print("c", json.dumps(res_c, default=float))

# ---------- (d) continuous-time exponential Hawkes on pooled crunch10 times, per block (ignoring gaps)
def hawkes_nll(params, ts, T):
    mu, a, b = np.exp(params)
    n = len(ts)
    A_ = np.zeros(n)
    for i in range(1, n):
        A_[i] = np.exp(-b * (ts[i] - ts[i - 1])) * (1 + A_[i - 1])
    ll = np.sum(np.log(mu + a * A_)) - mu * T - (a / b) * np.sum(1 - np.exp(-b * (T - ts)))
    return -ll
res_d = {}
# event times at cycle resolution are tied; per pool events are rare, so fit market-level counts with jitter inside the 30-min slot
blk = np.cumsum(np.r_[0, np.diff(cyc) > 3 * 3600])
for b_ in np.unique(blk):
    cs = cyc[blk == b_]
    if len(cs) < 8:
        continue
    counts = E1.loc[cs].sum(1).values
    ts = np.sort(np.concatenate([c + rng.uniform(-1800, 0, int(k)) for c, k in zip(cs - cs[0] + 1800, counts)])) / 3600.0
    T = (cs[-1] - cs[0] + 1800) / 3600.0
    best = None
    for init in ([np.log(len(ts) / T * 0.5), np.log(1.0), np.log(2.0)], [np.log(len(ts) / T), np.log(0.1), np.log(0.5)]):
        r = optimize.minimize(hawkes_nll, init, args=(ts, T), method="Nelder-Mead", options={"maxiter": 4000})
        if best is None or r.fun < best.fun:
            best = r
    mu, a, bb = np.exp(best.x)
    # Poisson null
    ll_p = len(ts) * np.log(len(ts) / T) - len(ts)
    res_d[f"block{int(b_)}"] = {"events": int(len(ts)), "hours": float(T), "mu_per_h": float(mu), "alpha": float(a), "beta_per_h": float(bb),
                               "branching_ratio": float(a / bb), "LR_vs_poisson": float(2 * (-best.fun - ll_p))}
res_d["note"] = "Market-level pooled event times; times within a 30-min cycle are jittered uniformly, so kernels shorter than ~30 min are not identified."
out["d_hawkes_pooled"] = res_d
print("d", json.dumps(res_d, default=float))
save("e3.json", out)
