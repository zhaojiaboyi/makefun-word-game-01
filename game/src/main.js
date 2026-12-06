// LETTERFORGE — a word-forging game. Drag a path through neighbouring letter tiles to
// spell words; forge them for points before the 120-second timer cools. Ember tiles triple
// a word's score. Frost tiles are the twist: forge a short word through one and the cold
// spreads — that tile and its neighbours freeze solid for 10 seconds. Thaw a frost tile
// with a word of 5+ letters for a bonus instead. Combos reward fast forging.
//
// Screenshot scenes: ?shot=start|play|end&seed=N stage deterministic frames (title with
// the how-to panel, a mid-game board the built-in solver has been playing, and the
// game-over screen). The same seed always gives the same frame.

import { WORDS } from './words.js';

// ---------- seeded random (mulberry32) ----------
function createRandom(seed) {
  let a = seed | 0;
  return function random() {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------- constants ----------
const W = 1280;
const H = 800;
const COLS = 6;
const ROWS = 6;
const TILE = 92;
const GAP = 10;
const GRID_X = 120;
const GRID_Y = 150;
const ROUND_SECONDS = 120;
const COMBO_WINDOW = 8;
const FREEZE_SECONDS = 10;
const SCORE_BY_LEN = { 3: 30, 4: 60, 5: 100, 6: 160, 7: 240, 8: 360 };
const LETTER_BAG =
  'EEEEEEEEEEEEAAAAAAAAAIIIIIIIIOOOOOOOONNNNNNRRRRRRTTTTTTLLLLSSSSUUUUDDDDGGGBBCCMMPPFFHHVVWWYYKJXQZ';

// ---------- state ----------
const params = new URLSearchParams(location.search);
const seed = Number.parseInt(params.get('seed') ?? '1', 10) || 1;
const shot = params.get('shot');
let rng = createRandom(seed);

const SCREEN_TITLE = 'title';
const SCREEN_PLAY = 'play';
const SCREEN_OVER = 'over';

let screen = SCREEN_TITLE;
let grid = []; // { ch, ember, frost, frozenUntil }
let path = []; // [{x,y}]
let dragging = false;
let score = 0;
let best = 0;
let forged = []; // {word, points}
let timeLeft = ROUND_SECONDS;
let combo = 0;
let lastForgeAt = -Infinity;
let now = 0;
let message = '';
let messageUntil = 0;
let flash = null; // {cells, until, good}
let audioCtx = null;

function pickLetter() {
  return LETTER_BAG[Math.floor(rng() * LETTER_BAG.length)];
}

function makeTile() {
  return { ch: pickLetter(), ember: false, frost: false, frozenUntil: 0 };
}

function newGrid() {
  grid = [];
  for (let y = 0; y < ROWS; y += 1) {
    const row = [];
    for (let x = 0; x < COLS; x += 1) row.push(makeTile());
    grid.push(row);
  }
  placeSpecial('ember');
  placeSpecial('frost');
}

function placeSpecial(kind) {
  for (let tries = 0; tries < 40; tries += 1) {
    const x = Math.floor(rng() * COLS);
    const y = Math.floor(rng() * ROWS);
    const t = grid[y][x];
    if (!t.ember && !t.frost && t.frozenUntil <= now) {
      t[kind] = true;
      return;
    }
  }
}

function startRound() {
  rng = createRandom(seed + Math.floor(now));
  newGrid();
  path = [];
  score = 0;
  forged = [];
  combo = 0;
  lastForgeAt = -Infinity;
  timeLeft = ROUND_SECONDS;
  screen = SCREEN_PLAY;
  message = '';
  announce('Round started. Drag through neighbouring tiles to spell a word.');
}

function announce(text) {
  const el = document.getElementById('status');
  if (el) el.textContent = text;
}

function say(text, seconds = 2.2) {
  message = text;
  messageUntil = now + seconds;
  announce(text);
}

// ---------- sound (tiny WebAudio synth, no assets) ----------
function beep(freq, dur = 0.09, type = 'triangle', gain = 0.05) {
  try {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    const t = audioCtx.currentTime;
    const osc = audioCtx.createOscillator();
    const g = audioCtx.createGain();
    osc.type = type;
    osc.frequency.value = freq;
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(g).connect(audioCtx.destination);
    osc.start(t);
    osc.stop(t + dur);
  } catch {
    /* sound is decoration; never break the game for it */
  }
}

// ---------- path logic ----------
function cellAt(px, py) {
  const x = Math.floor((px - GRID_X) / (TILE + GAP));
  const y = Math.floor((py - GRID_Y) / (TILE + GAP));
  if (x < 0 || y < 0 || x >= COLS || y >= ROWS) return null;
  const lx = px - (GRID_X + x * (TILE + GAP));
  const ly = py - (GRID_Y + y * (TILE + GAP));
  if (lx < 0 || ly < 0 || lx > TILE || ly > TILE) return null;
  return { x, y };
}

function adjacent(a, b) {
  return Math.abs(a.x - b.x) <= 1 && Math.abs(a.y - b.y) <= 1 && !(a.x === b.x && a.y === b.y);
}

function inPath(x, y) {
  return path.some((c) => c.x === x && c.y === y);
}

function pathWord() {
  return path.map((c) => grid[c.y][c.x].ch).join('').toLowerCase();
}

function tryExtend(cell) {
  const tile = grid[cell.y][cell.x];
  if (tile.frozenUntil > now) return false;
  if (path.length === 0) {
    path.push(cell);
    beep(300 + path.length * 30, 0.05);
    return true;
  }
  const last = path[path.length - 1];
  if (cell.x === last.x && cell.y === last.y) return true;
  // Dragging back onto the previous tile shortens the path.
  if (path.length > 1) {
    const prev = path[path.length - 2];
    if (cell.x === prev.x && cell.y === prev.y) {
      path.pop();
      beep(260, 0.04);
      return true;
    }
  }
  if (inPath(cell.x, cell.y)) return false;
  if (!adjacent(last, cell)) return false;
  path.push(cell);
  beep(300 + path.length * 30, 0.05);
  return true;
}

// Typing: extend the path with the next letter if a neighbouring tile carries it.
function typeLetter(ch) {
  ch = ch.toUpperCase();
  if (path.length === 0) {
    for (let y = 0; y < ROWS; y += 1) {
      for (let x = 0; x < COLS; x += 1) {
        if (grid[y][x].ch === ch && grid[y][x].frozenUntil <= now) {
          path.push({ x, y });
          beep(320, 0.05);
          return;
        }
      }
    }
    return;
  }
  const last = path[path.length - 1];
  for (let dy = -1; dy <= 1; dy += 1) {
    for (let dx = -1; dx <= 1; dx += 1) {
      const x = last.x + dx;
      const y = last.y + dy;
      if (x < 0 || y < 0 || x >= COLS || y >= ROWS) continue;
      if (inPath(x, y)) continue;
      const t = grid[y][x];
      if (t.ch === ch && t.frozenUntil <= now) {
        path.push({ x, y });
        beep(300 + path.length * 30, 0.05);
        return;
      }
    }
  }
  beep(140, 0.07, 'square', 0.03);
}

// ---------- forging ----------
function collapse() {
  const used = new Set(path.map((c) => `${c.x},${c.y}`));
  for (let x = 0; x < COLS; x += 1) {
    const keep = [];
    for (let y = ROWS - 1; y >= 0; y -= 1) {
      if (!used.has(`${x},${y}`)) keep.push(grid[y][x]);
    }
    while (keep.length < ROWS) keep.push(makeTile());
    for (let y = ROWS - 1, i = 0; y >= 0; y -= 1, i += 1) grid[y][x] = keep[i];
  }
  if (!grid.flat().some((t) => t.ember)) placeSpecial('ember');
  if (!grid.flat().some((t) => t.frost)) placeSpecial('frost');
}

function forge() {
  if (screen !== SCREEN_PLAY || path.length < 3) {
    if (path.length > 0 && path.length < 3) say('Words need at least 3 letters.');
    return;
  }
  const word = pathWord();
  const cells = path.slice();
  const usesEmber = cells.some((c) => grid[c.y][c.x].ember);
  const usesFrost = cells.some((c) => grid[c.y][c.x].frost);
  path = [];

  if (!WORDS.has(word)) {
    flash = { cells, until: now + 0.5, good: false };
    combo = 0;
    say(`"${word.toUpperCase()}" is not in the forge's word list.`);
    beep(130, 0.14, 'square', 0.05);
    return;
  }
  if (forged.some((f) => f.word === word)) {
    flash = { cells, until: now + 0.5, good: false };
    say(`"${word.toUpperCase()}" was already forged this round.`);
    beep(160, 0.12, 'square', 0.04);
    return;
  }
  if (usesFrost && word.length < 5) {
    // The cold spreads: the frost tile and its neighbours freeze solid.
    for (const c of cells) {
      if (!grid[c.y][c.x].frost) continue;
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          const x = c.x + dx;
          const y = c.y + dy;
          if (x >= 0 && y >= 0 && x < COLS && y < ROWS) grid[y][x].frozenUntil = now + FREEZE_SECONDS;
        }
      }
    }
    flash = { cells, until: now + 0.6, good: false };
    combo = 0;
    say(`Too short for frost! "${word.toUpperCase()}" froze the tiles around it. Frost needs 5+ letters.`);
    beep(90, 0.3, 'sawtooth', 0.05);
    return;
  }

  combo = now - lastForgeAt <= COMBO_WINDOW ? combo + 1 : 1;
  lastForgeAt = now;
  let points = (SCORE_BY_LEN[Math.min(word.length, 8)] ?? 360) * combo;
  if (usesEmber) points *= 3;
  if (usesFrost) points += 150;
  score += points;
  forged.push({ word, points });
  flash = { cells, until: now + 0.45, good: true };
  say(
    `Forged ${word.toUpperCase()} for ${points}${usesEmber ? ' (ember ×3!)' : ''}${usesFrost ? ' (frost thawed +150)' : ''}${combo > 1 ? ` — combo ×${combo}` : ''}`,
  );
  beep(520 + combo * 40, 0.12);
  setTimeout(() => beep(780 + combo * 40, 0.1), 70);
  path = cells; // collapse() reads `path`
  collapse();
  path = [];
}

