// MiniMax tank algorithm.
//
// Pipeline per decision:
//   1. rebuild a coarse navigation grid from observation.map (cached per map)
//   2. trace every nearby bullet (with bounces) for the next HORIZON ticks
//   3. pick a target and solve a shot: lead-aimed direct ray, else a bank shot
//   4. score ~15 candidate actions by simulated danger, aim error, range, wall clearance
//   5. fire only when the resulting heading produces a clean, self-safe shot
//
// Everything is derived from the observation; no routes, walls or spawn points are hardcoded.

'use strict';

// ---------------------------------------------------------------- rules
const TICK = 1 / 30;
const TANK_R = 17;
const BULLET_R = 3;
const HIT_R = TANK_R + BULLET_R;
const MUZZLE = TANK_R + BULLET_R + 0.01;
const MOVE_STEP = 3;                    // 90 px/s
const TURN_STEP = (Math.PI * 1.6) / 30; // 9.6 degrees per tick
const BULLET_SPEED = 300;

// ---------------------------------------------------------------- tuning
const CELL = 8;
const GRID_MARGIN = TANK_R + 1;
const HORIZON = 16;        // ticks of bullet lookahead
const MAX_THREATS = 40;
const NEAR = 12;           // extra safety band around a hit
const NEAR2 = (HIT_R + NEAR) * (HIT_R + NEAR);
const SHOT_TICKS = 60;
const SELF_TICKS = 120;
const SWEEP_TICKS = 48;
const SWEEP_ANGLES = 24;
const IDEAL_CELLS = 22;    // preferred distance to the target, 176 px
const FIRE_MISS = 15;
const SAFE_SELF = 34;
const SAFE_SELF_LONG = 26;
const W_AIM = 3.2;
const W_RANGE = 3.5;
const W_WALL = 1.4;
const W_CLOSE = 2.6;
const W_STAB = 0.18;
const W_MOVE = 0.22;

// ---------------------------------------------------------------- state
let mapReady = false;
let arenaW = 960;
let arenaH = 640;
let rawCount = -1;
let rawObs = [];
let expObs = [];
let cols = 0;
let rows = 0;
let blocked = null;
let field = null;
let queue = null;
let fieldGoal = -1;
let fieldTick = -1000;
let lastTick = -1;
let hist = null;
let vel = null;
let targetId = null;
let sweep = null;
let lastAction = null;

const HIT = { t: 1, fx: false, fy: false };
const SBUF = new Float64Array(SELF_TICKS * 2);
const PBUF = new Float64Array(HORIZON * 3);
const TBUF = [];
const TW = [];
const TP = [];
const NEAR_ID = [];
const NEAR_D2 = [];
const DX8 = [1, -1, 0, 0, 1, 1, -1, -1];
const DY8 = [0, 0, 1, -1, 1, -1, 1, -1];
// Candidate actions: 3 moves x 5 turn kinds (none, right, left, exact aim, half aim).
const MOVES = [1, 0, -1];
const TURN_KINDS = 5;

function resetMatch() {
  hist = new Map();
  vel = new Map();
  targetId = null;
  sweep = null;
  lastAction = null;
  fieldGoal = -1;
  fieldTick = -1000;
}

// ---------------------------------------------------------------- map
function syncMap(map) {
  const list = map.obstacles || [];
  let same = mapReady && list.length === rawCount && map.width === arenaW && map.height === arenaH;
  if (same) {
    for (let i = 0; i < list.length; i++) {
      const o = list[i], r = rawObs[i];
      if (o.x !== r.x || o.y !== r.y || o.width !== r.w || o.height !== r.h) { same = false; break; }
    }
  }
  if (same) return;
  arenaW = map.width;
  arenaH = map.height;
  rawCount = list.length;
  rawObs = [];
  expObs = [];
  for (let i = 0; i < list.length; i++) {
    const o = list[i];
    rawObs.push({ x: o.x, y: o.y, w: o.width, h: o.height });
    expObs.push({ x: o.x - BULLET_R, y: o.y - BULLET_R, w: o.width + 2 * BULLET_R, h: o.height + 2 * BULLET_R });
  }
  buildGrid();
  fieldGoal = -1;
  fieldTick = -1000;
  mapReady = true;
}

