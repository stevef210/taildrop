"""
E4b. Is the bin-priced liquidity mass M_b = x_b * p_b + y_b invariant under swaps?

In DLMM a swap converts tokens inside a bin at that bin's fixed price p_b, and the LP fee is credited to
positions, not to bin reserves, so M_b should change only when liquidity is added or removed (or a limit
order is placed/cancelled). If that holds, two bin-array reads give the exact net LP flow per bin with no
position reads. Test on the two full panel reads: split pools by whether any position's shares changed.

  python research/quant/e4b_invariance.py
"""
import sys, os
sys.path.insert(0, os.path.dirname(__file__))
from lib import *
import json as _j

def raw_reads(stamp):
    f = os.path.join(STUDY, stamp, "snapshots.jsonl")
    for line in open(f, encoding="utf8"):
        if line.strip():
            r = _j.loads(line); s = r.get("snapshot")
            if s and "bins" in s:
                yield s

def shares_sig(s):
    return {p["address"]: (p["lowerBinId"], tuple(int(x["$big"]) if isinstance(x, dict) else int(x) for x in p["shares"])) for p in s["positions"]}

A = {}
for s in raw_reads("2026-12-03-panel"):
    A[s["pool"]] = (parse_snapshot(s), shares_sig(s), len(s.get("limitOrders") or []))
rows = []
for s in raw_reads("2026-12-03-b"):
    if s["pool"] not in A:
        continue
    a, sa, la = A[s["pool"]]
    b = parse_snapshot(s); sb = shares_sig(s)
    Ma = {k: x * a["price"](k) + y for k, (x, y) in a["bins"].items()}
    Mb = {k: x * b["price"](k) + y for k, (x, y) in b["bins"].items()}
    keys = set(Ma) | set(Mb)
    tot = sum(Ma.values()) or 1.0
    l1 = sum(abs(Mb.get(k, 0) - Ma.get(k, 0)) for k in keys) / tot
    # token-composition change (what a swap changes): L1 of x amounts
    xa = sum(abs(b["bins"].get(k, (0, 0))[0] - a["bins"].get(k, (0, 0))[0]) * a["price"](k) for k in keys) / tot
    changed = sa != sb
    rows.append({"pool": s["pool"][:4], "shares_changed": changed, "limit_orders": la + len(s.get("limitOrders") or []),
                 "active_moved": b["activeId"] != a["activeId"], "relL1_M": l1, "relL1_x_value": xa})
D = pd.DataFrame(rows)
res = {}
for k, g in D.groupby("shares_changed"):
    res[f"shares_changed={k}"] = {"pools": int(len(g)), "active_moved": int(g.active_moved.sum()),
                                  "with_limit_orders": int((g.limit_orders > 0).sum()),
                                  "relL1_M_median": float(g.relL1_M.median()), "relL1_M_max": float(g.relL1_M.max()),
                                  "relL1_x_value_median": float(g.relL1_x_value.median())}
nochg = D[~D.shares_changed]
res["no_share_change_but_M_moved_gt_1e-6"] = nochg[nochg.relL1_M > 1e-6][["pool", "active_moved", "limit_orders", "relL1_M", "relL1_x_value"]].to_dict("records")
save("e4b.json", res)
print(json.dumps(res, indent=1, default=float))
