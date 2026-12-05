/* Undertow control centre, live layer: replaces the prototype's sample views (UT.DATA) with views read from the
 * local read-only API (agent/ui/serve.mjs → agent/ui/api.mjs).
 *
 * Rules this file keeps:
 * - A number on screen comes from the store, or it is not shown. Views whose tables are still empty say so and name
 *   the roadmap phase that fills them (docs/agent/UNDERTOW-ARCHITECTURE.md §13).
 * - Without the API (file://, server down) every view stays the design mock and every panel is stamped MOCK.
 * Skin-agnostic: it only uses the kit's class names (.panel, .tbl, .chip, .kv, .log, .tiles, .src, .bubble).
 */
(function (root) {
  'use strict';
  var UT = root.UT, P = UT.P, esc = UT.esc;
  var L = UT.live = { connected: false, error: null, state: null, pools: null, logs: null, hyps: null, anoms: null, loadedAt: null };
  /** Ebb's resting sprite for the current skin: the Decora skin uses the decora sprite (clips and stars). */
  UT.ebbIdle = function () { return root.document && root.document.documentElement.getAttribute('data-skin') === 'decora' ? 'decora' : 'idle'; };
  /**
   * Ebb's sprite for the store's research state (/api/state → ebb.mood, agent/ui/mascot/EBB.md "Moods"): idle =
   * observing, think = a hypothesis under evaluation, warn = insufficient evidence or a data-quality concern, fail = an
   * experiment rejected or a model invalidated, party = a pre-registered validation criterion met. Never P&L.
   */
  UT.ebbMood = function () {
    var m = L.state && L.state.ebb ? L.state.ebb.mood : 'idle';
    return m === 'idle' ? UT.ebbIdle() : m;
  };

  function get(p) {
    return fetch(p, { cache: 'no-store' }).then(function (r) {
      return r.json().then(function (b) { if (!r.ok) throw new Error(b && b.error ? b.error : 'HTTP ' + r.status); return b; });
    });
  }
  L.load = function () {
    return Promise.all([get('/api/state'), get('/api/pools'), get('/api/logs?limit=400'), get('/api/hypotheses'), get('/api/anomalies?limit=300')]).then(function (x) {
      L.state = x[0]; L.pools = x[1]; L.logs = x[2]; L.hyps = x[3]; L.anoms = x[4]; L.connected = true; L.error = null; L.loadedAt = Date.now();
    });
  };

  /* ---------- formatting ---------- */
  function n(v) { return v == null ? '—' : Number(v).toLocaleString('en-US'); }
  function sig(v) {
    if (v == null) return '—';
    if (typeof v !== 'number') return esc(typeof v === 'string' ? v : JSON.stringify(v));
    if (v === 0 || Number.isInteger(v)) return v.toLocaleString('en-US');
    var a = Math.abs(v);
    if (a >= 1000) return v.toLocaleString('en-US', { maximumFractionDigits: 0 });
    if (a >= 1) return v.toLocaleString('en-US', { maximumFractionDigits: 2 });
    return Number(v.toPrecision(3)).toString();
  }
  function pct(v) { return v == null ? '—' : (v * 100).toFixed(1) + ' %'; }
  function hhmm(t) { return t ? t.slice(11, 16) + ' UTC' : '—'; }
  function day(t) { if (!t) return '—'; var d = new Date(t); return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }) + ', ' + t.slice(11, 16) + ' UTC'; }
  function ago(sec) {
    if (sec == null) return 'never';
    if (sec < 90) return sec + ' s ago';
    if (sec < 5400) return Math.round(sec / 60) + ' min ago';
    if (sec < 172800) return (sec / 3600).toFixed(1) + ' h ago';
    return Math.round(sec / 86400) + ' d ago';
  }
  function shortAddr(a) { return a ? a.slice(0, 4) + '…' + a.slice(-4) : '—'; }
  function bytes(b) { return b == null ? '—' : b >= 1048576 ? (b / 1048576).toFixed(1) + ' MB' : (b / 1024).toFixed(0) + ' KB'; }
  function tag(kind, title) { return '<span class="src src-' + kind.toLowerCase().replace(/\s+/g, '-') + '" title="' + esc(title) + '">' + kind + '</span>'; }
  function live(what) { return tag('LIVE', 'Read from the store just now: ' + (what || '') + ' (' + (L.state ? L.state.store.path : '') + ')'); }
  function panel(cls, title, body, extra) { return '<section class="panel ' + cls + '"><h2>' + title + (extra || '') + '</h2>' + body + '</section>'; }
  function poolLabel(p) {
    return (p.pair ? '<b>' + esc(p.pair) + '</b> ' : '') + '<code title="' + esc(p.pool) + '">' + shortAddr(p.pool) + '</code>';
  }
  function tierChip(t) {
    if (!t) return '<span class="chip na">· none</span>';
    var ok = t === 'research-valid';
    return '<span class="chip ' + (ok ? 'ok' : 'no') + '" title="snapshot quality tier (RESEARCH-GATES G1–G7)">' + (ok ? '✓ ' : '✕ ') + esc(t) + '</span>';
  }

  /* ---------- empty states ---------- */
  function phaseLine(r) { return 'Phase ' + r.phase + ' · ' + esc(r.name); }
  /**
   * A view over research tables this GUI cannot show yet. `lead` says what an empty store means; it is shown only when
   * every table is empty. When any table has rows the lead would be false ("no paper trades" next to 11,449 rows), so
   * the panel says the rows exist and are not shown, and is stamped NO VIEW instead of EMPTY.
   */
  function emptyPanel(cls, title, keys, lead) {
    var S = L.state, B = S.built || {}, rows = [], extra = [];
    keys.forEach(function (k) {
      var c = S.counts[k], r = S.roadmap[k];
      if (c === null) rows.push('<li><code>' + k + '</code>: no such table in this store (schema v' + S.store.schemaVersion + ')</li>');
      else if (c === 0) rows.push('<li><code>' + k + '</code> is empty. Filled in <b>' + phaseLine(r) + '</b>: ' + esc(r.fills) + '.' + (B[k] ? ' ' + esc(B[k]) : '') + '</li>');
      else extra.push('<li><code>' + k + '</code> has <b>' + n(c) + '</b> rows, but this GUI has no view for them yet. Nothing is shown rather than a guess.</li>');
    });
    var has = extra.length > 0;
    return panel(cls + (has ? ' noview' : ' empty'), title, '<p class="empty-lead">' + (has ? 'This store has rows for this view, but the GUI cannot show them yet.' : lead) + '</p><ul class="facts">' + extra.concat(rows).join('') + '</ul>' +
      '<p class="note">Roadmap: docs/agent/UNDERTOW-ARCHITECTURE.md §13. ' + (has ? tag('NO VIEW', 'The store has rows that this GUI does not show yet') : tag('EMPTY', 'The store has no rows for this view yet')) + '</p>');
  }
  /**
   * What exists in the research tables, in words, from the row counts (never a fixed sentence that can go stale).
   * afterHypotheses: the hypothesis registry was already described, so only experiments, paper trades and models.
   */
  function researchSoFar(afterHypotheses) {
    var C = L.state.counts, parts = [];
    var kinds = [['hypotheses', 'hypothesis', 'hypotheses'], ['experiments', 'experiment', 'experiments'], ['paper_trades', 'paper trade', 'paper trades'], ['model_versions', 'model version', 'model versions']];
    kinds.slice(afterHypotheses ? 1 : 0).forEach(function (t) {
      if (C[t[0]]) parts.push(n(C[t[0]]) + ' ' + (C[t[0]] === 1 ? t[1] : t[2]));
    });
    if (!parts.length) return afterHypotheses
      ? ' No experiments, paper trades or models yet, and I show nothing rather than invent numbers.'
      : ' That is all that exists so far: there are no hypotheses, experiments, paper trades or models yet, and until there are I show nothing rather than invent numbers.';
    var list = parts.length > 1 ? parts.slice(0, -1).join(', ') + ' and ' + parts[parts.length - 1] : parts[0];
    return ' The store also holds ' + list + '. Where this GUI has no view for them yet it says so, and shows nothing rather than a guess.';
  }
  function notBuilt(cls, title, text) {
    return panel(cls + ' empty', title, '<p class="empty-lead">' + text + '</p><p class="note">' + tag('EMPTY', 'Not built yet') + '</p>');
  }

  /* ---------- live panels ---------- */
  function poolsAll() { return (L.pools && L.pools.pools) || []; }
  function streakRuns(R) {
    var runs = R.longest429StreakRuns || [];
    return runs.length ? ' (run ' + runs.map(function (x) { return '…' + esc(x.slice(-8)); }).join(', ') + ')' : '';
  }
  function liveTiles() {
    var S = L.state, H = S.health, T = H.thisRun, AL = S.audit.labels, pools = poolsAll();
    var valid = pools.filter(function (p) { return p.snapshot && p.snapshot.tier === 'research-valid' && !p.stale; }).length;
    var feats = pools.reduce(function (a, p) { return a + p.features.length; }, 0);
    var t = [
      { k: 'Pools watched', v: n(pools.length), s: valid + ' with a fresh research-valid read' },
      { k: 'Cycle', v: S.cycle ? n(S.cycle.n) : '—', s: S.cycle ? S.cycle.read + ' of ' + S.cycle.pools + ' pools read at ' + hhmm(S.cycle.slot) : 'no cycle yet' },
      { k: 'Feature values', v: n(S.counts.features), s: n(feats) + ' on the latest reads' },
      { k: 'Capture, this run', v: T && T.captureRate != null ? pct(T.captureRate) : '—', s: (T ? n(T.captured + T.skipped) + ' of ' + n(T.scheduled) + ' scheduled reads since ' + hhmm(T.since) : 'no run') + '; ' + (H.rpc.day || 'today') + ', all runs: ' + n((H.rpc.poolReads || 0) + H.rpc.skippedReads) + ' of ' + n(H.rpc.dueReads) + ' due' },
      { k: '429 streak, this run', v: T ? n(T.rpc429.longestStreak) : '—', s: (T ? n(T.rpc429.count) + ' 429s this run' : 'no run') + '; today, all runs: ' + n(H.rpc.rpc429) + ', longest streak ' + n(H.rpc.longest429Streak) + streakRuns(H.rpc) },
      { k: 'Audit chain', v: S.audit.ok ? 'linked' : '✕ broken', s: esc(AL.linkage) + '; ' + (AL.contentState === 'verified' ? '✓ ' : '') + esc(AL.content) }
    ];
    return '<div class="tiles">' + t.map(function (x) {
      return '<div class="tile"><span class="k">' + x.k + '</span><b class="v">' + x.v + '</b><span class="s">' + x.s + '</span>' + live(x.k) + '</div>';
    }).join('') + '</div>';
  }
  function ebbSays() {
    var S = L.state, r = S.run, pools = poolsAll().length, E = S.ebb;
    var obs = r && r.status === 'running'
      ? 'I am watching ' + pools + ' pools every ' + Math.round(r.cadenceSec / 60) + ' minutes (run ' + esc(r.id.slice(-8)) + (r.until ? ', until ' + day(r.until) : '') + ').'
      : r && r.status === 'stalled' ? 'What you see are the last reads of run ' + esc(r.id.slice(-8)) + ', from ' + day(r.stalled.lastActivity) + '.'
      : 'No observer run is going right now' + (r ? ': the last one ended ' + esc(r.status || '') + (r.ended_at ? ' at ' + day(r.ended_at) : '') + '.' : '.');
    var mood = E ? '<span class="mood" title="Ebb\u2019s mood is a research state: ' + esc(E.meaning) + '. It never follows simulated profit.">[' + esc(E.mood) + ': ' + esc(E.meaning) + ']</span> ' + (E.mood === 'idle' ? '' : esc(E.reason) + ' ') : '';
    var H = L.hyps && L.hyps.available ? L.hyps : null, an = L.anoms && L.anoms.available ? L.anoms.total : 0;
    var hy = H ? H.drafts.length : 0, reg = H ? H.drafts.filter(function (d) { return d.hypothesis; }).length : 0, testing = H ? H.lifecycle.testing : 0;
    var tail = hy || an
      ? ' So far: ' + n(an) + ' detector hit' + (an === 1 ? '' : 's') + ' and ' + n(hy) + ' hypothesis draft' + (hy === 1 ? '' : 's') + ', ' + n(reg) + ' registered, ' + (testing ? n(testing) + ' in testing' : 'none in testing yet') + '.' + researchSoFar(true)
      : researchSoFar(false);
    return P.bubble(UT.ebbMood(), mood + obs + tail);
  }
  function quorumPanel(limit) {
    var rows = poolsAll().filter(function (p) { return p.snapshot; }).slice().sort(function (a, b) {
      var qa = a.key.q == null ? Infinity : a.key.q, qb = b.key.q == null ? Infinity : b.key.q; return qa - qb;
    });
    if (limit) rows = rows.slice(0, limit);
    return panel('exitq', 'Exit Quorum on the latest reads <small>sale of $2,000 at 5 % loss tolerance, lowest first</small>',
      '<div class="scroll"><table class="tbl"><thead><tr><th>Pool</th><th>Q</th><th>ΔQ</th><th>Read</th><th>Tier</th></tr></thead><tbody>' +
      rows.map(function (p) {
        return '<tr><td>' + poolLabel(p) + '</td><td>' + qText(p.key.q) + '</td><td>' + sig(p.key.dq) + '</td><td>' + ago(p.ageSec) + '</td><td>' + tierChip(p.snapshot.tier) + '</td></tr>';
      }).join('') + '</tbody></table></div><p class="note">Q is the fewest LP wallets whose withdrawal makes the sale fail; Q = 0 means it fails with every LP present. A description of exit risk, not a signal. ' + live('eq.quorum') + '</p>');
  }
  function qText(q) { return q === undefined ? '—' : q === null ? '<span title="no finite quorum">none</span>' : '<b>' + n(q) + '</b>'; }
  function eventsPanel(k) {
    var lines = (L.logs.lines || []).slice(0, k || 6);
    return panel('updates', 'Recent events <small>audit log</small>', '<ul class="events">' + lines.map(function (l) {
      return '<li><time>' + l.at.slice(11, 19) + '</time> <b>' + l.tag + '</b> ' + esc(l.text) + '</li>';
    }).join('') + '</ul>' + live('audit_log'));
  }
  function runsPanel() {
    var runs = (L.state.runs || []);
    return panel('runs', 'Runs <small>' + n(L.state.counts.runs) + ' in the store</small>',
      '<div class="scroll"><table class="tbl"><thead><tr><th>Run</th><th>Status</th><th>Started</th><th>Ended</th><th>Cycles</th><th>Why it stopped</th><th>Code</th></tr></thead><tbody>' +
      runs.map(function (r) {
        var s = r.summary || {};
        var open = r.status === 'running' || r.status === 'stalled', cur = L.state.run && L.state.run.id === r.id;
        var cyc = open ? (cur && L.state.cycle ? L.state.cycle.n + ' so far' : '—') : n(s.cycles);
        var why = s.reason || (r.status === 'running' ? 'running' : r.status === 'stalled' ? 'never closed: no cycle since ' + day(r.stalled.lastActivity) + ', its process probably stopped' : '—');
        return '<tr><td><code>' + esc(r.id) + '</code></td><td>' + statusChip(r.status) + '</td><td>' + day(r.started_at) + '</td><td>' + (r.ended_at ? day(r.ended_at) : r.until ? (r.status === 'running' ? 'runs until ' : 'scheduled until ') + day(r.until) : '—') +
          '</td><td>' + cyc + '</td><td>' + esc(why) + '</td><td><code>' + esc(r.code_commit || '') + '</code></td></tr>';
      }).join('') + '</tbody></table></div>' + live('runs'));
  }
  function statusChip(s) {
    var c = s === 'running' || s === 'ok' ? 'ok' : s === 'killed' || s === 'stopped' ? 'na' : 'no';
    return '<span class="chip ' + c + '">' + esc(s) + '</span>';
  }
  function kv(rows) {
    return '<ul class="kv">' + rows.map(function (h) {
      return '<li class="' + h[2] + '"><span>' + h[0] + '</span><b>' + (h[2] === 'ok' ? '✓ ' : h[2] === 'warn' ? '! ' : '') + h[1] + '</b></li>';
    }).join('') + '</ul>';
  }
  function healthPanel() {
    var S = L.state, H = S.health, R = H.rpc, rows = [];
    rows.push(['Observer run', S.run ? esc(S.run.status) + (S.run.stalled ? ' (no cycle for ' + Math.round(S.run.stalled.quietSec / 3600 * 10) / 10 + ' h; the run was never closed, so its process probably stopped)' : '') + ', <code>' + esc(S.run.id) + '</code>' + (S.run.rpc ? ' via ' + esc(S.run.rpc.host) + ' (' + esc(S.run.rpc.profile) + ')' : '') : 'none', S.run && S.run.status === 'running' ? 'ok' : 'warn']);
    rows.push(['Last pool read', S.lastRead ? day(S.lastRead) + ' (' + ago(Math.round((Date.now() - Date.parse(S.lastRead)) / 1000)) + ')' : 'never', S.lastRead ? 'ok' : 'warn']);
    rows.push(['Next scheduled read', S.next ? day(S.next) : 'none scheduled', S.next ? 'ok' : 'warn']);
    var T = H.thisRun, AL = S.audit.labels;
    if (T) rows.push(['Reads captured, this run (since ' + hhmm(T.since) + ')', n(T.captured) + ' of ' + n(T.scheduled) + (T.skipped ? ' + ' + n(T.skipped) + ' skipped by budget' : '') + ' (' + pct(T.captureRate) + ') over ' + n(T.cycles) + ' cycles' + (T.captureRate != null && T.captureRate < 0.95 ? ' (Phase 1 target: 95 %)' : '') + (T.gapBeforeRun ? '; ' + n(T.gapBeforeRun) + ' slots missed before this run started are counted for the day, not for this run' : ''), T.captureRate == null || T.captureRate >= 0.95 ? 'ok' : 'warn']);
    rows.push(['Reads captured, ' + (R.day || 'today') + ', all runs', R.captureRate == null ? '—' : n(R.poolReads) + (R.skippedReads ? ' + ' + n(R.skippedReads) + ' skipped by budget' : '') + ' of ' + n(R.dueReads) + ' due' + (R.missedReads ? ' (' + n(R.missedReads) + ' of them in slots a restart found missed)' : '') + ' (' + pct(R.captureRate) + '). From the ledger: slots missed while no observer runs are booked only when one starts again.', '']);
    H.budget.forEach(function (b) {
      rows.push([esc(b.label) + ', ' + (R.day || 'today'), n(b.n) + (b.cap ? ' of ' + n(b.cap) + ' cap (' + pct(b.n / b.cap) + ')' : ''), b.cap && b.n >= b.cap ? 'warn' : 'ok']);
    });
    if (T) rows.push(['RPC 429s, this run', n(T.rpc429.count) + '; longest streak ' + n(T.rpc429.longestStreak) + (T.rpc429.longestStreak > 3 ? ' (Phase 1 limit: no streak above 3)' : ''), T.rpc429.longestStreak > 3 ? 'warn' : 'ok']);
    rows.push(['RPC 429s, ' + (R.day || 'today') + ', all runs', n(R.rpc429) + '; longest streak ' + n(R.longest429Streak) + streakRuns(R) + '. Judged per run, not per day.', '']);
    rows.push(['Read errors, last 24 h', n(R.readErrors24h), R.readErrors24h ? 'warn' : 'ok']);
    rows.push(['Delta-chain checks', n(R.deltaChecksOk) + ' ok, ' + n(R.deltaChecksFailed) + ' failed', R.deltaChecksFailed ? 'warn' : 'ok']);
    rows.push(['Stale pools (no read for ' + Math.round(H.staleAfterSec / 60) + ' min)', H.stalePools.length ? H.stalePools.map(shortAddr).join(', ') : 'none of ' + H.pools.length, H.stalePools.length ? 'warn' : 'ok']);
    rows.push(['Snapshot quality tiers', Object.keys(H.tiers).map(function (k) { return n(H.tiers[k]) + ' ' + esc(k); }).join(', ') || '—', Object.keys(H.tiers).some(function (k) { return k !== 'research-valid'; }) ? 'warn' : 'ok']);
    rows.push(['Audit chain, here', esc(AL.linkage) + ', head ' + esc(S.audit.headShort || '—') + ' at ' + day(S.audit.lastAt), S.audit.ok ? 'ok' : 'warn']);
    rows.push(['Audit content (hashes, batch digests)', esc(AL.content) + (AL.since ? ' (' + esc(AL.since) + ')' : ''), AL.contentState === 'verified' ? 'ok' : AL.contentState === 'none' ? '' : 'warn']);
    var RT = H.retention, AW = RT.awaitingPurge || { payloads: 0, features: 0 }, lastPurge = 'last purge ' + day(RT.lastPurge && RT.lastPurge.at);
    rows.push(['CoinGecko retention', RT.overduePayloads || RT.overdueFeatures
      ? n(RT.overduePayloads) + ' payloads and ' + n(RT.overdueFeatures) + ' values past 24 h and not purged by the cycle that should have (more than ' + Math.round(RT.purgeGraceSec / 60) + ' min past expiry); ' + lastPurge
      : (AW.payloads || AW.features ? n(AW.payloads) + ' payloads and ' + n(AW.features) + ' values just past 24 h, purged at the start of the next cycle' : 'nothing past 24 h') + '; ' + lastPurge,
      RT.overduePayloads || RT.overdueFeatures ? 'warn' : 'ok']);
    rows.push(['Kill switch', S.kill.present ? 'KILL file present: the observer stops before its next cycle' : 'armed, off (no KILL file)', S.kill.present ? 'warn' : 'ok']);
    return panel('health', 'Data health', kv(rows) +
      '<p class="note">Audit: ' + esc(S.audit.checked) + (S.audit.content && S.audit.content.file ? ' (record: <code>' + esc(S.audit.content.file) + '</code>)' : '') + '. Kill file: <code>' + esc(S.kill.file || '') + '</code>; ' + esc(S.kill.note) + '. ' + live('runs, budget_ledger, observations, audit_log, purges') + '</p>');
  }
  function storePanel() {
    var S = L.state, H = S.health, C = S.counts;
    var data = ['observations', 'features', 'feature_registry', 'feature_contracts', 'audit_log', 'budget_ledger', 'blobs', 'purges', 'ephemeral_payloads'];
    return panel('store', 'Store <small>opened read-only</small>', kv([
      ['File', '<code>' + esc(S.store.path) + '</code>', ''],
      ['Size', bytes(S.store.bytes) + ' + WAL ' + bytes(S.store.walBytes), ''],
      ['Schema', 'migration ' + n(S.store.schemaVersion) + ', SQLite ' + esc(S.store.sqlite), '']
    ].concat(data.map(function (t) { return ['<code>' + t + '</code>', C[t] == null ? 'not in this schema' : n(C[t]) + ' rows', '']; }))
      .concat([['Research tables', Object.keys(S.roadmap).filter(function (t) { return C[t]; }).map(function (t) { return '<code>' + esc(t) + '</code> ' + n(C[t]); }).join(', ') || 'all empty', '']])
      .concat([['Blobs stored', H.blobs ? n(H.blobs.n) + ' (' + bytes(H.blobs.storedBytes) + ' gzip of ' + bytes(H.blobs.rawBytes) + ')' : '—', '']])) + live('table counts'));
  }
  function budgetPanel() {
    var H = L.state.health;
    return panel('budget', 'Daily budget <small>' + esc(H.rpc.day || '') + ' UTC, across runs</small>',
      H.budget.map(function (b) {
        var w = b.cap ? Math.min(100, b.n / b.cap * 100) : 0;
        return '<p><b>' + esc(b.label) + '</b>: ' + n(b.n) + (b.cap ? ' of ' + n(b.cap) : '') + '</p><div class="bar" role="progressbar" aria-valuenow="' + b.n + '" aria-valuemin="0" aria-valuemax="' + (b.cap || 0) + '" aria-label="' + esc(b.label) + '"><i style="width:' + w.toFixed(1) + '%"></i></div>';
      }).join('') + '<p class="note">The observer refuses to go past a cap (it skips, and records the skip). ' + live('budget_ledger') + '</p>');
  }
  function logsPanel() {
    var lines = L.logs.lines || [];
    return panel('logs', 'Log <small>' + lines.length + ' newest entries from audit_log and read errors</small>',
      '<pre class="log">' + lines.map(function (l) { return esc(l.at.replace('T', ' ').slice(0, 19) + ' ' + (l.tag + '     ').slice(0, 6) + l.text + (l.hash ? '  #' + l.hash : '')); }).join('\n') + '</pre>' + live('audit_log'));
  }
  function featureList(p) {
    return '<div class="scroll"><table class="tbl feats"><thead><tr><th>Feature</th><th>Params</th><th>Value</th><th>Unit</th><th>Source</th><th>Quality</th></tr></thead><tbody>' +
      p.features.map(function (f) {
        var q = f.flags && f.flags.length ? '<span class="chip no">✕ ' + esc(f.flags.join(', ')) + '</span>'
          : f.researchValid === true ? '<span class="chip ok">✓ research-valid</span>' : f.researchValid === false ? '<span class="chip no">✕ below tier</span>' : '<span class="chip na" title="Snapshot tier ' + esc(p.snapshot.tier || 'none') + '. This store has no feature contracts (migration 3), so values have no tier of their own.">· snap. ' + (p.snapshot.tier === 'research-valid' ? 'valid' : esc(p.snapshot.tier || 'none')) + '</span>';
        return '<tr><td><code>' + esc(f.name) + '@' + f.version + '</code></td><td><code>' + esc(f.params || '') + '</code></td><td class="val">' + (f.truncated ? '<code>' + esc(String(f.value)) + '</code>' : sig(f.value)) +
          '</td><td>' + esc(f.unit || '') + '</td><td>' + (f.coingecko ? '<span title="reads CoinGecko data: deleted ' + esc(f.expires_at || '') + '">CoinGecko, ≤ 24 h</span>' : 'chain') + '</td><td>' + q + '</td></tr>';
      }).join('') + '</tbody></table></div>';
  }
  function poolsPanel() {
    var PL = L.pools, K = PL.keyFeatures, pools = poolsAll();
    var head = '<tr><th>Pool</th><th>Read</th><th>Tier</th>' + K.map(function (k) { return '<th title="' + esc(k.name + ' ' + k.params) + '">' + esc(k.label) + '</th>'; }).join('') + '</tr>';
    var body = pools.map(function (p) {
      var s = p.snapshot;
      return '<tr' + (p.stale ? ' class="stale"' : '') + '><td>' + poolLabel(p) + '</td><td>' + (s ? hhmm(s.observed_at) + '<br><span class="note">' + ago(p.ageSec) + (p.stale ? ', stale' : '') + '</span>' : 'never') + '</td><td>' + tierChip(s && s.tier) + '</td>' +
        K.map(function (k) { var v = p.key[k.key]; return '<td>' + (k.key === 'q' ? qText(v) : k.unit === 'fraction' ? pct(v) : sig(v)) + '</td>'; }).join('') + '</tr>';
    }).join('');
    var details = pools.filter(function (p) { return p.snapshot; }).map(function (p) {
      return '<details class="pool" data-pool="' + esc(p.pool) + '"><summary>' + poolLabel(p) + ' · ' + p.features.length + ' values on the read of ' + day(p.snapshot.observed_at) +
        ' · slot ' + n(p.snapshot.slot) + ' · ' + n(p.snapshot.positions) + ' positions, ' + n(p.snapshot.bins) + ' bins (' + esc(p.snapshot.storage || '') + ')</summary>' + featureList(p) + '</details>';
    }).join('');
    return panel('pools', 'Pools and features <small>latest read of each watchlist pool</small>',
      '<div class="scroll"><table class="tbl"><thead>' + head + '</thead><tbody>' + body + '</tbody></table></div>' +
      '<p class="note">Pair names come from each pool’s CoinGecko record and disappear when it is purged after 24 h. Sizes in sold-token units. ' + esc(PL.contracts) + '. ' + live('observations, features') + '</p>' +
      '<h3 class="sub">Every feature value on the latest read</h3>' + details);
  }
  function ladderEmpty() {
    var S = L.state, A = L.anoms;
    var rows = A && A.available ? A.rows : [];
    if (!rows.length) {
      return notBuilt('ladder', 'Signal ladder <small>unusual → significant → actionable → executable</small>',
        'No pool has a tier yet. The tiers come from detectors (<b>' + phaseLine(S.roadmap.anomalies) + '</b>) and edges after costs from the evaluator (<b>' + phaseLine(S.roadmap.evaluations) + '</b>). ' +
        'Below are the measured inputs those phases will read, nothing ranked.');
    }
    var since = Date.now() - 86400000, pools = {};
    rows.forEach(function (r) { if (Date.parse(r.asOf) >= since) { var p = pools[r.pool] || (pools[r.pool] = { pool: r.pool, pair: r.pair, hits: [] }); p.hits.push(r.detector); } });
    var list = Object.keys(pools).map(function (k) { return pools[k]; }).sort(function (a, b) { return b.hits.length - a.hits.length; });
    return panel('ladder', 'Signal ladder <small>unusual → significant → actionable → executable</small>',
      '<p><b>Unusual</b>: ' + n(list.length) + ' pool' + (list.length === 1 ? '' : 's') + ' with a detector hit in the last 24 h' + (list.length > 8 ? ', the 8 with the most hits:' : list.length ? ':' : '.') + '</p>' +
      (list.length ? '<ul class="facts">' + list.slice(0, 8).map(function (p) {
        var by = {}; p.hits.forEach(function (h) { by[h] = (by[h] || 0) + 1; });
        return '<li>' + poolLabel(p) + ' · ' + Object.keys(by).sort().map(function (h) { return '<code>' + esc(h) + '</code>' + (by[h] > 1 ? ' ×' + by[h] : ''); }).join(', ') + '</li>';
      }).join('') + '</ul>' : '') +
      '<p class="empty-lead"><b>Significant, actionable, executable</b>: not built. ' + esc(A.notBuilt.significant) + ' ' + esc(A.notBuilt.ladder) + '</p>' +
      '<p class="note">A hit is a rule firing on one read, not a signal and not a prediction. ' + live('anomalies') + '</p>');
  }
  function noRegistry(what) {
    var S = L.state;
    return 'This store is at schema v' + n(S.store.schemaVersion) + ', before migration 6, so it has no ' + what + ' table. ' +
      'Opening it with the Phase 5 code adds one (agent/store migrations); the soak stores run pinned code and stay as they are.';
  }
  function anomsPanel() {
    var A = L.anoms, S = L.state;
    if (!A || !A.available) return notBuilt('anoms', 'Anomalies', noRegistry('anomalies') + ' Detectors arrive in <b>' + phaseLine(S.roadmap.anomalies) + '</b>.');
    if (!A.total) return notBuilt('anoms', 'Anomalies', 'No detector has run on this store, so there are no hits. Detectors are deterministic rules over stored chain features, read point in time: <code>npx tsx agent/hypotheses/cli.ts detect --write</code>. The raw measurements are in Rankings → Pools and features.');
    var by = kv(A.byDetector.map(function (d) { return ['<code>' + esc(d.detector) + '</code>', n(d.n) + ' hit' + (d.n === 1 ? '' : 's') + ' on ' + n(d.pools) + ' pool' + (d.pools === 1 ? '' : 's') + ', last ' + day(d.last), '']; }));
    var body = A.rows.map(function (r) {
      return '<tr><td>' + day(r.asOf) + '</td><td>' + poolLabel(r) + '</td><td><code>' + esc(r.detector) + '</code></td><td><span class="chip na" title="a rule fired on one read; no test yet">' + esc(r.tier) + '</span></td>' +
        '<td class="val" title="' + esc(r.scoreUnit || '') + '">' + sig(r.score) + '</td><td>' + esc(r.summary) + '</td><td>' + (r.template ? '<code>' + esc(r.template) + '</code>' : '—') +
        (r.drafts.length ? '<br><span class="note">cited by ' + r.drafts.map(function (d) { return '<code>' + esc(d) + '</code>'; }).join(', ') + '</span>' : '') + '</td></tr>';
    }).join('');
    return panel('anoms', 'Anomalies <small>' + n(A.total) + ' detector hits' + (A.total > A.rows.length ? ', newest ' + n(A.rows.length) + ' shown' : '') + '</small>',
      by + '<div class="scroll"><table class="tbl"><thead><tr><th>Detected</th><th>Pool</th><th>Detector</th><th>Tier</th><th>Score</th><th>What fired</th><th>Proposes</th></tr></thead><tbody>' + body + '</tbody></table></div>' +
      '<p class="note">Every input had available_at at or before the detection time (Store.featuresAsOf); chain features only, since anomaly rows are kept and CoinGecko-derived values are not. ' + esc(A.notBuilt.significant) + ' ' + live('anomalies') + '</p>');
  }
  function statusChip2(st) {
    var c = st === 'supported' ? 'ok' : st === 'rejected' ? 'no' : 'na';
    return '<span class="chip ' + c + '">' + esc(st || '—') + '</span>';
  }
  function lifecyclePanel() {
    var H = L.hyps, C = H.lifecycle;
    var t = [
      { k: 'Proposed', v: C.proposed, s: 'passed the rule checker, waiting for registration' },
      { k: 'Rejected', v: C.rejected, s: n(C.rejectedByChecker) + ' by the rule checker, ' + n(C.rejectedByTest) + ' by a test' },
      { k: 'Registered', v: C.registered, s: 'prereg hash written; outcome window not open yet' },
      { k: 'Testing', v: C.testing, s: 'first outcome window open' },
      { k: 'Supported', v: C.supported, s: 'gates passed on walk-forward and holdout' },
      { k: 'Retired', v: C.retired, s: 'drift alarm or superseded' }
    ];
    return panel('pipe', 'Research progress <small>hypothesis lifecycle (spec §4.3)</small>', '<div class="tiles">' + t.map(function (x) {
      return '<div class="tile"><span class="k">' + x.k + '</span><b class="v">' + n(x.v) + '</b><span class="s">' + x.s + '</span>' + live('hypothesis_status') + '</div>';
    }).join('') + '</div>');
  }
  function hypsPanels() {
    var H = L.hyps, S = L.state;
    if (!H || !H.available) return notBuilt('hyps', 'Hypotheses', noRegistry('hypothesis registry'));
    if (!H.drafts.length) return emptyPanel('hyps', 'Hypotheses', ['hypothesis_drafts', 'hypothesis_registry', 'strategies'], 'No hypothesis has been proposed, registered or tested.');
    var fam = H.families.length
      ? '<div class="scroll"><table class="tbl"><thead><tr><th>Family</th><th>Trials</th><th>Registered</th><th>Testing</th><th>Supported</th><th>Rejected</th><th>Retired</th><th>Last registration</th></tr></thead><tbody>' +
        H.families.map(function (f) { return '<tr><td><code>' + esc(f.family) + '</code></td><td><b>' + n(f.trials) + '</b></td><td>' + n(f.registered) + '</td><td>' + n(f.testing) + '</td><td>' + n(f.supported) + '</td><td>' + n(f.rejected) + '</td><td>' + n(f.retired) + '</td><td>' + day(f.last_registered_at) + '</td></tr>'; }).join('') +
        '</tbody></table></div>'
      : '<p class="empty-lead">No hypothesis is registered, so every family\u2019s trial counter is 0.</p>';
    var PR = H.prereg;
    var pre = kv([
      ['Registered hypotheses', n(PR.registered), ''],
      ['Prereg written before the first outcome window', PR.gaps.length ? PR.gaps.map(function (g) { return esc(g.hypothesis + ': ' + g.problem); }).join('; ') : (PR.registered ? 'all ' + n(PR.registered) : 'nothing to check'), PR.gaps.length ? 'warn' : PR.registered ? 'ok' : ''],
      ['Prereg hash recomputes from the stored document', PR.hashMismatch.length ? 'mismatch: ' + PR.hashMismatch.map(esc).join(', ') : (PR.registered ? 'all ' + n(PR.registered) : '—'), PR.hashMismatch.length ? 'warn' : PR.registered ? 'ok' : '']
    ]);
    var cards = H.drafts.map(function (d) {
      var issues = d.issues.length ? '<ul class="facts">' + d.issues.map(function (i) { return '<li><code>' + esc(i.code) + '</code> ' + esc(i.message) + '</li>'; }).join('') + '</ul>' : '';
      var reg = d.hypothesis ? '<p><b>' + esc(d.hypothesis) + '</b>, trial ' + n(d.trialNo) + ' of <code>' + esc(d.family) + '</code>. Prereg <code title="' + esc(d.preregHash) + '">' + esc(d.preregHashShort) + '…</code>' +
        (d.preregHashOk === false ? ' <span class="chip no">✕ hash does not recompute</span>' : '') + ', registered ' + day(d.registeredAt) + '; outcomes from ' + day(d.outcomeFrom) + ', holdout sealed from ' + day(d.holdoutFrom) + '.</p>' : '';
      return '<li class="card st-' + esc(d.status || '') + '"><div class="card-h"><code>' + esc(d.draft) + '</code>' + statusChip2(d.status) +
        '<span class="chip ' + (d.verdict === 'pass' ? 'ok' : 'no') + '" title="' + esc('rule checker') + '">' + (d.verdict === 'pass' ? '✓ checker' : '✕ checker') + '</span>' + live('hypothesis_drafts') + '</div>' +
        '<b>' + esc(d.statement) + '</b><p class="note">' + esc(d.origin) + (d.template ? ', template <code>' + esc(d.template) + '</code>' : '') + (d.anomalies ? ', citing ' + n(d.anomalies) + ' detector hit' + (d.anomalies === 1 ? '' : 's') : '') +
        '; proposed ' + day(d.proposedAt) + (d.statusReason ? '. ' + esc(d.statusReason) : '') + '</p>' + reg + issues + '</li>';
    }).join('');
    return lifecyclePanel() +
      '<div class="cols2">' + panel('fams', 'Trials per family <small>the counter §8.2 DSR reads</small>', fam + '<p class="note">A trial is a registered hypothesis, whatever happened to it later. ' + live('family_trials') + '</p>') +
      panel('prereg', 'Pre-registration check <small>spec §13 Phase 5</small>', pre + '<p class="note">' + esc(PR.checked) + '. ' + live('hypothesis_prereg_gaps') + '</p>') + '</div>' +
      panel('hyps', 'Hypotheses <small>' + n(H.drafts.length) + ' drafts, newest first</small>', '<ul class="cards">' + cards + '</ul>') +
      '<div class="cols2">' + notBuilt('llm', 'LLM drafting', esc(H.notBuilt.llm)) + notBuilt('verdicts', 'Verdicts', esc(H.notBuilt.verdicts)) + '</div>' +
      (S.counts.strategies ? '' : emptyPanel('strats', 'Strategies', ['strategies'], 'No strategy rows are tied to a registered hypothesis yet.'));
  }
  function researchProgress() {
    return L.hyps && L.hyps.available && L.hyps.drafts.length ? lifecyclePanel() : emptyPanel('pipe', 'Research progress', ['hypothesis_drafts', 'hypothesis_registry'], 'No hypotheses are registered.');
  }

  /* ---------- views ---------- */
  var LIVE_BUILD = {
    home: function () {
      return liveTiles() + '<div class="cols"><div class="col-a">' + ebbSays() + quorumPanel(8) + ladderEmpty() + '</div><div class="col-b">' +
        emptyPanel('book', 'Paper book', ['paper_trades'], 'No paper trades yet, so there is no balance and no comparison with the sell-now control.') +
        researchProgress() + eventsPanel(6) + '</div></div>';
    },
    rankings: function () { return ladderEmpty() + poolsPanel(); },
    anomalies: function () { return ladderEmpty() + anomsPanel(); },
    hypotheses: function () { return hypsPanels(); },
    experiments: function () { return emptyPanel('exp', 'Experiments and branches', ['experiments', 'opportunities', 'branches'], 'No experiment is registered in this store, so there are no decisions or branches. The Phase 3 simulator and the Phase 4 runner are built; they write here only when the runner runs against this store.'); },
    books: function () { return emptyPanel('book', 'Paper books and trades', ['paper_trades', 'evaluations'], 'No paper book exists. Paper only, always: simulated fills, no keys, no signing.'); },
    rejected: function () { return emptyPanel('rej', 'Rejected opportunities', ['rejections', 'opportunities'], 'Nothing has been considered, so nothing has been rejected.'); },
    models: function () { return emptyPanel('models', 'Models and promotions', ['model_versions', 'evaluations', 'promotions'], 'No model versions and no champion. Every promotion stage is paper or research; there is no live stage.'); },
    health: function () {
      return '<div class="cols2">' + notBuilt('regime', 'Regime <small>a label with a confidence</small>', 'Not built. No phase of the roadmap (§13) builds a regime label yet; the nearest is the detectors of <b>' + phaseLine(L.state.roadmap.anomalies) + '</b>.') +
        budgetPanel() + '</div>' + healthPanel() + '<div class="cols2">' + storePanel() + eventsPanel(10) + '</div>' + runsPanel();
    },
    logs: function () { return logsPanel() + runsPanel(); }
  };

  /* ---------- mock fallback ---------- */
  function stampMock(html) {
    return html.replace(/<section class="panel /g, '<section class="panel mock ').replace(/<h2>/g, '<h2><span class="src src-mock" title="Design mock: not read from any store">MOCK</span> ');
  }
  function mockBanner() {
    return '<div class="mock-banner" role="alert"><b>MOCK.</b> Not connected to an Undertow store' + (L.error ? ' (' + esc(L.error) + ')' : '') +
      '. Every number on this page is a design placeholder. Run <code>node agent/ui/serve.mjs</code> and open <code>http://localhost:5178/</code> for live data.</div>';
  }

  /* ---------- status bar ---------- */
  function statusItems() {
    var S = L.state;
    if (!L.connected) return ['<span class="ebb" data-ebb="warn" data-scale="1"></span>MOCK: no store', 'PAPER ONLY', 'every number is a placeholder'];
    var next = S.next ? Math.max(0, Math.round((Date.parse(S.next) - Date.now()) / 1000)) : null;
    return [
      '<span class="ebb" data-ebb="' + UT.ebbMood() + '" data-scale="1" title="Ebb: ' + esc(S.ebb ? S.ebb.mood + ', ' + S.ebb.meaning : '') + '"></span>Live',
      'PAPER ONLY',
      S.run ? 'run …' + esc(S.run.id.slice(-8)) + ' ' + esc(S.run.status) : 'no run',
      S.cycle ? 'cycle ' + n(S.cycle.n) + ' · ' + S.cycle.read + '/' + S.cycle.pools + ' read' : 'no cycle yet',
      'last read ' + hhmm(S.lastRead),
      'champion: ' + (S.champion ? esc(S.champion) : 'none'),
      'kill switch: ' + (S.kill.present ? 'KILL FILE PRESENT' : 'armed, off'),
      'audit ' + (S.audit.headShort || '—') + (S.audit.ok ? ' linked' : ' BROKEN') + (S.audit.labels && S.audit.labels.contentState === 'verified' ? ', content verified ' + hhmm(S.audit.content.at) : ', content not verified'),
      next == null ? 'no read scheduled' : 'next read in ' + Math.floor(next / 60) + ':' + ('0' + next % 60).slice(-2)
    ];
  }
  L.renderStatus = function (el) {
    if (!el) return;
    el.innerHTML = statusItems().map(function (x) { return '<span>' + x + '</span>'; }).join('');
    UT.hydrate(el);
  };

  /* ---------- boot ---------- */
  var ORIG = {};
  Object.keys(UT.BUILD).forEach(function (k) { ORIG[k] = UT.BUILD[k]; });
  function install() {
    Object.keys(ORIG).forEach(function (k) {
      UT.BUILD[k] = L.connected ? LIVE_BUILD[k] : function () { return mockBanner() + stampMock(ORIG[k]()); };
    });
  }
  function rerender() {
    var open = Array.prototype.map.call(document.querySelectorAll('details.pool[open]'), function (d) { return d.getAttribute('data-pool'); });
    var y = root.scrollY;
    root.dispatchEvent(new HashChangeEvent('hashchange'));
    open.forEach(function (p) { var d = document.querySelector('details.pool[data-pool="' + p + '"]'); if (d) d.open = true; });
    root.scrollTo(0, y);
    if (L.rerendered) L.rerendered();
  }
  L.rerender = rerender;
  /**
   * o: { status: element for the status bar, chip: element for the connection label, onKill(present) }
   * Calls ready() once the first load has succeeded or failed; then polls /api/state every 30 s and re-renders the
   * current view when a new audit link has landed (a new cycle).
   */
  L.boot = function (o, ready) {
    // what the views show that can change without a new audit link: a run going stale or stalled, Ebb's mood, the
    // kill file. A refresh re-renders when any of it changed, not only when a cycle landed.
    function viewStamp(s) {
      return s ? [s.run && s.run.status, s.ebb && s.ebb.mood, s.health.stalePools.length, s.kill.present, s.health.retention.overduePayloads + s.health.retention.overdueFeatures].join('|') : '';
    }
    var shown = null;
    L.rerendered = function () { shown = viewStamp(L.state); };
    function chip() {
      if (o.chip) o.chip.textContent = L.connected ? 'LIVE · ' + (L.state.store.path.split(/[\\/]/).pop()) + ' (read-only)' : 'MOCK · no store';
      if (o.chip) o.chip.className = L.connected ? 'livechip on' : 'livechip off';
      if (o.onKill && L.connected) o.onKill(L.state.kill.present);
      if (L.connected && shown !== null && viewStamp(L.state) !== shown) rerender();
    }
    L.load().catch(function (e) { L.connected = false; L.error = e && e.message ? e.message : String(e); }).then(function () {
      install(); chip(); L.renderStatus(o.status); ready(L.connected);
      if (!L.connected) return;
      L.rerendered();
      setInterval(function () { L.renderStatus(o.status); }, 1000);
      setInterval(function () { L.refresh(false); }, 30000);
    });
    L.refresh = function (force) {
      var head = L.state && L.state.audit.head;
      return get('/api/state').then(function (s) {
        L.state = s;
        if (!force && s.audit.head === head) { chip(); return; }
        return Promise.all([get('/api/pools'), get('/api/logs?limit=400'), get('/api/hypotheses'), get('/api/anomalies?limit=300')]).then(function (x) { L.pools = x[0]; L.logs = x[1]; L.hyps = x[2]; L.anoms = x[3]; L.loadedAt = Date.now(); chip(); rerender(); });
      }).catch(function (e) { L.error = e.message; if (o.chip) { o.chip.textContent = 'LIVE · refresh failed: ' + e.message; o.chip.className = 'livechip off'; } });
    };
  };
})(typeof window !== 'undefined' ? window : globalThis);