function buildGrid() {
  cols = Math.ceil(arenaW / CELL);
  rows = Math.ceil(arenaH / CELL);
  blocked = new Uint8Array(cols * rows);
  field = new Uint16Array(cols * rows);
  queue = new Int32Array(cols * rows);
  const lo = Math.ceil(GRID_MARGIN / CELL - 0.5);
  const hiX = Math.floor((arenaW - GRID_MARGIN) / CELL - 0.5);
  const hiY = Math.floor((arenaH - GRID_MARGIN) / CELL - 0.5);
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      if (i < lo || j < lo || i > hiX || j > hiY) blocked[j * cols + i] = 1;
    }
  }
  for (let n = 0; n < rawObs.length; n++) {
    const o = rawObs[n];
    const i0 = Math.max(0, Math.floor((o.x - GRID_MARGIN) / CELL));
    const i1 = Math.min(cols - 1, Math.floor((o.x + o.w + GRID_MARGIN) / CELL));
    const j0 = Math.max(0, Math.floor((o.y - GRID_MARGIN) / CELL));
    const j1 = Math.min(rows - 1, Math.floor((o.y + o.h + GRID_MARGIN) / CELL));
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const cx = (i + 0.5) * CELL, cy = (j + 0.5) * CELL;
        const px = cx < o.x ? o.x : cx > o.x + o.w ? o.x + o.w : cx;
        const py = cy < o.y ? o.y : cy > o.y + o.h ? o.y + o.h : cy;
        const dx = cx - px, dy = cy - py;
        if (dx * dx + dy * dy < GRID_MARGIN * GRID_MARGIN) blocked[j * cols + i] = 1;
      }
    }
  }
}

function cellOf(x, y) {
  let i = Math.floor(x / CELL), j = Math.floor(y / CELL);
  if (i < 0) i = 0; else if (i >= cols) i = cols - 1;
  if (j < 0) j = 0; else if (j >= rows) j = rows - 1;
  return j * cols + i;
}

function nearestFree(c) {
  if (!blocked[c]) return c;
  const ci = c % cols, cj = (c - ci) / cols;
  for (let r = 1; r <= 8; r++) {
    let best = -1, bestD = 1e9;
    for (let dj = -r; dj <= r; dj++) {
      for (let di = -r; di <= r; di++) {
        if (Math.max(Math.abs(di), Math.abs(dj)) !== r) continue;
        const ni = ci + di, nj = cj + dj;
        if (ni < 0 || nj < 0 || ni >= cols || nj >= rows) continue;
        const n = nj * cols + ni;
        if (blocked[n]) continue;
        const d = di * di + dj * dj;
        if (d < bestD) { bestD = d; best = n; }
      }
    }
    if (best >= 0) return best;
  }
  return -1;
}

// Breadth-first distance field (in cells) toward a goal point.
function buildField(gx, gy) {
  field.fill(65535);
  const start = nearestFree(cellOf(gx, gy));
  if (start < 0) return;
  let head = 0, tail = 0;
  field[start] = 0;
  queue[tail++] = start;
  while (head < tail) {
    const c = queue[head++];
    const d = field[c] + 1;
    const ci = c % cols, cj = (c - ci) / cols;
    for (let k = 0; k < 8; k++) {
      const ni = ci + DX8[k], nj = cj + DY8[k];
      if (ni < 0 || nj < 0 || ni >= cols || nj >= rows) continue;
      const n = nj * cols + ni;
      if (blocked[n] || field[n] <= d) continue;
      if (k >= 4 && (blocked[cj * cols + ni] || blocked[nj * cols + ci])) continue;
      field[n] = d;
      queue[tail++] = n;
    }
  }
}