// ---------- solver (hints + screenshot staging) ----------
const PREFIXES = new Set();
for (const w of WORDS) {
  for (let i = 1; i < w.length; i += 1) PREFIXES.add(w.slice(0, i));
}

function findWords(limit = 24) {
  const found = [];
  const seen = new Set();
  const visited = new Set();
  function dfs(x, y, word, cells) {
    if (found.length >= limit) return;
    const t = grid[y][x];
    if (t.frozenUntil > now) return;
    const next = word + t.ch.toLowerCase();
    if (next.length >= 3 && WORDS.has(next) && !seen.has(next)) {
      seen.add(next);
      found.push({ word: next, cells: cells.concat([{ x, y }]) });
    }
    if (next.length >= 8 || !PREFIXES.has(next)) return;
    visited.add(`${x},${y}`);
    for (let dy = -1; dy <= 1; dy += 1) {
      for (let dx = -1; dx <= 1; dx += 1) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= COLS || ny >= ROWS) continue;
        if (visited.has(`${nx},${ny}`)) continue;
        dfs(nx, ny, next, cells.concat([{ x, y }]));
      }
    }
    visited.delete(`${x},${y}`);
  }
  for (let y = 0; y < ROWS; y += 1) {
    for (let x = 0; x < COLS; x += 1) dfs(x, y, '', []);
  }
  return found.sort((a, b) => b.word.length - a.word.length);
}

