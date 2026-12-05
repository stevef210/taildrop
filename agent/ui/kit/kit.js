/* Undertow UI kit. One plain script, no dependencies, ~10 KB.
 * Holds: a 5x7 bitmap font, Ebb's pixel sprite (built from code, not a bitmap),
 * a theme switch, a starfield, a plasma, and an original chiptune loop that never starts by itself.
 * The prototypes inline a copy between the KIT markers (see sync-kit.mjs); the mascot script runs it in Node.
 */
(function (root) {
  'use strict';

  // ---- 5x7 bitmap font (drawn for Undertow) -------------------------------------------------
  var F = {
    A: '.###.#...##...######...##...##...#', B: '####.#...##...#####.#...##...#####.',
    C: '.###.#...##....#....#....#...#.###.', D: '####.#...##...##...##...##...#####.',
    E: '######....#....####.#....#....#####', F: '######....#....####.#....#....#....',
    G: '.###.#...##....#.####...##...#.####', H: '#...##...##...#######...##...##...#',
    I: '.###...#....#....#....#....#...###.', J: '..###...#....#....#....#.#..#..##..',
    K: '#...##..#.#.#..##...#.#..#..#.#...#', L: '#....#....#....#....#....#....#####',
    M: '#...###.###.#.##.#.##...##...##...#', N: '#...##...###..##.#.##..###...##...#',
    O: '.###.#...##...##...##...##...#.###.', P: '####.#...##...#####.#....#....#....',
    Q: '.###.#...##...##...##.#.##..#..##.#', R: '####.#...##...#####.#.#..#..#.#...#',
    S: '.#####....#.....###.....#....#####.', T: '#####..#....#....#....#....#....#..',
    U: '#...##...##...##...##...##...#.###.', V: '#...##...##...##...##...#.#.#...#..',
    W: '#...##...##...##.#.##.#.##.#.#.#.#.', X: '#...##...#.#.#...#...#.#.#...##...#',
    Y: '#...##...#.#.#...#....#....#....#..', Z: '#####....#...#...#...#...#....#####',
    0: '.###.#...##..###.#.###..##...#.###.', 1: '..#...##....#....#....#....#...###.',
    2: '.###.#...#....#...#...#...#...#####', 3: '#####...#...#.....#....##...#.###.',
    4: '...#...##..#.#.#..#.#####...#....#.', 5: '######....####.....#....##...#.###.',
    6: '..##..#...#....####.#...##...#.###.', 7: '#####....#...#...#...#....#....#...',
    8: '.###.#...##...#.###.#...##...#.###.', 9: '.###.#...##...#.####....#...#..##..',
    ' ': '...................................', '.': '..............................##.',
    ',': '.........................##...#..#..', ':': '......##...##.......##...##.......',
    '-': '...............#####...............', '+': '.......#....#..#####..#....#.......',
    '/': '....#....#...#...#...#...#....#....', '?': '.###.#...#....#...#...#.........#..',
    '!': '..#....#....#....#....#.........#..', '%': '##...##..#...#...#...#...#..##...##',
    '$': '..#...####.#.#..###...#.#.####...#..', "'": '..#....#...#........................',
    '(': '...#...#...#....#....#.....#.....#.', ')': '.#.....#.....#....#....#...#...#...',
    '=': '..........#####.....#####..........', '>': '.#.....#.....#.....#...#...#...#...',
    '<': '...#...#...#...#.......#.....#.....#', '_': '..............................#####',
    '#': '.#.#..#.#.#####.#.#.#####.#.#..#.#.', '*': '.....#.#.#.###.#####.###.#.#.#.....',
    '~': '...........#...#.#.#...#...........', '|': '..#....#....#....#....#....#....#..',
    'x': '.....#...#.#.#...#...#.#.#...#.....', 'v': '.........#...##.#..#...............',
    '^': '..#...#.#.#...#....................'
  };
  function glyph(c) {
    var g = F[c] || F[c.toUpperCase()] || F['?'];
    return g.slice(0, 35);
  }
  function textWidth(str, gap) { gap = gap == null ? 1 : gap; return str.length ? str.length * (5 + gap) - gap : 0; }
  // Plot a string into any setter(x, y). Used by canvas, SVG and the Node PNG writer alike.
  function plotText(str, x0, y0, set, gap) {
    gap = gap == null ? 1 : gap;
    for (var i = 0; i < str.length; i++) {
      var g = glyph(str[i]);
      for (var p = 0; p < 35; p++) if (g[p] === '#') set(x0 + i * (5 + gap) + (p % 5), y0 + Math.floor(p / 5));
    }
  }

  // ---- Ebb, the Undertow mascot, as a 32x32 sprite -----------------------------------------
  var PAL = {
    K: '#0d1b2a', B: '#1b6f8f', D: '#14566f', L: '#8fe0d0', F: '#2b93b0', W: '#f4fbff',
    S: '#4a86a3', c: '#4fb3d9', H: '#3aa0c4'
  };
  var LURE = {
    idle: ['#c8f25a', '#eaffb0', '#c8f25a'], think: ['#5ee7ff', '#c4f7ff', '#5ee7ff'],
    warn: ['#ffb020', '#ffe08a', '#ffb020'], fail: ['#5c6773', null, '#ff5a5a'],
    party: ['#ff6fb5', '#ffc2e0', '#c8f25a'], decora: ['#ff8fd0', '#ffd1ec', '#b98cff']
  };
  var STATES = ['idle', 'think', 'warn', 'fail', 'party', 'decora'];

  function ebbGrid(state) {
    var W = 32, H = 32, x, y, g = [], body = [], tail = [];
    for (y = 0; y < H; y++) { g.push([]); body.push([]); tail.push([]); for (x = 0; x < W; x++) { g[y].push('.'); body[y].push(false); tail[y].push(false); } }
    var cx = 15.5, cy = 17.5, rx = 10.5, ry = 8.2;
    for (y = 0; y < H; y++) for (x = 0; x < W; x++) {
      var dx = (x + 0.5 - cx) / rx, dy = (y + 0.5 - cy) / ry;
      if (dx * dx + dy * dy <= 1) body[y][x] = true;
      var half = 1.5 + (7 - x) * 0.9, d = Math.abs(y + 0.5 - 17.5);
      if (x >= 1 && x <= 7 && d <= half && !(x <= 3 && d < (3 - x) * 1.2 + 0.6)) tail[y][x] = !body[y][x];
    }
    function inMask(x, y) { return x >= 0 && y >= 0 && x < W && y < H && (body[y][x] || tail[y][x]); }
    for (y = 0; y < H; y++) for (x = 0; x < W; x++) {
      if (body[y][x]) g[y][x] = y >= 21 ? 'L' : 'B';
      else if (tail[y][x]) {
        var seam = (x + 1 < W && body[y][x + 1]);
        g[y][x] = seam ? 'K' : 'F';
      } else if (inMask(x - 1, y) || inMask(x + 1, y) || inMask(x, y - 1) || inMask(x, y + 1)) g[y][x] = 'K';
    }
    function put(x, y, c) { if (x >= 0 && y >= 0 && x < W && y < H) g[y][x] = c; }
    function line(xs, y, c) { xs.forEach(function (x) { put(x, y, c); }); }
    // top-light: one brighter run along the back
    line([11, 12, 13, 14, 15, 16], 11, 'H'); line([9, 10], 12, 'H');
    // flow lines on the flank: the current he lives in, printed on him
    line([9, 10, 11, 12, 13], 13, 'D'); line([7, 8, 9, 10], 16, 'D'); line([15, 16, 17], 16, 'D');
    line([9, 10, 11], 19, 'D');
    // pectoral fin
    put(14, 19, 'F'); put(13, 20, 'F'); put(14, 20, 'F'); put(12, 21, 'F'); put(13, 21, 'F'); put(14, 21, 'F');
    // mouth and the one tooth
    line([21, 22, 23, 24, 25], 20, 'K'); put(23, 21, 'W');
    // stalk and lure
    [[17, 9], [17, 8], [18, 7], [18, 6], [19, 5], [20, 4], [21, 4], [22, 4]].forEach(function (p) { put(p[0], p[1], 'S'); });
    var lure = LURE[state] || LURE.idle;
    for (y = 5; y <= 7; y++) for (x = 24; x <= 26; x++) put(x, y, 'G');
    if (lure[1]) {
      line([24, 25, 26], 4, 'g'); line([24, 25, 26], 8, 'g');
      for (y = 5; y <= 7; y++) { put(23, y, 'g'); put(27, y, 'g'); }
      put(25, 6, 'h');
    } else {
      line([24, 25, 26], 4, 'K'); line([24, 25, 26], 8, 'K');
      for (y = 5; y <= 7; y++) { put(23, y, 'K'); put(27, y, 'K'); }
    }
    // eye: 4x4, rounded by its corners
    for (y = 14; y <= 17; y++) for (x = 19; x <= 22; x++) put(x, y, 'W');
    put(19, 14, 'K'); put(22, 14, 'K'); put(19, 17, 'K'); put(22, 17, 'K');
    // the undertow under him, always
    [3, 4, 5, 13, 14, 15, 23, 24, 25].forEach(function (x) { put(x, 28, 'c'); });
    [1, 2, 6, 7, 11, 12, 16, 17, 21, 22, 26, 27].forEach(function (x) { put(x, 29, 'c'); });
    [0, 8, 9, 10, 18, 19, 20, 28, 29, 30].forEach(function (x) { put(x, 30, 'c'); });

    if (state === 'idle') { put(21, 15, 'K'); put(22, 15, 'K'); put(21, 16, 'K'); put(22, 16, 'K'); put(21, 15, 'K'); }
    if (state === 'think') {
      put(21, 14, 'K'); put(21, 15, 'K'); put(20, 14, 'K'); put(20, 15, 'K'); put(22, 15, 'W');
      plotText('?', 6, 1, function (x, y) { put(x, y, 'Y'); });
      put(14, 7, 'c'); put(12, 4, 'c'); put(13, 4, 'c');
    }
    if (state === 'warn') {
      put(21, 15, 'K'); put(21, 16, 'K');
      plotText('!', 6, 1, function (x, y) { put(x, y, 'Y'); });
      put(14, 7, 'W'); put(13, 8, 'W'); put(14, 8, 'W'); put(13, 9, 'c'); put(14, 9, 'c');
    }
    if (state === 'fail') {
      for (y = 14; y <= 17; y++) for (x = 19; x <= 22; x++) put(x, y, 'W');
      put(19, 14, 'K'); put(20, 15, 'K'); put(21, 16, 'K'); put(22, 17, 'K');
      put(22, 14, 'K'); put(21, 15, 'K'); put(20, 16, 'K'); put(19, 17, 'K');
      line([21, 22, 23, 24, 25], 20, 'B'); line([22, 23, 24], 20, 'K'); put(21, 21, 'K'); put(25, 21, 'K'); put(23, 21, 'B');
      plotText('x', 6, 1, function (x, y) { put(x, y, 'Y'); });
      put(26, 2, 'c'); put(27, 1, 'c'); put(28, 2, 'c'); put(24, 1, 'c');
    }
    if (state === 'party') {
      for (y = 14; y <= 17; y++) for (x = 19; x <= 22; x++) put(x, y, 'B');
      put(19, 16, 'K'); put(20, 15, 'K'); put(21, 15, 'K'); put(22, 16, 'K');
      line([22, 23, 24], 21, 'K'); put(23, 21, 'W');
      [[5, 3], [11, 1], [29, 12], [30, 3], [2, 8]].forEach(function (p, i) {
        var c = i % 2 ? 'G' : 'Y';
        put(p[0], p[1], c); put(p[0] - 1, p[1], c); put(p[0] + 1, p[1], c); put(p[0], p[1] - 1, c); put(p[0], p[1] + 1, c);
      });
    }
    if (state === 'decora') {
      // Harajuku skin: same face as idle, plus clips on the stalk and fin and a star by the eye
      put(21, 15, 'K'); put(22, 15, 'K'); put(21, 16, 'K'); put(22, 16, 'K');
      put(18, 7, 'Y'); put(19, 7, 'Y'); put(19, 6, 'Z'); put(20, 6, 'Z');
      put(12, 12, 'Z'); put(13, 12, 'Z'); put(14, 12, 'Y'); put(15, 12, 'Y'); put(16, 12, 'Z');
      put(13, 22, 'Y'); put(14, 22, 'Z');
      put(17, 14, 'Y'); put(16, 15, 'Y'); put(17, 15, 'Y'); put(18, 15, 'Y'); put(17, 16, 'Y');
      put(10, 23, 'Z'); put(11, 23, 'Z');
    }
    return g.map(function (r) { return r.join(''); });
  }
  function ebbColors(state) {
    var l = LURE[state] || LURE.idle, c = {};
    for (var k in PAL) c[k] = PAL[k];
    c.G = l[0]; c.g = l[1] || l[0]; c.h = '#ffffff'; c.Y = l[2]; c.Z = '#fff27a';
    return c;
  }
  // Grid -> SVG with one rect per horizontal run (small files, crisp at any size).
  function gridToSVG(grid, colors, scale, title) {
    scale = scale || 1;
    var h = grid.length, w = grid[0].length, out = [];
    for (var y = 0; y < h; y++) {
      var x = 0;
      while (x < w) {
        var c = grid[y][x], s = x;
        while (x < w && grid[y][x] === c) x++;
        if (c !== '.' && colors[c]) out.push('<rect x="' + s + '" y="' + y + '" width="' + (x - s) + '" height="1" fill="' + colors[c] + '"/>');
      }
    }
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + w + ' ' + h + '" width="' + w * scale + '" height="' + h * scale +
      '" shape-rendering="crispEdges" role="img"><title>' + (title || 'Ebb') + '</title>' + out.join('') + '</svg>';
  }
  function drawGrid(ctx, grid, colors, x0, y0, s) {
    for (var y = 0; y < grid.length; y++) for (var x = 0; x < grid[y].length; x++) {
      var c = grid[y][x]; if (c === '.' || !colors[c]) continue;
      ctx.fillStyle = colors[c]; ctx.fillRect(x0 + x * s, y0 + y * s, s, s);
    }
  }
  function ebbCanvas(state, scale) {
    var cv = document.createElement('canvas'), g = ebbGrid(state);
    cv.width = 32 * scale; cv.height = 32 * scale; cv.className = 'px';
    drawGrid(cv.getContext('2d'), g, ebbColors(state), 0, 0, scale);
    cv.setAttribute('role', 'img'); cv.setAttribute('aria-label', 'Ebb, ' + state);
    return cv;
  }
  // Bitmap logo: text in the 5x7 font with a vertical gradient and a 1px drop shadow.
  function logoCanvas(str, scale, top, bottom, shadow) {
    var w = textWidth(str) + 2, h = 9, cv = document.createElement('canvas');
    cv.width = w * scale; cv.height = h * scale; cv.className = 'px';
    var ctx = cv.getContext('2d');
    if (shadow) { ctx.fillStyle = shadow; plotText(str, 1, 1, function (x, y) { ctx.fillRect((x + 1) * scale, (y + 1) * scale, scale, scale); }); }
    plotText(str, 1, 1, function (x, y) {
      ctx.fillStyle = y < 4 ? top : bottom; ctx.fillRect(x * scale, y * scale, scale, scale);
    });
    cv.setAttribute('role', 'img'); cv.setAttribute('aria-label', str);
    return cv;
  }

  // ---- theme: ?theme=dark|light, then the saved choice, then the system ----------------------
  function initTheme(key, button) {
    var html = document.documentElement, q = (location.search.match(/theme=(dark|light)/) || [])[1], saved = null;
    try { saved = localStorage.getItem(key); } catch (e) {}
    var t = q || saved;
    if (t) html.setAttribute('data-theme', t);
    function current() {
      return html.getAttribute('data-theme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
    }
    function label() { if (button) button.textContent = current() === 'dark' ? '[ LIGHT ]' : '[ DARK ]'; }
    if (button) button.addEventListener('click', function () {
      var n = current() === 'dark' ? 'light' : 'dark';
      html.setAttribute('data-theme', n);
      try { localStorage.setItem(key, n); } catch (e) {}
      label();
    });
    var mq = matchMedia('(prefers-color-scheme: dark)');
    if (mq.addEventListener) mq.addEventListener('change', label);
    label();
    return current;
  }
  var reduced = root.matchMedia ? root.matchMedia('(prefers-reduced-motion: reduce)').matches : false;

  // ---- effects: both draw at low resolution and let CSS scale them up -----------------------
  function starfield(cv, color) {
    var ctx = cv.getContext('2d'), W = cv.width, H = cv.height, stars = [], i, on = true;
    for (i = 0; i < 90; i++) stars.push([Math.random() * W, Math.random() * H, 0.2 + Math.random() * 1.3]);
    function frame() {
      ctx.clearRect(0, 0, W, H);
      for (i = 0; i < stars.length; i++) {
        var s = stars[i];
        if (on && !reduced) { s[0] -= s[2]; if (s[0] < 0) { s[0] = W; s[1] = Math.random() * H; } }
        ctx.fillStyle = typeof color === 'function' ? color(s[2]) : color;
        ctx.fillRect(s[0] | 0, s[1] | 0, s[2] > 1 ? 2 : 1, 1);
      }
      if (!reduced) requestAnimationFrame(frame);
    }
    frame();
    return { toggle: function () { on = !on; return on; } };
  }
  function plasma(cv, pal) {
    var ctx = cv.getContext('2d'), W = cv.width, H = cv.height, img = ctx.createImageData(W, H), t = 0, on = true;
    var lut = [];
    for (var i = 0; i < 256; i++) {
      var k = i / 255, a = pal[0], b = pal[1], c = pal[2], m = k < 0.5 ? k * 2 : (k - 0.5) * 2, p = k < 0.5 ? a : b, q = k < 0.5 ? b : c;
      lut.push([p[0] + (q[0] - p[0]) * m, p[1] + (q[1] - p[1]) * m, p[2] + (q[2] - p[2]) * m]);
    }
    function frame() {
      var d = img.data, n = 0;
      for (var y = 0; y < H; y++) for (var x = 0; x < W; x++) {
        var v = Math.sin(x / 9 + t) + Math.sin((y + t * 8) / 7) + Math.sin((x + y) / 11 - t * 0.7) + Math.sin(Math.sqrt(x * x + y * y) / 6 + t);
        var c = lut[((v + 4) * 31.9) | 0];
        d[n++] = c[0]; d[n++] = c[1]; d[n++] = c[2]; d[n++] = 255;
      }
      ctx.putImageData(img, 0, 0);
      if (on) t += 0.03;
      if (!reduced) requestAnimationFrame(frame);
    }
    frame();
    return { toggle: function () { on = !on; return on; } };
  }
  // A marquee that pauses on hover/focus and on a click, and sits still under reduced motion.
  function marquee(el) {
    if (reduced) { el.classList.add('still'); return; }
    el.addEventListener('click', function () { el.classList.toggle('paused'); });
  }

  // ---- chip: an original 4-bar loop on two square waves and a noise hat. Off until clicked. ----
  function Chip() {
    var ac = null, timer = null, step = 0, next = 0, vol = null;
    var lead = [69, 72, 76, 72, 69, 72, 76, 79, 67, 71, 74, 71, 67, 71, 74, 76, 65, 69, 72, 69, 65, 69, 72, 74, 64, 68, 71, 68, 64, 68, 71, 76];
    var bass = [45, 0, 45, 0, 43, 0, 43, 0, 41, 0, 41, 0, 40, 0, 40, 47];
    function hz(m) { return 440 * Math.pow(2, (m - 69) / 12); }
    function note(type, m, t, len, g) {
      var o = ac.createOscillator(), e = ac.createGain();
      o.type = type; o.frequency.value = hz(m);
      e.gain.setValueAtTime(g, t); e.gain.exponentialRampToValueAtTime(0.0001, t + len);
      o.connect(e); e.connect(vol); o.start(t); o.stop(t + len + 0.02);
    }
    function hat(t) {
      var b = ac.createBuffer(1, 800, ac.sampleRate), d = b.getChannelData(0);
      for (var i = 0; i < 800; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / 800);
      var s = ac.createBufferSource(), e = ac.createGain(); s.buffer = b; e.gain.value = 0.05;
      s.connect(e); e.connect(vol); s.start(t);
    }
    function tick() {
      var spb = 0.125;
      while (next < ac.currentTime + 0.2) {
        note('square', lead[step % 32] + (Math.floor(step / 32) % 2 ? 12 : 0), next, 0.11, 0.05);
        if (step % 2 === 0 && bass[(step / 2) % 16]) note('triangle', bass[(step / 2) % 16], next, 0.22, 0.12);
        if (step % 4 === 2) hat(next);
        next += spb; step++;
      }
    }
    return {
      on: false,
      start: function () {
        if (!ac) { ac = new (root.AudioContext || root.webkitAudioContext)(); vol = ac.createGain(); vol.gain.value = 0.5; vol.connect(ac.destination); }
        ac.resume(); next = ac.currentTime + 0.05; timer = setInterval(tick, 50); this.on = true;
      },
      stop: function () { clearInterval(timer); if (ac) ac.suspend(); this.on = false; },
      toggle: function () { this.on ? this.stop() : this.start(); return this.on; }
    };
  }

  root.UT = {
    FONT: F, glyph: glyph, plotText: plotText, textWidth: textWidth,
    PAL: PAL, LURE: LURE, STATES: STATES, ebbGrid: ebbGrid, ebbColors: ebbColors, gridToSVG: gridToSVG,
    drawGrid: drawGrid, ebbCanvas: ebbCanvas, logoCanvas: logoCanvas,
    initTheme: initTheme, starfield: starfield, plasma: plasma, marquee: marquee, Chip: Chip, reduced: reduced
  };
})(typeof window !== 'undefined' ? window : globalThis);