function fieldAt(x, y) {
  const c = cellOf(x, y);
  let v = field[c];
  if (v !== 65535) return v;
  const ci = c % cols, cj = (c - ci) / cols;
  for (let dj = -1; dj <= 1; dj++) {
    for (let di = -1; di <= 1; di++) {
      const ni = ci + di, nj = cj + dj;
      if (ni < 0 || nj < 0 || ni >= cols || nj >= rows) continue;
      const f = field[nj * cols + ni];
      if (f < v) v = f;
    }
  }
  return v;
}

function gradientAngle(x, y, tx, ty) {
  let c = cellOf(x, y);
  let best = field[c];
  if (best === 65535) c = nearestFree(c);
  if (c < 0) return Math.atan2(ty - y, tx - x);
  const ci = c % cols, cj = (c - ci) / cols;
  best = field[c];
  let bx = -1, by = -1;
  for (let k = 0; k < 8; k++) {
    const ni = ci + DX8[k], nj = cj + DY8[k];
    if (ni < 0 || nj < 0 || ni >= cols || nj >= rows) continue;
    const n = nj * cols + ni;
    if (blocked[n]) continue;
    if (k >= 4 && (blocked[cj * cols + ni] || blocked[nj * cols + ci])) continue;
    if (field[n] < best) { best = field[n]; bx = ni; by = nj; }
  }
  if (bx < 0) return Math.atan2(ty - y, tx - x);
  return Math.atan2((by + 0.5) * CELL - y, (bx + 0.5) * CELL - x);
}

// ---------------------------------------------------------------- rays
// Mirrors the engine: earliest hit of a moving point against arena bounds and
// bullet-radius-expanded obstacles. out.t is the travelled fraction of (dx, dy).
function rayHit(px, py, dx, dy, out) {
  let first = 1, fx = false, fy = false;
  if (dx > 0) {
    const t = (arenaW - BULLET_R - px) / dx;
    if (t < first) { first = t < 0 ? 0 : t; fx = true; fy = false; }
  } else if (dx < 0) {
    const t = (BULLET_R - px) / dx;
    if (t < first) { first = t < 0 ? 0 : t; fx = true; fy = false; }
  }
  if (dy > 0) {
    const t = (arenaH - BULLET_R - py) / dy;
    if (t < first) { first = t < 0 ? 0 : t; fy = true; fx = false; }
  } else if (dy < 0) {
    const t = (BULLET_R - py) / dy;
    if (t < first) { first = t < 0 ? 0 : t; fy = true; fx = false; }
  }
  for (let i = 0; i < expObs.length; i++) {
    const o = expObs[i];
    let tx1, tx2, ty1, ty2;
    if (dx === 0) {
      if (px < o.x || px > o.x + o.w) continue;
      tx1 = -1e18; tx2 = 1e18;
    } else {
      tx1 = (o.x - px) / dx; tx2 = (o.x + o.w - px) / dx;
    }
    if (dy === 0) {
      if (py < o.y || py > o.y + o.h) continue;
      ty1 = -1e18; ty2 = 1e18;
    } else {
      ty1 = (o.y - py) / dy; ty2 = (o.y + o.h - py) / dy;
    }
    const tx = tx1 < tx2 ? tx1 : tx2;
    const ty = ty1 < ty2 ? ty1 : ty2;
    const ex = tx1 > tx2 ? tx1 : tx2;
    const ey = ty1 > ty2 ? ty1 : ty2;
    const entry = tx > ty ? tx : ty;
    const exit = ex < ey ? ex : ey;
    if (entry < -1e-9 || entry > exit || entry > first || exit < 0) continue;
    first = entry < 0 ? 0 : entry;
    fx = tx >= ty - 1e-9;
    fy = ty >= tx - 1e-9;
  }
  out.t = first; out.fx = fx; out.fy = fy;
}

