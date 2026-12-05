"""
E10. Stability of two shipped homepage orderings across consecutive 30-minute collector cycles.

  exposed  "Most withdrawal-dependent": pools with Q >= 1, Q ascending, then depth descending
  gap      "Reserve vs sellable": depth / CoinGecko reserve ascending
Measure: overlap of the top 20 between consecutive cycles, and the share of the top 20 still in the top 20
six cycles (3 h) later. A ranking that turns over fast is a feed of noise unless the turnover is the point.

  python research/quant/e10_shipped_rankings.py
"""
import sys, os
sys.path.insert(0, os.path.dirname(__file__))
from lib import *

pan = pd.read_pickle(os.path.join(DATA, "panel.pkl"))
pan = pan[pan.depth.notna() & (pan.reserve > 0)]
tops = {"exposed": {}, "gap": {}}
for c, g in pan.groupby("cycle"):
    e = g[g.Q >= 1].sort_values(["Q", "depth"], ascending=[True, False])
    tops["exposed"][c] = list(e.pool.head(20))
    tops["gap"][c] = list(g.assign(r=g.depth / g.reserve).sort_values("r").pool.head(20))
cyc = sorted(tops["exposed"])
res = {}
for k, T in tops.items():
    o1, o6 = [], []
    for i in range(len(cyc) - 1):
        if cyc[i + 1] - cyc[i] == 1800:
            o1.append(len(set(T[cyc[i]]) & set(T[cyc[i + 1]])) / 20)
        j = [x for x in cyc if abs(x - cyc[i] - 6 * 1800) < 10]
        if j:
            o6.append(len(set(T[cyc[i]]) & set(T[j[0]])) / 20)
    res[k] = {"top20_overlap_next_cycle_mean": float(np.mean(o1)), "top20_overlap_3h_mean": float(np.mean(o6)), "pairs": len(o1)}
save("e10.json", res)
print(json.dumps(res, indent=1))
