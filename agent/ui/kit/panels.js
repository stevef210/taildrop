/* Undertow control-centre panels: plain HTML strings from UT.DATA, styled by each direction's CSS.
 * The class names are the contract between content and skin:
 *   .panel > h2, .tiles, .ladder .step, .exit .kstrip, .tbl, .chip.ok/.no/.na, .src, .bubble, .pipe, .bar, .log
 */
(function (root) {
  'use strict';
  var UT = root.UT, D = UT.DATA;
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function src(s) {
    if (!s) return '';
    var label = s.indexOf('REC') === 0 && s.indexOf('SAMPLE') > 0 ? 'REC+SAMPLE' : s.split(/[ :;,]/)[0];
    return '<span class="src" title="' + esc(s) + ' (REC = TailDrop recorded read; SAMPLE = placeholder)">' + esc(label) + '</span>';
  }
  function chip(v, l, t) {
    var c = v === 1 ? 'ok' : v === 0 ? 'no' : 'na', m = v === 1 ? '✓' : v === 0 ? '✕' : '·';
    return '<span class="chip ' + c + '" title="' + esc(t || '') + '">' + m + ' ' + l + '</span>';
  }
  function panel(cls, title, body, extra) {
    return '<section class="panel ' + cls + '"><h2>' + title + (extra || '') + '</h2>' + body + '</section>';
  }
  function ebb(state, scale) { return '<span class="ebb" data-ebb="' + state + '" data-scale="' + (scale || 3) + '"></span>'; }

  var P = {};
  P.status = function () {
    var s = D.status;
    return '<div class="statusbar" role="status"><b class="paper">' + s.mode + '</b><span>' + s.cycle + '</span><span>' + s.sim +
      '</span><span>champion: ' + s.champion + '</span><span>kill switch: ' + s.kill + '</span><span>audit ' + s.audit + '</span><span>' + s.next + '</span></div>';
  };
  P.disclaimer = function () { return '<p class="disclaimer">' + D.disclaimer + '</p>'; };
  P.tiles = function () {
    return '<div class="tiles">' + D.tiles.map(function (t) {
      return '<div class="tile"><span class="k">' + t.k + '</span><b class="v">' + t.v + '</b><span class="s">' + t.s + '</span>' + src(t.tag) + '</div>';
    }).join('') + '</div>';
  };
  P.bubble = function (state, text) {
    return '<div class="says">' + ebb(state, 3) + '<div class="bubble"><b class="who">EBB</b><p>' + text + '</p></div></div>';
  };
  P.ladder = function () {
    var L = D.ladder, rows = [
      ['u', L.U, 'Unusual', 'vs the pool’s own history (robust z ≥ 2)'],
      ['s', L.S, 'Significant', 'against a stated null, after multiple-testing control'],
      ['a', L.A, 'Actionable', 'predicted something out of sample, two model families agree'],
      ['e', L.E, 'Executable', 'edge after costs > 0, Q ≥ 2, fresh data, at ' + L.size + ' / ' + L.horizon]
    ];
    return panel('ladder', 'Signal ladder <small>' + L.watched + ' pools watched this cycle</small>',
      '<ol class="steps">' + rows.map(function (r) {
        return '<li class="step ' + r[0] + (r[1] === 0 ? ' zero' : '') + '"><b class="n">' + r[1] + '</b><span class="k">' + r[2] + '</span><span class="d">' + r[3] + '</span></li>';
      }).join('') + '</ol><p class="note">Four separate tests, never one score. A row can be unusual and worth nothing. Zero executable is a valid answer, and it is today’s. ' + src(L.src) + '</p>');
  };
  P.exit = function () {
    var K = D.kled, cells = '';
    for (var k = 0; k <= K.q; k++) {
      var bad = k === K.q;
      cells += '<li class="' + (bad ? 'bad' : 'ok') + '"><span>k=' + k + '</span><b>' + (bad ? '✕' : '✓') + '</b></li>';
    }
    return panel('exit', 'Executable exit <small>' + K.pair + ' · read ' + K.read + '</small>',
      '<div class="exit-top"><div class="q"><span class="k">Exit Quorum</span><b>Q = ' + K.q + '</b><span class="s">fewest LP wallets whose withdrawal makes the sale fail</span></div>' +
      '<ol class="kstrip" aria-label="Does the sale clear after the worst k LP withdrawals">' + cells + '</ol></div>' +
      '<ul class="facts">' +
      '<li>After the worst <b>7</b> LP withdrawals the sale still clears within ' + K.tolerance + '.</li>' +
      '<li><b>' + K.fail + '</b> of ' + K.total + ' eight-wallet coalitions make it fail (exact count).</li>' +
      '<li><b>' + K.common + '</b> wallets are in every failure: ' + K.wallets.map(function (w) { return '<code>' + w + '</code>'; }).join(' ') + '</li>' +
      '<li>Pulling the 8 largest LPs does not break it. A stress test must swap at least <b>' + K.d + '</b> of them.</li>' +
      '<li>Cheapest hypothetical repair: ' + K.repairNote + ', about <b>' + K.repair + '</b>.</li>' +
      '</ul><p class="note">29 of 2.56 billion is not a probability: the failing sets share 5 wallets and may move together. ' + src(K.src) + '</p>');
  };
  P.pipe = function () {
    return panel('pipe', 'Research progress <small>hypothesis lifecycle</small>',
      '<ol class="pipeline">' + D.lifecycle.map(function (s) { return '<li><b>' + s.n + '</b><span>' + s.k + '</span></li>'; }).join('') +
      '</ol><p class="note">Plus <b>6</b> rejected, 1 of them falsified today. The last stage is a paper champion: Undertow holds no keys and deploys nothing. ' + src('SAMPLE') + '</p>');
  };
  P.book = function (b) {
    b = b || D.books[0];
    var pct = Math.round(b.n / b.need * 100);
    return panel('book', 'Paper book <small>' + b.name + '</small>',
      '<div class="book-row"><div><span class="k">Balance</span><b class="v">' + b.bal + '</b></div><div><span class="k">vs sell-now control</span><b class="v">' + b.pnl + '</b><span class="s">95 % CI ' + b.ci + '</span></div></div>' +
      '<div class="bar" role="progressbar" aria-valuenow="' + b.n + '" aria-valuemin="0" aria-valuemax="' + b.need + '" aria-label="Outcomes"><i style="width:' + pct + '%"></i></div>' +
      '<p class="note">' + b.n + ' of ≥ ' + b.need + ' outcomes before any verdict. Simulated; not real profit. ' + src(b.src) + '</p>');
  };
  P.updates = function () {
    return panel('updates', 'Recent events', '<ul class="events">' + D.promotions.map(function (p) { return '<li><time>' + p.t + '</time> ' + p.e + '</li>'; }).join('') + '</ul>' + src('SAMPLE'));
  };
  P.ranking = function () {
    return panel('ranking', 'Rankings with evidence <small>separate gates, no single score</small>',
      '<div class="scroll"><table class="tbl"><thead><tr><th>Pool</th><th>Gates</th><th>Edge after costs</th><th>Exit</th><th>Why not executable</th></tr></thead><tbody>' +
      D.ranking.map(function (r) {
        return '<tr><td><b>' + r.pair + '</b></td><td class="gates">' + chip(r.u, 'U', 'unusual') + chip(r.s, 'S', 'significant') + chip(r.a, 'A', 'actionable') + chip(r.e, 'E', 'executable') +
          '</td><td>' + r.eff + '</td><td>' + r.q + '</td><td>' + r.why + ' ' + src(r.src) + '</td></tr>';
      }).join('') + '</tbody></table></div><p class="note">Sorted by gate reached, then by exit safety. Effects show a 95 % CI or nothing.</p>');
  };
  P.anomalies = function () {
    return panel('anoms', 'Anomalies', '<ul class="cards">' + D.anomalies.map(function (a) {
      return '<li class="card"><div class="card-h"><code>' + a.id + '</code>' + chip(1, a.tier, '') + (a.fail ? chip(0, a.fail, 'failed out of sample') : '') + src(a.src) + '</div><b>' + a.what + '</b><p><i>Evidence.</i> ' + a.ev + '</p><p><i>Uncertainty.</i> ' + a.unc + '</p></li>';
    }).join('') + '</ul>');
  };
  P.hypotheses = function () {
    return panel('hyps', 'Hypotheses', '<ul class="cards">' + D.hypotheses.map(function (h) {
      var face = h.state === 'falsified' ? ebb('party', 2) : h.state === 'rejected' ? ebb('warn', 2) : h.state === 'testing' ? ebb('think', 2) : '';
      return '<li class="card st-' + h.state + '"><div class="card-h"><code>' + h.id + '</code><span class="state">' + h.state + '</span>' + src(h.src) + '</div>' + face + '<b>' + h.t + '</b><p>' + h.note + '</p></li>';
    }).join('') + '</ul>');
  };
  P.experiment = function () {
    var E = D.experiment;
    return panel('exp', 'Experiment ' + E.id + ' <small>' + E.name + '</small>',
      '<p>Decision <code>' + E.decision + '</code> on ' + E.pool + ': ' + E.task + '. Branches share everything up to the fill and are compared in pairs, never counted as separate outcomes.</p>' +
      '<div class="scroll"><table class="tbl"><thead><tr><th>Branch</th><th>What it simulates</th><th>vs control</th><th>95 % CI</th></tr></thead><tbody>' +
      E.branches.map(function (b) { return '<tr' + (b.b === 'sell-now-control' ? ' class="ctl"' : '') + '><td><code>' + b.b + '</code></td><td>' + b.what + '</td><td>' + b.pnl + '</td><td>' + b.ci + '</td></tr>'; }).join('') +
      '</tbody></table></div><p class="note">Simulated fills (sim@0.3). ' + src(E.src) + '</p>');
  };
  P.books = function () { return D.books.map(P.book).join(''); };
  P.trades = function () {
    return panel('trades', 'Paper trades <small>open and closed</small>', '<div class="scroll"><table class="tbl"><thead><tr><th>ID</th><th>State</th><th>Pool</th><th>What</th><th>vs control</th></tr></thead><tbody>' +
      D.trades.map(function (t) { return '<tr><td><code>' + t.id + '</code></td><td>' + t.st + '</td><td>' + t.pool + '</td><td>' + t.what + '</td><td>' + t.vs + '</td></tr>'; }).join('') +
      '</tbody></table></div>' + src('SAMPLE'));
  };
  P.rejected = function () {
    var R = D.rejections, max = Math.max.apply(null, R.counts.map(function (c) { return c[1]; })), total = R.counts.reduce(function (a, c) { return a + c[1]; }, 0);
    return panel('rej', 'Rejected opportunities <small>' + total + ' in 24 h, every one recorded</small>',
      '<ul class="hbars">' + R.counts.map(function (c) { return '<li><span>' + c[0] + '</span><i style="--w:' + Math.round(c[1] / max * 100) + '%"></i><b>' + c[1] + '</b></li>'; }).join('') + '</ul>' +
      '<div class="scroll"><table class="tbl"><thead><tr><th>Decision</th><th>Pool</th><th>Gate</th><th>Reason</th></tr></thead><tbody>' +
      R.rows.map(function (r) { return '<tr><td><code>' + r.d + '</code></td><td>' + r.pool + '</td><td><span class="chip no">✕ ' + r.gate + '</span></td><td>' + r.why + '</td></tr>'; }).join('') +
      '</tbody></table></div><p class="note">A sample of rejections keeps a would-have branch, so each gate’s cost is measured. ' + src(R.src) + '</p>');
  };
  P.models = function () {
    return panel('models', 'Model versions and promotions <small>' + D.trials + ' variants tried in this family</small>',
      '<div class="scroll"><table class="tbl"><thead><tr><th>Version</th><th>Role</th><th>Gates</th></tr></thead><tbody>' +
      D.models.map(function (m) { return '<tr><td><code>' + m.m + '</code></td><td>' + m.role + '</td><td>' + m.note + '</td></tr>'; }).join('') +
      '</tbody></table></div><ul class="events">' + D.promotions.map(function (p) { return '<li><time>' + p.t + '</time> ' + p.e + '</li>'; }).join('') +
      '</ul><p class="note">Promotion is an append-only event. Until later phases a human approves every champion. ' + src('SAMPLE') + '</p>');
  };
  P.regime = function () {
    var R = D.regime;
    return panel('regime', 'Regime <small>a label with a confidence, not a forecast</small>',
      '<p><b class="v">' + R.label + '</b> · confidence ' + R.conf + ' (' + R.ci + ')</p><ul class="facts">' + R.lines.map(function (l) { return '<li>' + l + '</li>'; }).join('') + '</ul>' + src(R.src));
  };
  P.health = function () {
    return panel('health', 'Data health', '<ul class="kv">' + D.health.map(function (h) {
      return '<li class="' + h.st + '"><span>' + h.k + '</span><b>' + (h.st === 'ok' ? '✓ ' : '! ') + h.v + '</b></li>';
    }).join('') + '</ul>' + src('SAMPLE'));
  };
  P.logs = function (n) {
    return panel('logs', 'Log', '<pre class="log">' + D.logs.slice(-(n || 99)).map(esc).join('\n') + '</pre>' + src('SAMPLE'));
  };
  P.ticker = function () {
    return '<div class="ticker" tabindex="0" aria-label="Log ticker, click to pause"><div class="ticker-in">' + D.logs.map(esc).join('  ◆  ') + '  ◆  ' + D.disclaimer + '</div></div>';
  };

  var VIEWS = [
    ['home', 'Control centre'], ['rankings', 'Rankings'], ['anomalies', 'Anomalies'], ['hypotheses', 'Hypotheses'],
    ['experiments', 'Experiments'], ['books', 'Paper books'], ['rejected', 'Rejected'], ['models', 'Models'],
    ['health', 'Regime & health'], ['logs', 'Logs']
  ];
  var BUILD = {
    home: function () { return P.tiles() + '<div class="cols"><div class="col-a">' + P.bubble('idle', D.ebb.home) + P.ladder() + P.exit() + '</div><div class="col-b">' + P.book() + P.pipe() + P.updates() + '</div></div>'; },
    rankings: function () { return P.ladder() + P.ranking(); },
    anomalies: function () { return P.anomalies(); },
    hypotheses: function () { return P.bubble('party', D.ebb.falsified) + P.pipe() + P.hypotheses(); },
    experiments: function () { return P.experiment(); },
    books: function () { return '<div class="cols2">' + P.books() + '</div>' + P.trades(); },
    rejected: function () { return P.rejected(); },
    models: function () { return P.models(); },
    health: function () { return '<div class="cols2">' + P.regime() + P.health() + '</div>'; },
    logs: function () { return P.logs(); }
  };
  function hydrate(scope) {
    // label every cell with its column header, so phones can show tables as stacked label/value rows
    Array.prototype.forEach.call(scope.querySelectorAll('table.tbl'), function (t) {
      var h = Array.prototype.map.call(t.querySelectorAll('thead th'), function (th) { return th.textContent; });
      Array.prototype.forEach.call(t.querySelectorAll('tbody tr'), function (tr) {
        Array.prototype.forEach.call(tr.children, function (td, i) { td.setAttribute('data-l', h[i] || ''); });
      });
    });
    Array.prototype.forEach.call(scope.querySelectorAll('.ebb[data-ebb]'), function (s) {
      if (s.firstChild) return;
      s.appendChild(UT.ebbCanvas(s.getAttribute('data-ebb'), +s.getAttribute('data-scale') || 3));
    });
  }
  function mount(o) {
    o.nav.innerHTML = VIEWS.map(function (v) { return '<a href="#' + v[0] + '" data-v="' + v[0] + '">' + (o.label ? o.label(v) : v[1]) + '</a>'; }).join('');
    function show() {
      var id = (location.hash || '#home').slice(1);
      if (!BUILD[id]) id = 'home';
      o.view.innerHTML = '<h1 class="vh">' + VIEWS.filter(function (v) { return v[0] === id; })[0][1] + '</h1>' + BUILD[id]() + P.disclaimer();
      Array.prototype.forEach.call(o.nav.querySelectorAll('a'), function (a) {
        if (a.getAttribute('data-v') === id) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
      });
      hydrate(document);
      if (o.after) o.after(id);
    }
    root.addEventListener('hashchange', show);
    show();
  }
  UT.P = P; UT.VIEWS = VIEWS; UT.BUILD = BUILD; UT.mount = mount; UT.hydrate = hydrate; UT.esc = esc;
})(typeof window !== 'undefined' ? window : globalThis);