// Bullet position after each of the next n ticks, bounces included.
function traceBullet(bx, by, bvx, bvy, n, out) {
  let x = bx, y = by, vx = bvx * TICK, vy = bvy * TICK;
  for (let i = 0; i < n; i++) {
    let time = 1, guard = 0;
    while (time > 1e-6 && guard < 4) {
      const dx = vx * time, dy = vy * time;
      rayHit(x, y, dx, dy, HIT);
      x += dx * HIT.t;
      y += dy * HIT.t;
      if (!HIT.fx && !HIT.fy) break;
      if (HIT.fx) vx = -vx;
      if (HIT.fy) vy = -vy;
      time *= 1 - HIT.t;
      x += vx > 0 ? 1e-6 : -1e-6;
      y += vy > 0 ? 1e-6 : -1e-6;
      guard++;
    }
    out[i * 2] = x;
    out[i * 2 + 1] = y;
  }
}

function losClear(ax, ay, bx, by) {
  rayHit(ax, ay, bx - ax, by - ay, HIT);
  return HIT.t >= 1 - 1e-9;
}

function muzzleOpen(x, y, angle) {
  const mx = x + Math.cos(angle) * MUZZLE, my = y + Math.sin(angle) * MUZZLE;
  if (mx < BULLET_R || my < BULLET_R || mx > arenaW - BULLET_R || my > arenaH - BULLET_R) return false;
  rayHit(x, y, mx - x, my - y, HIT);
  return HIT.t >= 1 - 1e-9;
}

// ---------------------------------------------------------------- body
function canOccupy(x, y, enemies) {
  if (x < TANK_R || y < TANK_R || x > arenaW - TANK_R || y > arenaH - TANK_R) return false;
  for (let i = 0; i < rawObs.length; i++) {
    const o = rawObs[i];
    const px = x < o.x ? o.x : x > o.x + o.w ? o.x + o.w : x;
    const py = y < o.y ? o.y : y > o.y + o.h ? o.y + o.h : y;
    const dx = x - px, dy = y - py;
    if (dx * dx + dy * dy < TANK_R * TANK_R) return false;
  }
  for (let i = 0; i < enemies.length; i++) {
    const e = enemies[i];
    const dx = x - e.x, dy = y - e.y;
    if (dx * dx + dy * dy < 4 * TANK_R * TANK_R) return false;
  }
  return true;
}

function simulatePose(x, y, angle, move, turn, amount, enemies) {
  const step = TURN_STEP * amount * turn;
  let px = x, py = y, a = angle;
  for (let i = 0; i < HORIZON; i++) {
    if (step !== 0) {
      a += step;
      if (a > Math.PI) a -= 2 * Math.PI;
      else if (a < -Math.PI) a += 2 * Math.PI;
    }
    if (move !== 0) {
      const nx = px + Math.cos(a) * MOVE_STEP * move;
      const ny = py + Math.sin(a) * MOVE_STEP * move;
      if (canOccupy(nx, ny, enemies)) { px = nx; py = ny; }
    }
    PBUF[i * 3] = px;
    PBUF[i * 3 + 1] = py;
    PBUF[i * 3 + 2] = a;
  }
}

function wallClearance(x, y) {
  let best = x < arenaW - x ? x : arenaW - x;
  const by = y < arenaH - y ? y : arenaH - y;
  if (by < best) best = by;
  for (let i = 0; i < rawObs.length; i++) {
    const o = rawObs[i];
    const px = x < o.x ? o.x : x > o.x + o.w ? o.x + o.w : x;
    const py = y < o.y ? o.y : y > o.y + o.h ? o.y + o.h : y;
    const dx = x - px, dy = y - py;
    const d = Math.sqrt(dx * dx + dy * dy);
    if (d < best) best = d;
  }
  return best - TANK_R;
}

function wrap(a) {
  while (a > Math.PI) a -= 2 * Math.PI;
  while (a < -Math.PI) a += 2 * Math.PI;
  return a;
}

