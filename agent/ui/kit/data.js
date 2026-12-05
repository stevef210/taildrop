/* Sample content for the Undertow prototypes.
 * REC = from TailDrop's recorded reads and research notes (docs/research/FAILURE-ANATOMY.md, LP-WALLETS.md, and the
 *       quant-anomaly research). SAMPLE = placeholder shaped like Undertow's ledger; no experiment has run yet.
 */
(function (root) {
  'use strict';
  root.UT = root.UT || {};
  root.UT.DATA = {
    asOf: 'Thu 4 Dec 2026, 17:39 UTC',
    status: {
      mode: 'PAPER ONLY', cycle: 'cycle 1,284', sim: 'sim@0.3', champion: 'none promoted', kill: 'armed, off',
      audit: '9f3a…c71e', next: 'next read in 2:41'
    },
    ladder: { watched: 189, U: 23, S: 4, A: 1, E: 0, size: '$2,000', horizon: '30 min', src: 'SAMPLE counts; the empty E layer matches the quant research, where it was empty in every test cycle' },
    regime: { label: 'Thin and quiet', conf: '0.62', ci: '0.48–0.74', lines: ['Median executable depth −4 % day on day', 'Variable fees near their floor', 'LP churn: 20 of 52 KLED owners moved between two reads 8 h apart (REC)'], src: 'SAMPLE label; churn figure REC' },
    kled: {
      pair: 'KLED/SOL', read: 'Dec 4, 17:39 UTC', q: 8, fail: '29', total: '2,558,620,845', common: 5,
      wallets: ['BBgb…DG81', '8ryc…U8sQ', '7uXE…C5do', 'gh7g…p82w', 'ACNs…w75n'], d: 4,
      repair: '$131.76', repairNote: 'keep 13.61 % of one provider (8ryc…U8sQ) in place',
      tolerance: '5 % all-in tolerance at pool spot', src: 'REC: recorded certificate, exact census'
    },
    tiles: [
      { k: 'Regime', v: 'Thin, quiet', s: 'confidence 0.62 (0.48–0.74)', tag: 'SAMPLE' },
      { k: 'Executable now', v: '0', s: 'at $2,000 / 30 min', tag: 'SAMPLE' },
      { k: 'Unusual → significant', v: '23 → 4', s: 'of 189 pools watched', tag: 'SAMPLE' },
      { k: 'Hypotheses testing', v: '2', s: '1 falsified today', tag: 'SAMPLE' },
      { k: 'Paper vs control', v: '−$3.10', s: 'CI −$11.40 to +$5.20: no edge shown', tag: 'SAMPLE' },
      { k: 'Champion strategy', v: 'none', s: 'gates: DSR ≥ 0.95, PBO ≤ 0.20', tag: 'SAMPLE' }
    ],
    anomalies: [
      { id: 'AN-311', what: 'KLED/SOL: 5 wallets sit in all 29 failing 8-wallet coalitions', tier: 'U', ev: 'Exact census on the recorded certificate', unc: 'A share of coalitions is not a probability; the 29 share 5 wallets and may move together', src: 'REC' },
      { id: 'AN-312', what: '8ryc…U8sQ is in the failure set of 3 pools (KLED, FLOAT, BTC/SOL)', tier: 'U', ev: 'Its share of the KLED sale rose 5.4 % → 13.0 % → 14.8 % over three reads', unc: 'Three reads; who controls the address is unknown and not guessed', src: 'REC' },
      { id: 'AN-307', what: 'Reported reserve flat, executable depth moves ≥ 5 %', tier: 'S', ev: '27.1 % of 8,131 thirty-minute pool pairs; reserve change explains 2.2 % of depth change', unc: 'Descriptive frequency; says nothing about price', src: 'REC' },
      { id: 'AN-298', what: 'Rising depth precedes rising price (depth momentum)', tier: 'S', ev: 'Rank IC 0.061 (CI 0.033–0.090), BH p = 0.013, blocks A and B', unc: 'Failed in block C: 0.022 (CI −0.046 to +0.084). Not executable after costs', src: 'REC', fail: 'A' },
      { id: 'AN-315', what: 'BTC/SOL: 9 wallets can each break the sale alone', tier: 'U', ev: 'Read of Dec 3, 23:08 UTC', unc: 'One read', src: 'REC' }
    ],
    ranking: [
      { pair: 'KLED/SOL', u: 1, s: 1, a: 0, e: 0, eff: '—', q: 'Q = 8', why: 'Nothing predicts a gain here; the structure is fragile, not attractive', src: 'REC Q, SAMPLE flags' },
      { pair: 'FLOAT/SOL', u: 1, s: 1, a: 1, e: 0, eff: '+0.04 % (CI −0.21 to +0.30)', q: 'Q = 3', why: 'Edge CI crosses 0 after costs; 2 worst LPs remove 61 % of depth', src: 'SAMPLE' },
      { pair: 'OPENAI/SOL', u: 1, s: 1, a: 0, e: 0, eff: '—', q: 'Q = 4', why: 'Signal not out-of-sample yet (n = 41 of 120)', src: 'SAMPLE' },
      { pair: 'wNEAR/SOL', u: 1, s: 0, a: 0, e: 0, eff: '—', q: 'Q = 4', why: 'Unusual vs own history (|z| 2.3); not significant after BH', src: 'SAMPLE' },
      { pair: 'BTC/SOL', u: 1, s: 1, a: 0, e: 0, eff: '—', q: 'Q = 1', why: 'Exit gate: one wallet can break a $2,000 sale', src: 'SAMPLE' }
    ],
    lifecycle: [
      { k: 'Proposed', n: 3 }, { k: 'Registered', n: 2 }, { k: 'Testing', n: 2 }, { k: 'Supported', n: 0 }, { k: 'Champion (paper)', n: 0 }
    ],
    hypotheses: [
      { id: 'H-004', t: 'Rising depth predicts the next 30-min return', state: 'falsified', note: 'Held in blocks A and B, failed in C. Falsifier met. Logged as a result.', src: 'REC effect, SAMPLE id' },
      { id: 'H-007', t: 'Selling in 3 slices while Q ≥ 2 beats selling now', state: 'testing', note: '37 of ≥ 100 outcomes. Too early to say anything.', src: 'SAMPLE' },
      { id: 'H-009', t: 'Waiting while the variable fee decays beats selling now', state: 'registered', note: 'Pre-registered 9c1e…; holdout sealed until Dec 18.', src: 'SAMPLE' },
      { id: 'H-011', t: 'Pools where LPs explain most of a depth drop underperform for 24 h', state: 'proposed', note: 'Rule check queued.', src: 'SAMPLE' },
      { id: 'H-012', t: 'Draft: "this wallet will dump soon"', state: 'rejected', note: 'Rule checker: no falsifier, and it guesses who is behind an address.', src: 'SAMPLE' }
    ],
    experiment: {
      id: 'E-007', h: 'H-007', name: 'Seller execution: 3 slices while Q ≥ 2', decision: 'D-48213', pool: 'KLED/SOL', task: 'sell $2,000 of KLED within 2 h',
      branches: [
        { b: 'taken', what: 'Policy: 3 slices, 40 min apart', pnl: '+$3.20', ci: '−$6.10 to +$12.40' },
        { b: 'sell-now-control', what: 'Sell everything now (baseline)', pnl: '$0.00', ci: 'by definition' },
        { b: 'cf-size ½×', what: 'Same policy at $1,000', pnl: '+$1.10', ci: '−$2.90 to +$5.00' },
        { b: 'cf-size 2×', what: 'Same policy at $4,000', pnl: '−$14.80', ci: '−$31.00 to +$1.20' },
        { b: 'cf-delay', what: 'Filled one observation late', pnl: '−$2.60', ci: '−$12.00 to +$6.70' },
        { b: 'cf-worst-k k=1', what: 'After the worst single LP withdraws', pnl: '−$4.10', ci: '−$9.80 to +$1.50' },
        { b: 'cf-worst-k k=7', what: 'After the worst 7 LPs withdraw (Q − 1)', pnl: '−$61.30', ci: 'sale still clears' }
      ], src: 'SAMPLE'
    },
    books: [
      { name: 'Book A · seller execution', bal: '$10,000 simulated', pnl: '−$3.10', ci: '−$11.40 to +$5.20', n: 37, need: 100, open: 1, src: 'SAMPLE' },
      { name: 'Book 0 · sell-now control', bal: '$10,000 simulated', pnl: '$0.00', ci: 'control', n: 37, need: 100, open: 0, src: 'SAMPLE' }
    ],
    trades: [
      { id: 'T-0193', st: 'open', pool: 'KLED/SOL', what: 'Slice 2 of 3, sell $667 (paper)', vs: 'pending', src: 'SAMPLE' },
      { id: 'T-0192', st: 'closed', pool: 'FLOAT/SOL', what: '3 slices, sold $2,000 (paper)', vs: '+$4.80 vs control', src: 'SAMPLE' },
      { id: 'T-0190', st: 'closed', pool: 'OPENAI/SOL', what: '3 slices, sold $2,000 (paper)', vs: '−$9.40 vs control', src: 'SAMPLE' },
      { id: 'T-0187', st: 'closed', pool: 'wNEAR/SOL', what: '2 slices, then Q fell to 1: sold rest', vs: '−$1.20 vs control', src: 'SAMPLE' }
    ],
    rejections: {
      counts: [['exit-quorum', 18], ['liquidity', 11], ['data-quality', 9], ['holdout-seal', 4], ['budget', 2], ['duplicate', 1]],
      rows: [
        { d: 'D-48219', pool: 'KLED/SOL', gate: 'exit-quorum', why: 'At $5,000 one wallet can break the sale (Q = 1 < floor 2)' },
        { d: 'D-48217', pool: 'OPENAI/SOL', gate: 'data-quality', why: 'Observation older than one cycle' },
        { d: 'D-48214', pool: 'wNEAR/SOL', gate: 'liquidity', why: 'Size above 25 % of depth after the worst LP leaves' },
        { d: 'D-48202', pool: 'FLOAT/SOL', gate: 'holdout-seal', why: 'H-009 holdout is sealed until Dec 18' }
      ], src: 'SAMPLE; gate names from the architecture'
    },
    models: [
      { m: 'detector u-gate@1.2', role: 'champion', note: 'Robust z vs the pool’s own history, |z| ≥ 2' },
      { m: 'ranker a1@0.4', role: 'candidate', note: 'Offline gates: DSR 0.41 (needs 0.95) ✕, PBO 0.38 (needs ≤ 0.20) ✕' },
      { m: 'policy seller-3slice@0.2', role: 'candidate', note: 'Needs ≥ 100 outcomes; has 37' },
      { m: 'sim@0.3', role: 'in use', note: 'Calibration against real fills: pending' }
    ],
    promotions: [
      { t: 'Dec 4 17:40', e: 'H-004 → falsified (block C)' },
      { t: 'Dec 3 09:12', e: 'detector u-gate@1.1 → retired, u-gate@1.2 → champion (human approved)' },
      { t: 'Dec 2 21:30', e: 'ranker a1@0.3 → rejected at offline gates' }
    ],
    trials: 41,
    health: [
      { k: 'RPC reads, last hour', v: '412 ok / 6 failed (98.6 %)', st: 'ok' },
      { k: 'gPA budget today', v: '412 of 2,000', st: 'ok' },
      { k: 'CoinGecko cache', v: '1,204 rows; oldest expires in 21 h', st: 'ok' },
      { k: 'Audit chain', v: 'linkage checked; content verified 17:00 by verify-audit, head 9f3a…c71e', st: 'ok' },
      { k: 't_avail lag p95', v: '2.4 s', st: 'ok' },
      { k: 'OPENAI/SOL observation', v: 'stale: 2 cycles old', st: 'warn' },
      { k: 'Kill switch', v: 'armed, off', st: 'ok' }
    ],
    logs: [
      '17:39:02 OBS  read KLED/SOL ok, 52 owners',
      '17:39:03 FEAT 38 features, t_avail 17:39:03',
      '17:39:03 DET  u-gate KLED/SOL max |z| 3.1: unusual',
      '17:39:04 RUN  D-48219 rejected: exit-quorum (Q@$5,000 = 1)',
      '17:39:04 SIM  E-007 branch cf-worst-k k=7 filled (sim@0.3)',
      '17:40:00 EVAL H-004 falsified in block C. Logged.',
      '17:40:01 AUDIT chain ok, head 9f3a…c71e'
    ],
    ebb: {
      home: 'Nothing is executable at $2,000 / 30 min. 23 pools look unusual, 4 pass a significance test, 1 has predicted anything out of sample, and 0 survive costs and the exit test. Doing nothing is the control, and today it is ahead.',
      falsified: 'H-004 is falsified: depth momentum held in two blocks and failed in the third. That is a result. One less thing to believe.'
    },
    disclaimer: 'Paper trading only. Simulated fills, no keys, no real money. Paper results are not evidence of real profit. Not investment advice.'
  };
})(typeof window !== 'undefined' ? window : globalThis);
