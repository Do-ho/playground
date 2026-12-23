/* Glimmerfall — a falling-block puzzle game.
 * Plain JavaScript, no build step. Open index.html to play.
 */
(() => {
  'use strict';

  // ---------- Constants ----------
  const COLS = 10;
  const ROWS = 20;
  const HIDDEN = 2;              // rows above the visible well where pieces spawn
  const CELL = 30;
  const LOCK_DELAY = 500;        // ms a resting piece waits before locking
  const MAX_LOCK_RESETS = 15;
  const DAS = 150;               // delay before a held key starts repeating
  const ARR = 40;                // repeat rate for a held key
  const SOFT_RATE = 35;          // soft drop speed
  const CLEAR_ANIM = 220;        // line flash length
  const BEST_KEY = 'glimmerfall.best';

  // Seven shard shapes. Each has its own colour pair (core, glow).
  const SHARDS = {
    I: { color: ['#7ef0ff', '#1aa7d6'], cells: [[0, 1], [1, 1], [2, 1], [3, 1]], size: 4 },
    O: { color: ['#ffe48a', '#e0a21b'], cells: [[0, 0], [1, 0], [0, 1], [1, 1]], size: 2 },
    T: { color: ['#d9a6ff', '#8a3fe0'], cells: [[1, 0], [0, 1], [1, 1], [2, 1]], size: 3 },
    S: { color: ['#9dffb8', '#22b45a'], cells: [[1, 0], [2, 0], [0, 1], [1, 1]], size: 3 },
    Z: { color: ['#ff9db0', '#e0365e'], cells: [[0, 0], [1, 0], [1, 1], [2, 1]], size: 3 },
    J: { color: ['#9db7ff', '#3858e0'], cells: [[0, 0], [0, 1], [1, 1], [2, 1]], size: 3 },
    L: { color: ['#ffc59d', '#e46d1f'], cells: [[2, 0], [0, 1], [1, 1], [2, 1]], size: 3 },
  };
  const KINDS = Object.keys(SHARDS);
  const LINE_POINTS = [0, 100, 300, 500, 800];

  // ---------- DOM ----------
  const $ = (id) => document.getElementById(id);
  const boardCanvas = $('board');
  const ctx = boardCanvas.getContext('2d');
  const holdCtx = $('hold').getContext('2d');
  const nextCtx = $('next').getContext('2d');
  const overlay = $('overlay');
  const overlayTitle = $('overlay-title');
  const overlayText = $('overlay-text');
  const startBtn = $('start-btn');
  const pauseBtn = $('pause-btn');
  const ui = { score: $('score'), lines: $('lines'), level: $('level'), best: $('best') };

  // Crisp rendering on high-DPI screens.
  function setupCanvas(canvas, c) {
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const w = canvas.width, h = canvas.height;
    canvas.dataset.w = w; canvas.dataset.h = h;
    canvas.width = w * dpr; canvas.height = h * dpr;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  setupCanvas(boardCanvas, ctx);
  setupCanvas($('hold'), holdCtx);
  setupCanvas($('next'), nextCtx);

  // ---------- State ----------
  let grid, bag, queue, piece, holdKind, holdUsed;
  let score, lines, level, best;
  let state = 'title';           // title | playing | paused | over
  let dropTimer, lockTimer, lockResets, lowestY;
  let clearing = null;           // { rows, t }
  let particles = [];
  let lastTime = 0;
  const held = {};               // held actions -> { t, repeatT }

  try { best = Number(localStorage.getItem(BEST_KEY) || 0) || 0; } catch (e) { best = 0; }
  ui.best.textContent = best;

  function emptyGrid() {
    return Array.from({ length: ROWS + HIDDEN }, () => Array(COLS).fill(null));
  }

  function refillBag() {
    const b = KINDS.slice();
    for (let i = b.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [b[i], b[j]] = [b[j], b[i]];
    }
    return b;
  }

  function nextKind() {
    while (queue.length < 5) {
      if (!bag.length) bag = refillBag();
      queue.push(bag.pop());
    }
    return queue.shift();
  }

  function makePiece(kind) {
    const def = SHARDS[kind];
    return {
      kind,
      cells: def.cells.map(([x, y]) => [x, y]),
      size: def.size,
      x: Math.floor((COLS - def.size) / 2),
      y: kind === 'I' ? HIDDEN - 1 : HIDDEN - 1,
    };
  }

  function gravityMs() {
    return Math.max(50, 1000 * Math.pow(0.82, level - 1));
  }

  // ---------- Collision & movement ----------
  function fits(cells, px, py) {
    for (const [cx, cy] of cells) {
      const x = px + cx, y = py + cy;
      if (x < 0 || x >= COLS || y >= ROWS + HIDDEN) return false;
      if (y >= 0 && grid[y][x]) return false;
    }
    return true;
  }

  function onGround() {
    return !fits(piece.cells, piece.x, piece.y + 1);
  }

  function touchLock() {
    // Moving or rotating a resting piece buys it a little more time.
    if (onGround() && lockResets < MAX_LOCK_RESETS) {
      lockTimer = 0;
      lockResets++;
    }
  }

  function move(dx) {
    if (fits(piece.cells, piece.x + dx, piece.y)) {
      piece.x += dx;
      touchLock();
      return true;
    }
    return false;
  }

  function rotate(dir) {
    if (piece.kind === 'O') return;
    const n = piece.size - 1;
    const rotated = piece.cells.map(([x, y]) => (dir > 0 ? [n - y, x] : [y, n - x]));
    const kicks = [[0, 0], [-1, 0], [1, 0], [0, -1], [-1, -1], [1, -1], [-2, 0], [2, 0], [0, 1]];
    for (const [kx, ky] of kicks) {
      if (fits(rotated, piece.x + kx, piece.y + ky)) {
        piece.cells = rotated;
        piece.x += kx;
        piece.y += ky;
        touchLock();
        return;
      }
    }
  }

  function softDrop() {
    if (fits(piece.cells, piece.x, piece.y + 1)) {
      piece.y++;
      score += 1;
      dropTimer = 0;
      trackLowest();
      return true;
    }
    return false;
  }

  function hardDrop() {
    let dist = 0;
    while (fits(piece.cells, piece.x, piece.y + 1)) { piece.y++; dist++; }
    score += dist * 2;
    lockPiece();
  }

  function ghostY() {
    let y = piece.y;
    while (fits(piece.cells, piece.x, y + 1)) y++;
    return y;
  }

  function trackLowest() {
    if (piece.y > lowestY) { lowestY = piece.y; lockResets = 0; }
  }

  function holdPiece() {
    if (holdUsed) return;
    const current = piece.kind;
    spawn(holdKind || nextKind());
    holdKind = current;
    holdUsed = true;
    drawSide();
  }

  function spawn(kind) {
    piece = makePiece(kind);
    dropTimer = 0; lockTimer = 0; lockResets = 0; lowestY = piece.y;
    if (!fits(piece.cells, piece.x, piece.y)) gameOver();
  }

  function lockPiece() {
    let aboveTop = true;
    for (const [cx, cy] of piece.cells) {
      const x = piece.x + cx, y = piece.y + cy;
      if (y >= 0) grid[y][x] = piece.kind;
      if (y >= HIDDEN) aboveTop = false;
    }
    if (aboveTop) { gameOver(); return; }

    const full = [];
    for (let y = 0; y < ROWS + HIDDEN; y++) {
      if (grid[y].every(Boolean)) full.push(y);
    }
    holdUsed = false;
    if (full.length) {
      clearing = { rows: full, t: 0 };
      for (const y of full) burst(y);
    } else {
      spawn(nextKind());
    }
    updateStats();
    drawSide();
  }

  function finishClear() {
    const n = clearing.rows.length;
    for (const y of clearing.rows) {
      grid.splice(y, 1);
      grid.unshift(Array(COLS).fill(null));
    }
    clearing = null;
    lines += n;
    score += LINE_POINTS[n] * level;
    level = Math.floor(lines / 10) + 1;
    updateStats();
    spawn(nextKind());
  }

  // ---------- Game flow ----------
  function newGame() {
    grid = emptyGrid();
    bag = []; queue = [];
    holdKind = null; holdUsed = false;
    score = 0; lines = 0; level = 1;
    particles = []; clearing = null;
    for (const k in held) delete held[k];
    spawn(nextKind());
    state = 'playing';
    overlay.classList.add('hidden');
    pauseBtn.textContent = '일시정지';
    updateStats();
    drawSide();
  }

  function gameOver() {
    state = 'over';
    if (score > best) {
      best = score;
      try { localStorage.setItem(BEST_KEY, String(best)); } catch (e) { /* storage unavailable */ }
    }
    updateStats();
    showOverlay('게임 끝', `점수 ${score.toLocaleString()} · ${lines}줄 · 레벨 ${level}`, '다시 하기');
  }

  function togglePause() {
    if (state === 'playing') {
      state = 'paused';
      pauseBtn.textContent = '계속하기';
      showOverlay('잠시 멈춤', 'P 또는 버튼을 눌러 계속', '계속하기');
    } else if (state === 'paused') {
      state = 'playing';
      pauseBtn.textContent = '일시정지';
      overlay.classList.add('hidden');
      lastTime = performance.now();
    }
  }

  function showOverlay(title, text, btn) {
    overlayTitle.textContent = title;
    overlayText.textContent = text;
    startBtn.textContent = btn;
    overlay.classList.remove('hidden');
  }

  function primaryAction() {
    if (state === 'paused') togglePause();
    else if (state !== 'playing') newGame();
  }

  function updateStats() {
    ui.score.textContent = score.toLocaleString();
    ui.lines.textContent = lines;
    ui.level.textContent = level;
    ui.best.textContent = Math.max(best, score).toLocaleString();
  }

  // ---------- Actions & input ----------
  function act(name) {
    if (state !== 'playing' || clearing) return;
    switch (name) {
      case 'left': move(-1); break;
      case 'right': move(1); break;
      case 'soft': softDrop(); updateStats(); break;
      case 'rotate': rotate(1); break;
      case 'rotateBack': rotate(-1); break;
      case 'drop': hardDrop(); break;
      case 'hold': holdPiece(); break;
    }
  }

  const REPEATABLE = new Set(['left', 'right', 'soft']);

  function press(name) {
    if (REPEATABLE.has(name)) {
      if (held[name]) return;
      if (name === 'left') delete held.right;
      if (name === 'right') delete held.left;
      held[name] = { t: 0, repeatT: 0 };
    }
    act(name);
  }
  function release(name) { delete held[name]; }

  const KEYMAP = {
    ArrowLeft: 'left', ArrowRight: 'right', ArrowDown: 'soft',
    ArrowUp: 'rotate', KeyX: 'rotate', KeyZ: 'rotateBack', ControlLeft: 'rotateBack',
    Space: 'drop', KeyC: 'hold', ShiftLeft: 'hold', ShiftRight: 'hold',
  };

  document.addEventListener('keydown', (e) => {
    if (e.code === 'Enter') { e.preventDefault(); primaryAction(); return; }
    if (e.code === 'KeyP' || e.code === 'Escape') { e.preventDefault(); togglePause(); return; }
    const a = KEYMAP[e.code];
    if (!a) return;
    e.preventDefault();
    if (e.repeat) return;      // we do our own key repeat
    press(a);
  });
  document.addEventListener('keyup', (e) => {
    const a = KEYMAP[e.code];
    if (a) release(a);
  });
  window.addEventListener('blur', () => {
    for (const k in held) delete held[k];
  });
  document.addEventListener('visibilitychange', () => {
    for (const k in held) delete held[k];
    if (document.hidden && state === 'playing') togglePause();
  });

  startBtn.addEventListener('click', primaryAction);
  pauseBtn.addEventListener('click', () => {
    if (state === 'playing' || state === 'paused') togglePause();
  });

  // On-screen buttons (phones).
  document.querySelectorAll('.pad button').forEach((btn) => {
    const name = btn.dataset.act;
    btn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      if (state !== 'playing') { primaryAction(); return; }
      btn.setPointerCapture(e.pointerId);
      press(name);
    });
    const up = () => release(name);
    btn.addEventListener('pointerup', up);
    btn.addEventListener('pointercancel', up);
    btn.addEventListener('lostpointercapture', up);
  });

  // Gestures on the well: drag sideways to move, tap to rotate, flick down to drop.
  let touch = null;
  boardCanvas.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse') return;
    if (state !== 'playing') return;
    touch = { x: e.clientX, y: e.clientY, t: performance.now(), sx: e.clientX, sy: e.clientY, moved: false, soft: 0 };
    boardCanvas.setPointerCapture(e.pointerId);
  });
  boardCanvas.addEventListener('pointermove', (e) => {
    if (!touch || state !== 'playing') return;
    const step = boardCanvas.getBoundingClientRect().width / COLS;
    let dx = e.clientX - touch.x;
    while (Math.abs(dx) >= step) {
      act(dx > 0 ? 'right' : 'left');
      touch.x += dx > 0 ? step : -step;
      dx = e.clientX - touch.x;
      touch.moved = true;
    }
    let dy = e.clientY - touch.y;
    while (dy >= step) {
      act('soft');
      touch.y += step;
      dy = e.clientY - touch.y;
      touch.moved = true;
    }
  });
  boardCanvas.addEventListener('pointerup', (e) => {
    if (!touch) return;
    const dt = performance.now() - touch.t;
    const totalY = e.clientY - touch.sy;
    const totalX = e.clientX - touch.sx;
    if (totalY > 60 && dt < 250 && Math.abs(totalY) > Math.abs(totalX) * 1.5) act('drop');
    else if (!touch.moved && dt < 300) act('rotate');
    touch = null;
  });
  boardCanvas.addEventListener('pointercancel', () => { touch = null; });

  // ---------- Effects ----------
  function burst(row) {
    const y = (row - HIDDEN + 0.5) * CELL;
    for (let i = 0; i < 26; i++) {
      const kind = grid[row][Math.floor(Math.random() * COLS)] || 'O';
      particles.push({
        x: Math.random() * COLS * CELL, y,
        vx: (Math.random() - 0.5) * 0.35, vy: (Math.random() - 0.8) * 0.3,
        life: 600 + Math.random() * 400, age: 0,
        color: SHARDS[kind].color[0],
      });
    }
  }

  // ---------- Drawing ----------
  function drawCell(c, x, y, size, kind, alpha = 1) {
    const [core, glow] = SHARDS[kind].color;
    const pad = size * 0.06, r = size * 0.22;
    const px = x + pad, py = y + pad, s = size - pad * 2;
    c.save();
    c.globalAlpha = alpha;
    c.shadowColor = glow;
    c.shadowBlur = size * 0.35;
    const g = c.createLinearGradient(px, py, px + s, py + s);
    g.addColorStop(0, core);
    g.addColorStop(1, glow);
    c.fillStyle = g;
    roundRect(c, px, py, s, s, r);
    c.fill();
    c.shadowBlur = 0;
    // soft highlight
    c.fillStyle = 'rgba(255,255,255,0.35)';
    roundRect(c, px + s * 0.14, py + s * 0.12, s * 0.42, s * 0.18, s * 0.09);
    c.fill();
    c.restore();
  }

  function drawGhost(c, x, y, size, kind) {
    const pad = size * 0.1;
    c.save();
    c.strokeStyle = SHARDS[kind].color[0];
    c.globalAlpha = 0.45;
    c.lineWidth = 1.5;
    c.setLineDash([4, 3]);
    roundRect(c, x + pad, y + pad, size - pad * 2, size - pad * 2, size * 0.2);
    c.stroke();
    c.restore();
  }

  function roundRect(c, x, y, w, h, r) {
    c.beginPath();
    c.moveTo(x + r, y);
    c.arcTo(x + w, y, x + w, y + h, r);
    c.arcTo(x + w, y + h, x, y + h, r);
    c.arcTo(x, y + h, x, y, r);
    c.arcTo(x, y, x + w, y, r);
    c.closePath();
  }

  function drawBoard() {
    const W = COLS * CELL, H = ROWS * CELL;
    ctx.clearRect(0, 0, W, H);

    // faint starfield grid
    ctx.strokeStyle = 'rgba(150,160,255,0.07)';
    ctx.lineWidth = 1;
    for (let x = 1; x < COLS; x++) {
      ctx.beginPath(); ctx.moveTo(x * CELL + 0.5, 0); ctx.lineTo(x * CELL + 0.5, H); ctx.stroke();
    }
    for (let y = 1; y < ROWS; y++) {
      ctx.beginPath(); ctx.moveTo(0, y * CELL + 0.5); ctx.lineTo(W, y * CELL + 0.5); ctx.stroke();
    }

    if (!grid) return;

    for (let y = HIDDEN; y < ROWS + HIDDEN; y++) {
      const flashing = clearing && clearing.rows.includes(y);
      for (let x = 0; x < COLS; x++) {
        const k = grid[y][x];
        if (!k) continue;
        if (flashing) {
          const p = clearing.t / CLEAR_ANIM;
          ctx.save();
          ctx.globalAlpha = 1 - p;
          ctx.fillStyle = '#fff';
          ctx.shadowColor = '#fff';
          ctx.shadowBlur = 20;
          ctx.fillRect(x * CELL + 2, (y - HIDDEN) * CELL + 2, CELL - 4, CELL - 4);
          ctx.restore();
        } else {
          drawCell(ctx, x * CELL, (y - HIDDEN) * CELL, CELL, k);
        }
      }
    }

    if (piece && !clearing && state !== 'over') {
      const gy = ghostY();
      for (const [cx, cy] of piece.cells) {
        const y = gy + cy - HIDDEN;
        if (y >= 0) drawGhost(ctx, (piece.x + cx) * CELL, y * CELL, CELL, piece.kind);
      }
      for (const [cx, cy] of piece.cells) {
        const y = piece.y + cy - HIDDEN;
        if (y >= 0) drawCell(ctx, (piece.x + cx) * CELL, y * CELL, CELL, piece.kind);
      }
    }

    for (const p of particles) {
      const a = 1 - p.age / p.life;
      ctx.save();
      ctx.globalAlpha = Math.max(0, a);
      ctx.fillStyle = p.color;
      ctx.shadowColor = p.color;
      ctx.shadowBlur = 8;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 2 + a * 2, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  function drawMini(c, kind, cx, cy, size) {
    const def = SHARDS[kind];
    const xs = def.cells.map((p) => p[0]), ys = def.cells.map((p) => p[1]);
    const w = Math.max(...xs) - Math.min(...xs) + 1;
    const h = Math.max(...ys) - Math.min(...ys) + 1;
    const ox = cx - (w * size) / 2 - Math.min(...xs) * size;
    const oy = cy - (h * size) / 2 - Math.min(...ys) * size;
    for (const [x, y] of def.cells) drawCell(c, ox + x * size, oy + y * size, size, kind, holdUsed && c === holdCtx ? 0.4 : 1);
  }

  function drawSide() {
    holdCtx.clearRect(0, 0, 96, 72);
    if (holdKind) drawMini(holdCtx, holdKind, 48, 36, 18);
    nextCtx.clearRect(0, 0, 96, 240);
    if (queue) {
      queue.slice(0, 4).forEach((k, i) => drawMini(nextCtx, k, 48, 32 + i * 58, i === 0 ? 20 : 16));
    }
  }

  // ---------- Main loop ----------
  function update(dt) {
    for (const p of particles) {
      p.age += dt; p.x += p.vx * dt; p.y += p.vy * dt; p.vy += 0.0006 * dt;
    }
    particles = particles.filter((p) => p.age < p.life);

    if (state !== 'playing') return;

    if (clearing) {
      clearing.t += dt;
      if (clearing.t >= CLEAR_ANIM) finishClear();
      return;
    }

    // held-key repeat
    for (const name in held) {
      const h = held[name];
      h.t += dt;
      const rate = name === 'soft' ? SOFT_RATE : ARR;
      const delay = name === 'soft' ? 0 : DAS;
      if (h.t >= delay) {
        h.repeatT += dt;
        while (h.repeatT >= rate) {
          h.repeatT -= rate;
          act(name);
          if (state !== 'playing' || clearing) return;
        }
      }
    }

    if (onGround()) {
      lockTimer += dt;
      if (lockTimer >= LOCK_DELAY) lockPiece();
    } else {
      lockTimer = 0;
      dropTimer += dt;
      const g = gravityMs();
      while (dropTimer >= g && fits(piece.cells, piece.x, piece.y + 1)) {
        dropTimer -= g;
        piece.y++;
        trackLowest();
      }
    }
  }

  function frame(now) {
    const dt = Math.min(100, now - (lastTime || now));
    lastTime = now;
    update(dt);
    drawBoard();
    requestAnimationFrame(frame);
  }

  // Small hook so automated tests can look at the game.
  window.__glimmerfall = {
    get state() { return state; },
    get score() { return score; },
    get lines() { return lines; },
    get piece() { return piece; },
    start: newGame,
  };

  drawSide();
  requestAnimationFrame(frame);
})();