// ---------------------------------------------------------------- memory
function remember(obs) {
  const list = obs.enemies;
  for (let i = 0; i < list.length; i++) {
    const e = list[i];
    const p = hist.get(e.id);
    if (p && obs.tick > p.tick && obs.tick - p.tick <= 4) {
      const dt = (obs.tick - p.tick) * TICK;
      let vx = (e.x - p.x) / dt, vy = (e.y - p.y) / dt;
      const sp = Math.sqrt(vx * vx + vy * vy);
      if (sp > 95) { vx *= 95 / sp; vy *= 95 / sp; }
      const old = vel.get(e.id);
      if (old) { vx = vx * 0.6 + old.vx * 0.4; vy = vy * 0.6 + old.vy * 0.4; }
      vel.set(e.id, { vx, vy });
    } else if (!p || obs.tick - p.tick > 4) {
      if (!vel.has(e.id)) vel.set(e.id, { vx: 0, vy: 0 });
    }
    hist.set(e.id, { x: e.x, y: e.y, tick: obs.tick });
  }
  if (hist.size !== list.length) {
    for (const key of Array.from(hist.keys())) {
      let alive = false;
      for (let i = 0; i < list.length; i++) if (list[i].id === key) { alive = true; break; }
      if (!alive) { hist.delete(key); vel.delete(key); }
    }
  }
}

function speedOf(id) {
  const v = vel.get(id);
  return v ? v : { vx: 0, vy: 0 };
}

// ---------------------------------------------------------------- threats
function buildThreats(obs) {
  const me = obs.self;
  const bullets = obs.bullets;
  const reach = BULLET_SPEED * TICK * HORIZON + 70;
  const reach2 = reach * reach;
  // Keep the nearest bullets first so a crowded arena never hides the one that matters.
  let near = 0;
  for (let i = 0; i < bullets.length; i++) {
    const b = bullets[i];
    const dx = b.x - me.x, dy = b.y - me.y;
    const d2 = dx * dx + dy * dy;
    if (d2 > reach2) continue;
    NEAR_ID[near] = i;
    NEAR_D2[near] = d2;
    near++;
  }
  for (let i = 1; i < near; i++) {
    const id = NEAR_ID[i], d2 = NEAR_D2[i];
    let j = i - 1;
    while (j >= 0 && NEAR_D2[j] > d2) { NEAR_ID[j + 1] = NEAR_ID[j]; NEAR_D2[j + 1] = NEAR_D2[j]; j--; }
    NEAR_ID[j + 1] = id; NEAR_D2[j + 1] = d2;
  }
  const take = near < MAX_THREATS ? near : MAX_THREATS;
  let n = 0;
  for (let i = 0; i < take; i++) {
    const b = bullets[NEAR_ID[i]];
    if (!TBUF[n]) TBUF[n] = new Float64Array(HORIZON * 2);
    traceBullet(b.x, b.y, b.vx, b.vy, HORIZON, TBUF[n]);
    TP[n] = TBUF[n];
    TW[n] = 1;
    n++;
  }
  // Hypothetical enemy shots: along their barrel, and aimed at where we stand now.
  const enemies = obs.enemies;
  for (let i = 0; i < enemies.length && n < MAX_THREATS + 6; i++) {
    const e = enemies[i];
    const ang = [e.angle];
    if (losClear(e.x, e.y, me.x, me.y)) ang.push(Math.atan2(me.y - e.y, me.x - e.x));
    for (let k = 0; k < ang.length && n < MAX_THREATS + 6; k++) {
      const mx = e.x + Math.cos(ang[k]) * MUZZLE, my = e.y + Math.sin(ang[k]) * MUZZLE;
      if (!TBUF[n]) TBUF[n] = new Float64Array(HORIZON * 2);
      traceBullet(mx, my, Math.cos(ang[k]) * BULLET_SPEED, Math.sin(ang[k]) * BULLET_SPEED, HORIZON, TBUF[n]);
      TP[n] = TBUF[n];
      TW[n] = k === 0 ? 0.5 : 0.35;
      n++;
    }
  }
  return n;
}