function hint() {
  const words = findWords(6).filter((f) => !forged.some((g) => g.word === f.word));
  if (words.length === 0) {
    say('No word on the board right now — the forge shuffles it.');
    newGrid();
    return;
  }
  path = words[0].cells.slice();
  say(`Hint: ${words[0].word.toUpperCase()} is on the board. Press Enter to forge it.`, 3);
}

// ---------- update ----------
function update(dt) {
  now += dt;
  if (screen === SCREEN_PLAY) {
    timeLeft -= dt;
    if (timeLeft <= 0) {
      timeLeft = 0;
      screen = SCREEN_OVER;
      best = Math.max(best, score);
      announce(`Time up. Final score ${score}.`);
      beep(220, 0.3, 'triangle', 0.06);
    }
  }
}

// ---------- rendering ----------
const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');

function resize() {
  canvas.width = window.innerWidth;
  canvas.height = window.innerHeight;
}
window.addEventListener('resize', resize);
resize();

function view() {
  const s = Math.min(canvas.width / W, canvas.height / H);
  return { s, ox: (canvas.width - W * s) / 2, oy: (canvas.height - H * s) / 2 };
}

function roundRect(x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function text(str, x, y, size, color, align = 'left', weight = '700') {
  ctx.font = `${weight} ${size}px "Segoe UI", system-ui, sans-serif`;
  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.textBaseline = 'middle';
  ctx.fillText(str, x, y);
}

function drawTile(x, y) {
  const t = grid[y][x];
  const px = GRID_X + x * (TILE + GAP);
  const py = GRID_Y + y * (TILE + GAP);
  const selected = inPath(x, y);
  const frozen = t.frozenUntil > now;
  const flashing = flash && now < flash.until && flash.cells.some((c) => c.x === x && c.y === y);

  let fill = '#3a2a1e';
  let edge = '#6b4a2f';
  let letter = '#ffd9a0';
  if (t.ember) { fill = '#7a2d12'; edge = '#ff8c42'; letter = '#ffe3c2'; }
  if (t.frost) { fill = '#1d3550'; edge = '#7ec8e3'; letter = '#d8f2ff'; }
  if (frozen) { fill = '#274b66'; edge = '#a8d8ea'; letter = '#bfe6f5'; }
  if (selected) { fill = '#b45f1d'; edge = '#ffb35c'; letter = '#fff3e0'; }
  if (flashing) { fill = flash.good ? '#2e7d32' : '#8e2f2f'; edge = flash.good ? '#8fe388' : '#ff9a9a'; }

  roundRect(px, py, TILE, TILE, 14);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.lineWidth = selected ? 4 : 2;
  ctx.strokeStyle = edge;
  ctx.stroke();

  text(t.ch, px + TILE / 2, py + TILE / 2 - 4, 44, letter, 'center', '800');
  if (t.ember) text('EMBER ×3', px + TILE / 2, py + TILE - 16, 13, '#ffb35c', 'center', '700');
  if (t.frost && !frozen) text('FROST 5+', px + TILE / 2, py + TILE - 16, 13, '#a8d8ea', 'center', '700');
  if (frozen) text(`${Math.ceil(t.frozenUntil - now)}s`, px + TILE / 2, py + TILE - 16, 14, '#d8f2ff', 'center', '700');
}

function drawBoard() {
  // path ribbon under the tiles
  if (path.length > 1) {
    ctx.beginPath();
    path.forEach((c, i) => {
      const cx = GRID_X + c.x * (TILE + GAP) + TILE / 2;
      const cy = GRID_Y + c.y * (TILE + GAP) + TILE / 2;
      if (i === 0) ctx.moveTo(cx, cy); else ctx.lineTo(cx, cy);
    });
    ctx.lineWidth = 16;
    ctx.strokeStyle = 'rgba(255, 179, 92, 0.55)';
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.stroke();
  }
  for (let y = 0; y < ROWS; y += 1) {
    for (let x = 0; x < COLS; x += 1) drawTile(x, y);
  }
}

function drawPanel() {
  const px = 790;
  roundRect(px, 150, 420, 560, 18);
  ctx.fillStyle = 'rgba(43, 30, 20, 0.92)';
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = '#6b4a2f';
  ctx.stroke();

  text('SCORE', px + 30, 190, 18, '#c9a06a');
  text(String(score), px + 30, 228, 52, '#ffe3c2', 'left', '800');
  text(`BEST ${Math.max(best, score)}`, px + 30, 268, 18, '#c9a06a');

  const mins = Math.floor(timeLeft / 60);
  const secs = Math.floor(timeLeft % 60);
  text('TIME', px + 240, 190, 18, '#c9a06a');
  text(`${mins}:${String(secs).padStart(2, '0')}`, px + 240, 228, 52, timeLeft < 15 ? '#ff9a9a' : '#ffe3c2', 'left', '800');

  // timer bar
  roundRect(px + 30, 300, 360, 14, 7);
  ctx.fillStyle = '#241811';
  ctx.fill();
  roundRect(px + 30, 300, Math.max(0, 360 * (timeLeft / ROUND_SECONDS)), 14, 7);
  ctx.fillStyle = timeLeft < 15 ? '#e05252' : '#ff8c42';
  ctx.fill();

  text('CURRENT WORD', px + 30, 348, 18, '#c9a06a');
  const word = pathWord().toUpperCase();
  text(word || '—', px + 30, 384, 38, word && WORDS.has(word.toLowerCase()) ? '#8fe388' : '#ffe3c2', 'left', '800');
  if (combo > 1) text(`COMBO ×${combo}`, px + 390, 384, 22, '#ffb35c', 'right', '800');

  text('FORGED WORDS', px + 30, 440, 18, '#c9a06a');
  const recent = forged.slice(-9).reverse();
  recent.forEach((f, i) => {
    text(f.word.toUpperCase(), px + 30, 474 + i * 26, 19, '#f5e3c8', 'left', '600');
    text(`+${f.points}`, px + 390, 474 + i * 26, 19, '#ffb35c', 'right', '700');
  });
  if (forged.length === 0) text('Nothing forged yet.', px + 30, 474, 19, '#8a6f4d', 'left', '600');
}

function drawHowTo(x, y, w) {
  const lines = [
    ['HOW TO PLAY', '#ffb35c', 24],
    ['Drag a path through neighbouring tiles (diagonals count),', '#f5e3c8', 19],
    ['or type letters. Enter forges the word, Esc clears it.', '#f5e3c8', 19],
    ['Words must be 3+ letters. Longer words score more,', '#f5e3c8', 19],
    ['and fast forging builds a combo multiplier.', '#f5e3c8', 19],
    ['', '#f5e3c8', 10],
    ['THE TWIST', '#ffb35c', 24],
    ['EMBER tiles triple the word that uses them.', '#ffe3c2', 19],
    ['FROST tiles punish short words: forge under 5 letters', '#d8f2ff', 19],
    ['through one and it freezes itself and its neighbours', '#d8f2ff', 19],
    ['for 10 seconds. Thaw frost with a 5+ letter word: +150.', '#d8f2ff', 19],
    ['', '#f5e3c8', 10],
    ['H = hint · R = restart · 120 seconds on the clock', '#c9a06a', 18],
  ];
  let cy = y;
  for (const [line, color, size] of lines) {
    if (line) text(line, x + w / 2, cy, size, color, 'center', size >= 24 ? '800' : '600');
    cy += size + 12;
  }
}

function draw() {
  const { s, ox, oy } = view();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = '#17100c';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.setTransform(s, 0, 0, s, ox, oy);

  // forge glow backdrop
  const glow = ctx.createRadialGradient(430, 430, 80, 430, 430, 620);
  glow.addColorStop(0, 'rgba(255, 140, 66, 0.16)');
  glow.addColorStop(1, 'rgba(255, 140, 66, 0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);

  text('LETTERFORGE', W / 2, 62, 58, '#ffb35c', 'center', '900');
  text('forge words · mind the frost', W / 2, 104, 21, '#c9a06a', 'center', '600');

  if (screen === SCREEN_TITLE) {
    drawBoard();
    roundRect(300, 200, 680, 490, 20);
    ctx.fillStyle = 'rgba(23, 16, 12, 0.94)';
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#ff8c42';
    ctx.stroke();
    drawHowTo(300, 248, 680);
    text('CLICK OR PRESS ENTER TO START', W / 2, 655, 26, '#ffe3c2', 'center', '800');
    return;
  }

  drawBoard();
  drawPanel();

  if (now < messageUntil && message) {
    roundRect(120, 730, 1040, 46, 12);
    ctx.fillStyle = 'rgba(43, 30, 20, 0.95)';
    ctx.fill();
    ctx.strokeStyle = '#6b4a2f';
    ctx.lineWidth = 2;
    ctx.stroke();
    text(message, W / 2, 753, 21, '#ffe3c2', 'center', '700');
  }

  if (screen === SCREEN_OVER) {
    roundRect(340, 230, 600, 380, 20);
    ctx.fillStyle = 'rgba(23, 16, 12, 0.95)';
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#ff8c42';
    ctx.stroke();
    text('THE FORGE COOLS', W / 2, 290, 40, '#ffb35c', 'center', '900');
    text(`Final score: ${score}`, W / 2, 350, 34, '#ffe3c2', 'center', '800');
    text(`Best: ${Math.max(best, score)} · Words forged: ${forged.length}`, W / 2, 396, 22, '#c9a06a', 'center', '600');
    const bestWord = forged.slice().sort((a, b) => b.points - a.points)[0];
    if (bestWord) {
      text(`Best word: ${bestWord.word.toUpperCase()} (+${bestWord.points})`, W / 2, 438, 22, '#f5e3c8', 'center', '600');
    }
    const top = forged.slice(-5).reverse().map((f) => f.word.toUpperCase()).join('  ·  ');
    if (top) text(top, W / 2, 486, 20, '#c9a06a', 'center', '600');
    text('PRESS R OR CLICK TO FORGE AGAIN', W / 2, 556, 24, '#ffe3c2', 'center', '800');
  }
}

// ---------- input ----------
function toLogical(ev) {
  const { s, ox, oy } = view();
  const rect = canvas.getBoundingClientRect();
  return { x: (ev.clientX - rect.left - ox) / s, y: (ev.clientY - rect.top - oy) / s };
}

canvas.addEventListener('pointerdown', (ev) => {
  const p = toLogical(ev);
  if (screen === SCREEN_TITLE) { startRound(); return; }
  if (screen === SCREEN_OVER) { startRound(); return; }
  const cell = cellAt(p.x, p.y);
  if (cell) {
    dragging = true;
    tryExtend(cell);
  }
});

canvas.addEventListener('pointermove', (ev) => {
  if (!dragging || screen !== SCREEN_PLAY) return;
  const p = toLogical(ev);
  const cell = cellAt(p.x, p.y);
  if (cell) tryExtend(cell);
});

canvas.addEventListener('pointerup', () => {
  if (dragging && screen === SCREEN_PLAY && path.length >= 3) forge();
  dragging = false;
});

window.addEventListener('keydown', (ev) => {
  if (screen === SCREEN_TITLE && (ev.key === 'Enter' || ev.key === ' ')) { startRound(); return; }
  if (screen === SCREEN_OVER && (ev.key === 'r' || ev.key === 'R' || ev.key === 'Enter')) { startRound(); return; }
  if (screen !== SCREEN_PLAY) return;
  if (ev.key === 'Enter') forge();
  else if (ev.key === 'Escape') path = [];
  else if (ev.key === 'Backspace') { path.pop(); ev.preventDefault(); }
  else if (ev.key === 'h' || ev.key === 'H') hint();
  else if (ev.key === 'r' || ev.key === 'R') startRound();
  else if (/^[a-zA-Z]$/.test(ev.key)) typeLetter(ev.key);
});

// ---------- screenshot staging ----------
function stageShot(name) {
  newGrid();
  if (name === 'play' || name === 'end') {
    screen = SCREEN_PLAY;
    // Let the solver play a few real forges so the frame is a genuine mid-game board.
    for (let i = 0; i < 5; i += 1) {
      const words = findWords(10).filter(
        (f) => !forged.some((g) => g.word === f.word) && f.word.length >= 4,
      );
      if (words.length === 0) break;
      path = words[0].cells.slice();
      now += 3;
      forge();
    }
    // Leave a fresh selection on the board for the play frame.
    const next = findWords(6).filter((f) => !forged.some((g) => g.word === f.word));
    if (next.length > 0) path = next[0].cells.slice(0, Math.min(4, next[0].cells.length));
    timeLeft = name === 'end' ? 0 : 47;
    if (name === 'end') {
      screen = SCREEN_OVER;
      best = score;
      path = [];
    }
  } else {
    screen = SCREEN_TITLE;
  }
}

// ---------- main loop ----------
let last = performance.now();
function frame(t) {
  const dt = Math.min(0.05, (t - last) / 1000);
  last = t;
  if (!shot) update(dt);
  draw();
  requestAnimationFrame(frame);
}

if (shot) {
  stageShot(shot);
} else {
  newGrid();
}
requestAnimationFrame(frame);