// ---------------------------------------------------------------- shots
// Closest approach of my own shot to the target, and closest inbound approach to me.
function evalShot(sx, sy, angle, e, ev, n, res) {
  const ca = Math.cos(angle), sa = Math.sin(angle);
  traceBullet(sx + ca * MUZZLE, sy + sa * MUZZLE, ca * BULLET_SPEED, sa * BULLET_SPEED, n, SBUF);
  let selfMin = 1e9, miss = 1e9, prev = 1e9;
  for (let i = 0; i < n; i++) {
    const px = SBUF[i * 2], py = SBUF[i * 2 + 1];
    const dsx = px - sx, dsy = py - sy;
    const ds = Math.sqrt(dsx * dsx + dsy * dsy);
    // Only an inbound leg can hurt me; the outgoing leg starts at the muzzle.
    if (i > 0 && ds < prev && ds < selfMin) selfMin = ds;
    prev = ds;
    const tt = (i + 1) * TICK;
    const dx = px - (e.x + ev.vx * tt), dy = py - (e.y + ev.vy * tt);
    const d = Math.sqrt(dx * dx + dy * dy);
    if (d < miss) miss = d;
  }
  res.miss = miss; res.selfMin = selfMin;
}

const SHOT = { miss: 0, selfMin: 0 };

// Longer look at my own shot: does it come back at me while I am still nearby?
function selfRisk(sx, sy, angle) {
  const ca = Math.cos(angle), sa = Math.sin(angle);
  traceBullet(sx + ca * MUZZLE, sy + sa * MUZZLE, ca * BULLET_SPEED, sa * BULLET_SPEED, SELF_TICKS, SBUF);
  let best = 1e9, prev = 1e9;
  for (let i = 0; i < SELF_TICKS; i++) {
    const dx = SBUF[i * 2] - sx, dy = SBUF[i * 2 + 1] - sy;
    const d = Math.sqrt(dx * dx + dy * dy);
    if (i > 0 && d < prev && d < best) best = d;
    prev = d;
  }
  return best;
}

function leadAngle(me, e, ev) {
  let ax = e.x, ay = e.y;
  for (let k = 0; k < 3; k++) {
    const d = Math.sqrt((ax - me.x) * (ax - me.x) + (ay - me.y) * (ay - me.y));
    const t = d / BULLET_SPEED;
    ax = e.x + ev.vx * t;
    ay = e.y + ev.vy * t;
  }
  return Math.atan2(ay - me.y, ax - me.x);
}

function planShot(obs, e, ev) {
  const me = obs.self;
  const direct = leadAngle(me, e, ev);
  evalShot(me.x, me.y, direct, e, ev, SHOT_TICKS, SHOT);
  if (SHOT.miss < FIRE_MISS && SHOT.selfMin > SAFE_SELF && muzzleOpen(me.x, me.y, direct)) {
    return { angle: direct, good: true };
  }
  if (!sweep || obs.tick - sweep.tick >= 3 || sweep.id !== e.id) {
    let bestAngle = 0, bestMiss = 1e9;
    const base = Math.atan2(e.y - me.y, e.x - me.x);
    for (let i = 0; i < SWEEP_ANGLES; i++) {
      const a = base - Math.PI + (i + 0.5) * (2 * Math.PI / SWEEP_ANGLES);
      if (!muzzleOpen(me.x, me.y, a)) continue;
      evalShot(me.x, me.y, a, e, ev, SWEEP_TICKS, SHOT);
      if (SHOT.selfMin <= SAFE_SELF) continue;
      if (SHOT.miss < bestMiss) { bestMiss = SHOT.miss; bestAngle = a; }
    }
    sweep = { tick: obs.tick, id: e.id, angle: bestAngle, miss: bestMiss };
  }
  if (sweep.miss < FIRE_MISS) return { angle: sweep.angle, good: true };
  return { angle: direct, good: false };
}

// ---------------------------------------------------------------- target
function pickTarget(obs) {
  const me = obs.self;
  const list = obs.enemies;
  if (list.length === 0) return null;
  let best = null, bestScore = -1e9;
  for (let i = 0; i < list.length; i++) {
    const e = list[i];
    const dx = e.x - me.x, dy = e.y - me.y;
    const d = Math.sqrt(dx * dx + dy * dy);
    let s = -d / 400;
    if (e.hp <= 1) s += 0.45; else if (e.hp <= 2) s += 0.2;
    if (losClear(me.x, me.y, e.x, e.y)) s += 0.3;
    if (e.id === targetId) s += 0.25;
    if (s > bestScore) { bestScore = s; best = e; }
  }
  return best;
}

// ---------------------------------------------------------------- decision
function plan(obs) {
  const me = obs.self;
  if (lastTick >= 0 && obs.tick < lastTick) resetMatch();
  if (!hist) resetMatch();
  lastTick = obs.tick;
  syncMap(obs.map);
  remember(obs);

  const nThreats = buildThreats(obs);
  const target = pickTarget(obs);
  if (!target) return safestPose(me, obs.enemies, nThreats);
  targetId = target.id;
  const ev = speedOf(target.id);

  if (fieldGoal < 0 || obs.tick - fieldTick >= 5 || fieldTick > obs.tick) {
    buildField(target.x, target.y);
    fieldGoal = cellOf(target.x, target.y);
    fieldTick = obs.tick;
  }

  const shot = planShot(obs, target, ev);
  const want = shot.good ? shot.angle : gradientAngle(me.x, me.y, target.x, target.y);
  const aimErr = wrap(want - me.angle);
  const aimDir = aimErr > 0 ? 1 : -1;
  const aimAmt = Math.abs(aimErr) / TURN_STEP;
  const hpScale = me.hp <= 1 ? 1.35 : me.hp === 2 ? 1.1 : 1;

  let bestScore = -1e18, bestMove = 0, bestTurn = 0, bestAmount = 0, bestAngle = me.angle;
  for (let mi = 0; mi < MOVES.length; mi++) {
    const m = MOVES[mi];
    for (let ki = 0; ki < TURN_KINDS; ki++) {
      let turn = 0, amount = 1;
      if (ki === 1) turn = 1;
      else if (ki === 2) turn = -1;
      else if (ki === 3) { turn = aimDir; amount = aimAmt > 1 ? 1 : aimAmt; }
      else if (ki === 4) { turn = aimDir; amount = 0.5; }
      if (ki >= 3 && amount < 0.02) { turn = 0; amount = 0; }

      simulatePose(me.x, me.y, me.angle, m, turn, amount, obs.enemies);

      let hard = 0, near = 0;
      for (let k = 0; k < nThreats; k++) {
        const w = TW[k], pts = TP[k];
        for (let t = 0; t < HORIZON; t++) {
          const dx = PBUF[t * 3] - pts[t * 2], dy = PBUF[t * 3 + 1] - pts[t * 2 + 1];
          const d2 = dx * dx + dy * dy;
          if (d2 >= NEAR2) continue;
          const c = Math.sqrt(d2) - HIT_R;
          const decay = 1 / (1 + t * 0.28);
          if (c < 0) hard += w * (900 - 30 * c) * decay;
          else {
            const v = w * 260 * (1 - c / NEAR) * decay;
            if (v > near) near = v;
          }
        }
      }

      const ex = PBUF[(HORIZON - 1) * 3], ey = PBUF[(HORIZON - 1) * 3 + 1];
      const err = Math.abs(wrap(want - PBUF[2]));
      const f1 = fieldAt(ex, ey);
      const rangeCells = f1 === 65535 ? 80 : f1;
      const dx = ex - target.x, dy = ey - target.y;
      const dist = Math.sqrt(dx * dx + dy * dy);
      const clear = wallClearance(ex, ey);

      let score = -(hard + near) * hpScale;
      score -= W_AIM * (err > 1.57 ? 1.57 : err) * (shot.good ? 1.2 : 0.8);
      score -= W_RANGE * Math.abs(rangeCells - IDEAL_CELLS) / IDEAL_CELLS;
      if (clear < 10) score -= W_WALL * (10 - clear) / 10;
      if (dist < 110) score -= W_CLOSE * (110 - dist) / 110;
      if (lastAction && lastAction.m === m && lastAction.t === turn && Math.abs(lastAction.a - amount) < 0.01) score += W_STAB;
      if (m !== 0) score += W_MOVE;

      if (score > bestScore) {
        bestScore = score; bestMove = m; bestTurn = turn; bestAmount = amount; bestAngle = PBUF[2];
      }
    }
  }

  let fire = false;
  if (me.cooldown <= 0 && muzzleOpen(me.x, me.y, bestAngle)) {
    evalShot(me.x, me.y, bestAngle, target, ev, SHOT_TICKS, SHOT);
    if (SHOT.miss < FIRE_MISS && SHOT.selfMin > SAFE_SELF && selfRisk(me.x, me.y, bestAngle) > SAFE_SELF_LONG) fire = true;
  }

  const action = {
    move: bestMove > 0 ? 'forward' : bestMove < 0 ? 'backward' : 'stop',
    turn: bestTurn === 0 ? 'none' : bestTurn > 0 ? 'right' : 'left',
    fire,
  };
  if (bestTurn !== 0) action.turnAmount = bestAmount >= 0 && bestAmount <= 1 ? bestAmount : 1;
  lastAction = { m: bestMove, t: bestTurn, a: bestAmount };
  return action;
}

function safestPose(me, enemies, nThreats) {
  let bestScore = -1e18, bestMove = 0, bestTurn = 0, bestAmount = 0;
  for (let mi = 0; mi < MOVES.length; mi++) {
    const m = MOVES[mi];
    for (let ki = 0; ki < 3; ki++) {
      const turn = ki === 0 ? 0 : ki === 1 ? 1 : -1;
      simulatePose(me.x, me.y, me.angle, m, turn, 1, enemies);
      let hard = 0, near = 0;
      for (let k = 0; k < nThreats; k++) {
        const w = TW[k], pts = TP[k];
        for (let t = 0; t < HORIZON; t++) {
          const dx = PBUF[t * 3] - pts[t * 2], dy = PBUF[t * 3 + 1] - pts[t * 2 + 1];
          const d2 = dx * dx + dy * dy;
          if (d2 >= NEAR2) continue;
          const c = Math.sqrt(d2) - HIT_R;
          const decay = 1 / (1 + t * 0.28);
          if (c < 0) hard += w * (900 - 30 * c) * decay;
          else { const v = w * 260 * (1 - c / NEAR) * decay; if (v > near) near = v; }
        }
      }
      const clear = wallClearance(PBUF[(HORIZON - 1) * 3], PBUF[(HORIZON - 1) * 3 + 1]);
      let score = -(hard + near);
      if (clear < 10) score -= W_WALL * (10 - clear) / 10;
      if (score > bestScore) { bestScore = score; bestMove = m; bestTurn = turn; bestAmount = 1; }
    }
  }
  lastAction = { m: bestMove, t: bestTurn, a: bestAmount };
  const action = {
    move: bestMove > 0 ? 'forward' : bestMove < 0 ? 'backward' : 'stop',
    turn: bestTurn === 0 ? 'none' : bestTurn > 0 ? 'right' : 'left',
    fire: false,
  };
  if (bestTurn !== 0) action.turnAmount = bestAmount >= 0 && bestAmount <= 1 ? bestAmount : 1;
  return action;
}

function decide(observation) {
  try {
    if (!observation || !observation.self || !observation.map) {
      return { move: 'stop', turn: 'none', fire: false };
    }
    return plan(observation);
  } catch (error) {
    return { move: 'stop', turn: 'none', fire: false };
  }
}
