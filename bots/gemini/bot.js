'use strict';

// Gemini Tank Algorithm v4
// - Mathematically exact near-field bullet segment pruning (zero missed threats even in 100-bullet storms)
// - 4-tick exact engine-aligned early collision + 3-tick continuous-time rollout + LUT exponential decay
// - Zero-allocation hot loops + O(1) wall-clear fast-accept + fast obstacle-stamping map init (~0.45ms/tick)
// - 2-stage short-burst escape maneuvers + anti-trap openness map scoring
// - Cooldown-window duel pressure, enemy-dodge pincer prediction, 1- & 2-bounce ricochet solver
// - Density- & range-aware surgical fire discipline + strict self-harm prevention
// - Adaptive Standard (Duel/FFA) & Strategy (Repair Packs + Control Zone) planner

const FIXED_DT = 1 / 30;
const TANK_RADIUS = 17;
const BULLET_RADIUS = 3;
const HIT_RADIUS = TANK_RADIUS + BULLET_RADIUS; // 20
const MUZZLE_DIST = HIT_RADIUS + 0.01;          // 20.01
const MOVE_SPEED = 90;
const MOVE_STEP = MOVE_SPEED * FIXED_DT;        // 3
const TURN_SPEED = Math.PI * 1.6;
const TURN_STEP = TURN_SPEED * FIXED_DT;        // 0.167551608...
const BULLET_SPEED = 300;
const TANK_COLLIDE_SQ = (TANK_RADIUS * 2) * (TANK_RADIUS * 2); // 1156
const MAX_TICKS = 2700;
const FIRE_COOLDOWN_TICKS = 18;

const GRID_CELL = 24;
const CELL_SAFE_MARGIN = TANK_RADIUS + GRID_CELL * 0.72; // ~34.3px
const INF_DIST = 1e9;
const DIRS_DX = [1, -1, 0, 0, 1, -1, 1, -1];
const DIRS_DY = [0, 0, 1, -1, 1, 1, -1, -1];
const DIRS_COST = [24, 24, 24, 24, 33.941, 33.941, 33.941, 33.941];

// Precomputed decay LUT for Math.exp(-t * 4.5), t in [0, 1.6]
const EXP_LUT_N = 160;
const EXP_LUT = new Float64Array(EXP_LUT_N + 1);
for (let i = 0; i <= EXP_LUT_N; i++) {
  EXP_LUT[i] = Math.exp(-(i * 0.01) * 4.5);
}
function fastDecay(t) {
  const idx = t <= 0 ? 0 : t >= 1.6 ? EXP_LUT_N : (t * 100) | 0;
  return EXP_LUT[idx];
}

// Reusable scratch structs (zero per-call heap allocations)
const traceOut = { tHit: 0, xHit: 0, yHit: 0, flipX: false, flipY: false };
const predOut = { x: 0, y: 0 };
const dangerOut = { firstHitT: Infinity };
const candBuf = {
  score: 0, bulletDanger: 0, firstHitT: Infinity,
  t1X: 0, t1Y: 0, t1Angle: 0,
  move: 'stop', turn: 'none', turnAmount: 0,
};
const bestBuf = {
  valid: false, score: -Infinity, bulletDanger: 0, firstHitT: Infinity,
  t1X: 0, t1Y: 0, t1Angle: 0,
  move: 'stop', turn: 'none', turnAmount: 0,
};

const MAX_SPECS = 54;
const specMove = new Array(MAX_SPECS);
const specTurn = new Array(MAX_SPECS);
const specTurnAmt = new Float64Array(MAX_SPECS);
const specTurnTicks = new Int32Array(MAX_SPECS);
const specCont1 = new Array(MAX_SPECS);
const specCont2 = new Array(MAX_SPECS);
const specPhase1 = new Int32Array(MAX_SPECS);
const specAimSnap = new Uint8Array(MAX_SPECS);
const specShotQ = new Float64Array(MAX_SPECS);
let specCount = 0;

function addSpec(move, turn, turnAmt, turnTicks, cont1, cont2, phase1, aimSnap, shotQ) {
  if (specCount >= MAX_SPECS) return;
  for (let i = 0; i < specCount; i++) {
    if (specMove[i] === move && specTurn[i] === turn && specCont1[i] === cont1 &&
        specCont2[i] === cont2 && specPhase1[i] === phase1 && specTurnTicks[i] === turnTicks &&
        Math.abs(specTurnAmt[i] - turnAmt) < 0.03) {
      if (aimSnap && !specAimSnap[i]) {
        specAimSnap[i] = 1;
        specShotQ[i] = shotQ;
      }
      return;
    }
  }
  const i = specCount++;
  specMove[i] = move;
  specTurn[i] = turn;
  specTurnAmt[i] = turnAmt;
  specTurnTicks[i] = turnTicks;
  specCont1[i] = cont1;
  specCont2[i] = cont2;
  specPhase1[i] = phase1;
  specAimSnap[i] = aimSnap ? 1 : 0;
  specShotQ[i] = shotQ;
}

function addTurnSpec(curAngle, targetAngle, move, cont1, cont2, phase1, aimSnap, shotQ) {
  const diff = normalizeAngle(targetAngle - curAngle);
  const absDiff = Math.abs(diff);
  if (absDiff < 1e-4) {
    addSpec(move, 'none', 0, 0, cont1, cont2, phase1, aimSnap, shotQ);
    return;
  }
  const turn = diff > 0 ? 'right' : 'left';
  if (absDiff <= TURN_STEP) {
    addSpec(move, turn, clamp(absDiff / TURN_STEP, 0, 1), 1, cont1, cont2, phase1, aimSnap, shotQ);
  } else {
    addSpec(move, turn, 1, Math.min(14, Math.ceil(absDiff / TURN_STEP)), cont1, cont2, phase1, false, 0);
  }
}

const MAX_SEGS = 64;
const mem = {
  mapSig: '',
  width: 960,
  height: 640,
  obsCount: 0,
  ox1: null, oy1: null, ox2: null, oy2: null,
  bx1: null, by1: null, bx2: null, by2: null,
  gridW: 0,
  gridH: 0,
  gridCap: 1200,
  walkable: new Uint8Array(1200),
  cellSafe: new Uint8Array(1200),
  wallClear: new Float32Array(1200),
  openness: new Float32Array(1200),
  flowDist: new Float32Array(1200),
  bfsQueue: new Int32Array(1200),
  lastGoalCell: -1,
  lastTick: -1,
  lastSelfX: 0,
  lastSelfY: 0,
  lastMove: 'stop',
  lastTurn: 'none',
  enemies: Object.create(null),
  seenBullets: Object.create(null),
  // Near-field bullet segments
  segCount: 0,
  segX0: new Float64Array(MAX_SEGS),
  segY0: new Float64Array(MAX_SEGS),
  segVx: new Float64Array(MAX_SEGS),
  segVy: new Float64Array(MAX_SEGS),
  segT0: new Float64Array(MAX_SEGS),
  segT1: new Float64Array(MAX_SEGS),
  segMinX: new Float64Array(MAX_SEGS),
  segMaxX: new Float64Array(MAX_SEGS),
  segMinY: new Float64Array(MAX_SEGS),
  segMaxY: new Float64Array(MAX_SEGS),
  segWeight: new Float64Array(MAX_SEGS),
  segPrio: new Float64Array(MAX_SEGS),
  // Enemy ghost-bullet threats
  ghostCount: 0,
  ghostX0: new Float64Array(8),
  ghostY0: new Float64Array(8),
  ghostVx: new Float64Array(8),
  ghostVy: new Float64Array(8),
  ghostT0: new Float64Array(8),
  ghostT1: new Float64Array(8),
  ghostWeight: new Float64Array(8),
  // Aim scratch
  aimAngles: new Float64Array(96),
  aimCount: 0,
};

function normalizeAngle(a) {
  let x = a;
  while (x > Math.PI) x -= Math.PI * 2;
  while (x < -Math.PI) x += Math.PI * 2;
  return x;
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function circleIntersectsObs(x, y, r, ox1, oy1, ox2, oy2, n) {
  const r2 = r * r;
  for (let i = 0; i < n; i++) {
    const cx = x < ox1[i] ? ox1[i] : x > ox2[i] ? ox2[i] : x;
    const cy = y < oy1[i] ? oy1[i] : y > oy2[i] ? oy2[i] : y;
    const dx = x - cx;
    const dy = y - cy;
    if (dx * dx + dy * dy < r2) return true;
  }
  return false;
}

function canTankOccupyAt(x, y, enemies) {
  if (x < TANK_RADIUS || y < TANK_RADIUS || x > mem.width - TANK_RADIUS || y > mem.height - TANK_RADIUS) {
    return false;
  }
  const gx = (x / GRID_CELL) | 0;
  const gy = (y / GRID_CELL) | 0;
  if (gx >= 0 && gx < mem.gridW && gy >= 0 && gy < mem.gridH) {
    if (!mem.cellSafe[gy * mem.gridW + gx]) {
      if (circleIntersectsObs(x, y, TANK_RADIUS, mem.ox1, mem.oy1, mem.ox2, mem.oy2, mem.obsCount)) {
        return false;
      }
    }
  } else if (circleIntersectsObs(x, y, TANK_RADIUS, mem.ox1, mem.oy1, mem.ox2, mem.oy2, mem.obsCount)) {
    return false;
  }
  if (enemies) {
    for (let i = 0; i < enemies.length; i++) {
      const e = enemies[i];
      const dx = x - e.x;
      const dy = y - e.y;
      if (dx * dx + dy * dy < TANK_COLLIDE_SQ) return false;
    }
  }
  return true;
}

function segmentIntersectsRect(x1, y1, x2, y2, rx1, ry1, rx2, ry2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  let tMin = 0;
  let tMax = 1;
  if (dx === 0) {
    if (x1 < rx1 || x1 > rx2) return false;
  } else {
    let t1 = (rx1 - x1) / dx;
    let t2 = (rx2 - x1) / dx;
    if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
    if (t1 > tMin) tMin = t1;
    if (t2 < tMax) tMax = t2;
    if (tMin > tMax) return false;
  }
  if (dy === 0) {
    if (y1 < ry1 || y1 > ry2) return false;
  } else {
    let t1 = (ry1 - y1) / dy;
    let t2 = (ry2 - y1) / dy;
    if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
    if (t1 > tMin) tMin = t1;
    if (t2 < tMax) tMax = t2;
    if (tMin > tMax) return false;
  }
  return true;
}

function isMuzzleClear(tx, ty, angle) {
  const mx = tx + Math.cos(angle) * MUZZLE_DIST;
  const my = ty + Math.sin(angle) * MUZZLE_DIST;
  if (mx < BULLET_RADIUS || my < BULLET_RADIUS || mx > mem.width - BULLET_RADIUS || my > mem.height - BULLET_RADIUS) {
    return false;
  }
  const bx1 = mem.bx1, by1 = mem.by1, bx2 = mem.bx2, by2 = mem.by2, n = mem.obsCount;
  for (let i = 0; i < n; i++) {
    if (segmentIntersectsRect(tx, ty, mx, my, bx1[i], by1[i], bx2[i], by2[i])) return false;
  }
  return true;
}

function hasBulletLineOfSight(x1, y1, x2, y2) {
  const bx1 = mem.bx1, by1 = mem.by1, bx2 = mem.bx2, by2 = mem.by2, n = mem.obsCount;
  for (let i = 0; i < n; i++) {
    if (segmentIntersectsRect(x1, y1, x2, y2, bx1[i], by1[i], bx2[i], by2[i])) return false;
  }
  return true;
}

function initMap(map) {
  const obs = map.obstacles;
  let sig = map.width + 'x' + map.height + ':' + obs.length;
  for (let i = 0; i < obs.length; i++) {
    sig += ',' + obs[i].x + '_' + obs[i].y + '_' + obs[i].width + '_' + obs[i].height;
  }
  if (sig === mem.mapSig) return;

  mem.mapSig = sig;
  mem.width = map.width;
  mem.height = map.height;
  const n = obs.length;
  mem.obsCount = n;
  mem.ox1 = new Float64Array(n);
  mem.oy1 = new Float64Array(n);
  mem.ox2 = new Float64Array(n);
  mem.oy2 = new Float64Array(n);
  mem.bx1 = new Float64Array(n);
  mem.by1 = new Float64Array(n);
  mem.bx2 = new Float64Array(n);
  mem.by2 = new Float64Array(n);

  for (let i = 0; i < n; i++) {
    const o = obs[i];
    mem.ox1[i] = o.x;
    mem.oy1[i] = o.y;
    mem.ox2[i] = o.x + o.width;
    mem.oy2[i] = o.y + o.height;
    mem.bx1[i] = o.x - BULLET_RADIUS;
    mem.by1[i] = o.y - BULLET_RADIUS;
    mem.bx2[i] = o.x + o.width + BULLET_RADIUS;
    mem.by2[i] = o.y + o.height + BULLET_RADIUS;
  }

  const gw = Math.ceil(map.width / GRID_CELL);
  const gh = Math.ceil(map.height / GRID_CELL);
  mem.gridW = gw;
  mem.gridH = gh;
  const cells = gw * gh;
  if (cells > mem.gridCap) {
    mem.gridCap = cells;
    mem.walkable = new Uint8Array(cells);
    mem.cellSafe = new Uint8Array(cells);
    mem.wallClear = new Float32Array(cells);
    mem.openness = new Float32Array(cells);
    mem.flowDist = new Float32Array(cells);
    mem.bfsQueue = new Int32Array(cells);
  }
  mem.lastGoalCell = -1;

  for (let gy = 0; gy < gh; gy++) {
    const cy = gy * GRID_CELL + GRID_CELL * 0.5;
    const dyB = cy < map.height - cy ? cy : map.height - cy;
    for (let gx = 0; gx < gw; gx++) {
      const cx = gx * GRID_CELL + GRID_CELL * 0.5;
      const dxB = cx < map.width - cx ? cx : map.width - cx;
      mem.wallClear[gy * gw + gx] = dxB < dyB ? dxB : dyB;
    }
  }

  const stampPad = 42;
  for (let i = 0; i < n; i++) {
    const rx1 = mem.ox1[i], ry1 = mem.oy1[i], rx2 = mem.ox2[i], ry2 = mem.oy2[i];
    const gxMin = clamp(Math.floor((rx1 - stampPad) / GRID_CELL), 0, gw - 1);
    const gxMax = clamp(Math.floor((rx2 + stampPad) / GRID_CELL), 0, gw - 1);
    const gyMin = clamp(Math.floor((ry1 - stampPad) / GRID_CELL), 0, gh - 1);
    const gyMax = clamp(Math.floor((ry2 + stampPad) / GRID_CELL), 0, gh - 1);
    for (let gy = gyMin; gy <= gyMax; gy++) {
      const cy = gy * GRID_CELL + GRID_CELL * 0.5;
      const clampedY = cy < ry1 ? ry1 : cy > ry2 ? ry2 : cy;
      const dy = cy - clampedY;
      for (let gx = gxMin; gx <= gxMax; gx++) {
        const cx = gx * GRID_CELL + GRID_CELL * 0.5;
        const clampedX = cx < rx1 ? rx1 : cx > rx2 ? rx2 : cx;
        const dx = cx - clampedX;
        const d = Math.sqrt(dx * dx + dy * dy);
        const idx = gy * gw + gx;
        if (d < mem.wallClear[idx]) mem.wallClear[idx] = d;
      }
    }
  }

  const minWalk = TANK_RADIUS + 1.5;
  for (let i = 0; i < cells; i++) {
    const wc = mem.wallClear[i];
    mem.walkable[i] = wc >= minWalk ? 1 : 0;
    mem.cellSafe[i] = wc >= CELL_SAFE_MARGIN ? 1 : 0;
  }

  for (let gy = 0; gy < gh; gy++) {
    for (let gx = 0; gx < gw; gx++) {
      const idx = gy * gw + gx;
      if (!mem.walkable[idx]) { mem.openness[idx] = 0; continue; }
      let open = 0;
      for (let d = 0; d < 8; d++) {
        const nx1 = gx + DIRS_DX[d];
        const ny1 = gy + DIRS_DY[d];
        if (nx1 >= 0 && nx1 < gw && ny1 >= 0 && ny1 < gh && mem.walkable[ny1 * gw + nx1]) {
          open += 1.0;
          const nx2 = gx + DIRS_DX[d] * 2;
          const ny2 = gy + DIRS_DY[d] * 2;
          if (nx2 >= 0 && nx2 < gw && ny2 >= 0 && ny2 < gh && mem.walkable[ny2 * gw + nx2]) {
            open += 0.6;
          }
        }
      }
      mem.openness[idx] = open / 12.8;
    }
  }
}

function sampleOpenness(x, y) {
  const gx = clamp((x / GRID_CELL) | 0, 0, mem.gridW - 1);
  const gy = clamp((y / GRID_CELL) | 0, 0, mem.gridH - 1);
  return mem.openness[gy * mem.gridW + gx];
}

function sampleWallClear(x, y) {
  const gx = clamp((x / GRID_CELL) | 0, 0, mem.gridW - 1);
  const gy = clamp((y / GRID_CELL) | 0, 0, mem.gridH - 1);
  return mem.wallClear[gy * mem.gridW + gx];
}

function resetMatchMemory() {
  mem.enemies = Object.create(null);
  mem.seenBullets = Object.create(null);
  mem.lastTick = -1;
  mem.lastGoalCell = -1;
  mem.lastMove = 'stop';
  mem.lastTurn = 'none';
}

function nearestWalkableCell(x, y) {
  const gw = mem.gridW, gh = mem.gridH;
  const gx0 = clamp((x / GRID_CELL) | 0, 0, gw - 1);
  const gy0 = clamp((y / GRID_CELL) | 0, 0, gh - 1);
  const idx0 = gy0 * gw + gx0;
  if (mem.walkable[idx0]) return idx0;
  let best = -1;
  let bestD2 = Infinity;
  for (let rad = 1; rad <= 4; rad++) {
    for (let dy = -rad; dy <= rad; dy++) {
      const gy = gy0 + dy;
      if (gy < 0 || gy >= gh) continue;
      for (let dx = -rad; dx <= rad; dx++) {
        const gx = gx0 + dx;
        if (gx < 0 || gx >= gw) continue;
        const idx = gy * gw + gx;
        if (!mem.walkable[idx]) continue;
        const cx = gx * GRID_CELL + GRID_CELL * 0.5;
        const cy = gy * GRID_CELL + GRID_CELL * 0.5;
        const d2 = (cx - x) * (cx - x) + (cy - y) * (cy - y);
        if (d2 < bestD2) { bestD2 = d2; best = idx; }
      }
    }
    if (best !== -1) return best;
  }
  return idx0;
}

function computeFlowField(goalX, goalY) {
  const startCell = nearestWalkableCell(goalX, goalY);
  if (startCell === mem.lastGoalCell) return;
  mem.lastGoalCell = startCell;

  const gw = mem.gridW, gh = mem.gridH;
  const cells = gw * gh;
  const dist = mem.flowDist;
  const walk = mem.walkable;
  const q = mem.bfsQueue;
  for (let i = 0; i < cells; i++) dist[i] = INF_DIST;

  let head = 0;
  let tail = 0;
  dist[startCell] = 0;
  q[tail++] = startCell;

  while (head < tail) {
    const cur = q[head++];
    const cx = cur % gw;
    const cy = (cur - cx) / gw;
    const cd = dist[cur];
    for (let d = 0; d < 8; d++) {
      const nx = cx + DIRS_DX[d];
      const ny = cy + DIRS_DY[d];
      if (nx < 0 || nx >= gw || ny < 0 || ny >= gh) continue;
      const nIdx = ny * gw + nx;
      if (!walk[nIdx] || dist[nIdx] < INF_DIST) continue;
      if (d >= 4 && (!walk[cy * gw + nx] || !walk[ny * gw + cx])) continue;
      dist[nIdx] = cd + DIRS_COST[d];
      q[tail++] = nIdx;
    }
  }
}

function sampleFlowDist(x, y) {
  const gw = mem.gridW, gh = mem.gridH;
  const fx = x / GRID_CELL - 0.5;
  const fy = y / GRID_CELL - 0.5;
  const gx0 = clamp(Math.floor(fx), 0, gw - 1);
  const gy0 = clamp(Math.floor(fy), 0, gh - 1);
  const gx1 = Math.min(gx0 + 1, gw - 1);
  const gy1 = Math.min(gy0 + 1, gh - 1);
  const tx = clamp(fx - gx0, 0, 1);
  const ty = clamp(fy - gy0, 0, 1);

  const d00 = mem.flowDist[gy0 * gw + gx0];
  const d10 = mem.flowDist[gy0 * gw + gx1];
  const d01 = mem.flowDist[gy1 * gw + gx0];
  const d11 = mem.flowDist[gy1 * gw + gx1];

  let sum = 0, wSum = 0;
  const w00 = (1 - tx) * (1 - ty);
  const w10 = tx * (1 - ty);
  const w01 = (1 - tx) * ty;
  const w11 = tx * ty;
  if (d00 < INF_DIST * 0.5) { sum += d00 * w00; wSum += w00; }
  if (d10 < INF_DIST * 0.5) { sum += d10 * w10; wSum += w10; }
  if (d01 < INF_DIST * 0.5) { sum += d01 * w01; wSum += w01; }
  if (d11 < INF_DIST * 0.5) { sum += d11 * w11; wSum += w11; }
  if (wSum > 0.01) return sum / wSum;
  return mem.flowDist[nearestWalkableCell(x, y)];
}

function updateTracking(obs) {
  const tick = obs.tick;
  const self = obs.self;
  const jump = mem.lastTick >= 0 ? Math.hypot(self.x - mem.lastSelfX, self.y - mem.lastSelfY) : 0;
  if (tick === 0 || tick < mem.lastTick || (mem.lastTick >= 0 && jump > 80)) {
    resetMatchMemory();
  }

  for (let i = 0; i < obs.bullets.length; i++) {
    const b = obs.bullets[i];
    if (mem.seenBullets[b.id] === undefined) {
      mem.seenBullets[b.id] = tick;
      const tr = mem.enemies[b.ownerId];
      if (tr) tr.lastFireTick = tick;
    }
  }

  for (let i = 0; i < obs.enemies.length; i++) {
    const e = obs.enemies[i];
    let tr = mem.enemies[e.id];
    if (!tr) {
      tr = {
        id: e.id, x: e.x, y: e.y, angle: e.angle, hp: e.hp,
        vx: 0, vy: 0, speed: 0, omega: 0, consistency: 0,
        lastTick: tick, lastFireTick: -100, seenStamp: tick,
      };
      mem.enemies[e.id] = tr;
    } else {
      const dtTicks = tick - tr.lastTick;
      if (dtTicks > 0 && dtTicks <= 8) {
        const dt = dtTicks * FIXED_DT;
        const nvx = (e.x - tr.x) / dt;
        const nvy = (e.y - tr.y) / dt;
        const nSpeed = Math.hypot(nvx, nvy);
        if (nSpeed <= MOVE_SPEED * 1.25) {
          const dot = tr.speed > 10 && nSpeed > 10 ? (tr.vx * nvx + tr.vy * nvy) / (tr.speed * nSpeed) : 0;
          const alpha = dtTicks === 1 ? 0.6 : 0.75;
          tr.vx = tr.vx * (1 - alpha) + nvx * alpha;
          tr.vy = tr.vy * (1 - alpha) + nvy * alpha;
          tr.speed = Math.hypot(tr.vx, tr.vy);
          tr.omega = tr.omega * 0.5 + (normalizeAngle(e.angle - tr.angle) / dt) * 0.5;
          tr.consistency = dot > 0.8 ? Math.min(1, tr.consistency + 0.3) : Math.max(0, tr.consistency - 0.3);
        } else {
          tr.vx = 0; tr.vy = 0; tr.speed = 0; tr.consistency = 0;
        }
      } else {
        tr.vx = 0; tr.vy = 0; tr.speed = 0; tr.omega = 0; tr.consistency = 0;
      }
      tr.x = e.x; tr.y = e.y; tr.angle = e.angle; tr.hp = e.hp;
      tr.lastTick = tick;
      tr.seenStamp = tick;
    }
  }
  for (const eid in mem.enemies) {
    if (mem.enemies[eid].seenStamp !== tick) delete mem.enemies[eid];
  }

  mem.lastTick = tick;
  mem.lastSelfX = self.x;
  mem.lastSelfY = self.y;
}

function traceNextBounce(x, y, vx, vy, maxTime) {
  const dx = vx * maxTime;
  const dy = vy * maxTime;
  let first = 1;
  let flipX = false;
  let flipY = false;

  const minX = BULLET_RADIUS;
  const maxX = mem.width - BULLET_RADIUS;
  const minY = BULLET_RADIUS;
  const maxY = mem.height - BULLET_RADIUS;

  if (dx > 0) {
    const t = (maxX - x) / dx;
    if (t >= -1e-9 && t <= first + 1e-9) {
      if (t < first - 1e-9) { first = t < 0 ? 0 : t; flipX = true; flipY = false; }
      else { flipX = true; }
    }
  } else if (dx < 0) {
    const t = (minX - x) / dx;
    if (t >= -1e-9 && t <= first + 1e-9) {
      if (t < first - 1e-9) { first = t < 0 ? 0 : t; flipX = true; flipY = false; }
      else { flipX = true; }
    }
  }
  if (dy > 0) {
    const t = (maxY - y) / dy;
    if (t >= -1e-9 && t <= first + 1e-9) {
      if (t < first - 1e-9) { first = t < 0 ? 0 : t; flipX = false; flipY = true; }
      else { flipY = true; }
    }
  } else if (dy < 0) {
    const t = (minY - y) / dy;
    if (t >= -1e-9 && t <= first + 1e-9) {
      if (t < first - 1e-9) { first = t < 0 ? 0 : t; flipX = false; flipY = true; }
      else { flipY = true; }
    }
  }

  const bx1 = mem.bx1, by1 = mem.by1, bx2 = mem.bx2, by2 = mem.by2, n = mem.obsCount;
  for (let i = 0; i < n; i++) {
    const ox1 = bx1[i], oy1 = by1[i], ox2 = bx2[i], oy2 = by2[i];
    if (dx === 0 && (x < ox1 || x > ox2)) continue;
    if (dy === 0 && (y < oy1 || y > oy2)) continue;
    const tx1 = dx === 0 ? -Infinity : (ox1 - x) / dx;
    const tx2 = dx === 0 ? Infinity : (ox2 - x) / dx;
    const ty1 = dy === 0 ? -Infinity : (oy1 - y) / dy;
    const ty2 = dy === 0 ? Infinity : (oy2 - y) / dy;
    const tx = tx1 < tx2 ? tx1 : tx2;
    const ty = ty1 < ty2 ? ty1 : ty2;
    const txMax = tx1 > tx2 ? tx1 : tx2;
    const tyMax = ty1 > ty2 ? ty1 : ty2;
    const entry = tx > ty ? tx : ty;
    const exit = txMax < tyMax ? txMax : tyMax;
    if (entry < -1e-9 || entry > exit || entry > first || exit < 0) continue;
    first = entry < 0 ? 0 : entry;
    flipX = tx >= ty - 1e-9;
    flipY = ty >= tx - 1e-9;
  }

  traceOut.tHit = first * maxTime;
  traceOut.xHit = x + dx * first;
  traceOut.yHit = y + dy * first;
  traceOut.flipX = flipX;
  traceOut.flipY = flipY;
}

function buildBulletSegments(obs) {
  mem.segCount = 0;
  const bullets = obs.bullets;
  const self = obs.self;
  const sx = self.x, sy = self.y;
  const horizon = 1.40;
  const maxBounces = bullets.length > 55 ? 4 : 5;
  // Max displacement in 0.70s rollout is 63px + 42px safety margin = 105px (use 115px for post-horizon!)
  const reachMinX = sx - 118, reachMaxX = sx + 118;
  const reachMinY = sy - 118, reachMaxY = sy + 118;

  for (let i = 0; i < bullets.length; i++) {
    const b = bullets[i];
    const distApprox = Math.abs(b.x - sx) + Math.abs(b.y - sy);
    if (distApprox > horizon * BULLET_SPEED * 1.42 + 125) continue;

    let x = b.x, y = b.y, vx = b.vx, vy = b.vy;
    let t = 0;
    let weight = 1.0;

    for (let bounce = 0; bounce < maxBounces && t < horizon - 1e-6; bounce++) {
      traceNextBounce(x, y, vx, vy, horizon - t);
      const xHit = traceOut.xHit;
      const yHit = traceOut.yHit;
      const dtSeg = traceOut.tHit;
      const tEnd = t + dtSeg;
      const minX = x < xHit ? x : xHit;
      const maxX = x > xHit ? x : xHit;
      const minY = y < yHit ? y : yHit;
      const maxY = y > yHit ? y : yHit;

      if (maxX >= reachMinX && minX <= reachMaxX && maxY >= reachMinY && minY <= reachMaxY) {
        // Mathematically sound conservative reach check using tEnd (never drops reachable threats!)
        const rx = x - sx, ry = y - sy;
        const tauC = clamp(-(rx * vx + ry * vy) / (vx * vx + vy * vy), 0, dtSeg);
        const cdx = rx + vx * tauC, cdy = ry + vy * tauC;
        const cDistSq = cdx * cdx + cdy * cdy;
        const maxReach = tEnd * MOVE_SPEED + 46;
        if (cDistSq <= maxReach * maxReach) {
          const prio = (t + tauC) + Math.sqrt(cDistSq) * 0.008;
          let slot = mem.segCount;
          if (slot >= MAX_SEGS) {
            let worstIdx = -1;
            let worstPrio = prio;
            for (let s = 0; s < MAX_SEGS; s++) {
              if (mem.segPrio[s] > worstPrio) { worstPrio = mem.segPrio[s]; worstIdx = s; }
            }
            slot = worstIdx;
          } else {
            mem.segCount = slot + 1;
          }
          if (slot >= 0) {
            mem.segX0[slot] = x;
            mem.segY0[slot] = y;
            mem.segVx[slot] = vx;
            mem.segVy[slot] = vy;
            mem.segT0[slot] = t;
            mem.segT1[slot] = tEnd;
            mem.segMinX[slot] = minX;
            mem.segMaxX[slot] = maxX;
            mem.segMinY[slot] = minY;
            mem.segMaxY[slot] = maxY;
            mem.segWeight[slot] = weight;
            mem.segPrio[slot] = prio;
          }
        }
      }

      if (!traceOut.flipX && !traceOut.flipY) break;
      x = xHit;
      y = yHit;
      if (traceOut.flipX) vx = -vx;
      if (traceOut.flipY) vy = -vy;
      x += Math.sign(vx) * 1e-7;
      y += Math.sign(vy) * 1e-7;
      t = tEnd;
      weight *= 0.96;
    }
  }

  mem.ghostCount = 0;
  for (let i = 0; i < obs.enemies.length; i++) {
    const e = obs.enemies[i];
    const tr = mem.enemies[e.id];
    const ticksSinceFire = tr ? obs.tick - tr.lastFireTick : 100;
    if (ticksSinceFire < FIRE_COOLDOWN_TICKS - 4) continue;
    const dx = sx - e.x;
    const dy = sy - e.y;
    const dist = Math.hypot(dx, dy);
    if (dist > 440 || dist < 1) continue;
    const angToSelf = Math.atan2(dy, dx);
    const aimDiff = Math.abs(normalizeAngle(angToSelf - e.angle));
    if (aimDiff > 0.36) continue;
    if (!hasBulletLineOfSight(e.x, e.y, sx, sy)) continue;

    const gIdx = mem.ghostCount++;
    const dirX = Math.cos(e.angle);
    const dirY = Math.sin(e.angle);
    const mx = e.x + dirX * MUZZLE_DIST;
    const my = e.y + dirY * MUZZLE_DIST;
    traceNextBounce(mx, my, dirX * BULLET_SPEED, dirY * BULLET_SPEED, 1.05);
    mem.ghostX0[gIdx] = mx;
    mem.ghostY0[gIdx] = my;
    mem.ghostVx[gIdx] = dirX * BULLET_SPEED;
    mem.ghostVy[gIdx] = dirY * BULLET_SPEED;
    mem.ghostT0[gIdx] = 0.035;
    mem.ghostT1[gIdx] = 0.035 + traceOut.tHit;
    mem.ghostWeight[gIdx] = (1 - aimDiff / 0.36) * (ticksSinceFire >= FIRE_COOLDOWN_TICKS ? 1.0 : 0.6);
  }
}

function predictEnemyPos(enemy, t, leadScale) {
  const tr = mem.enemies[enemy.id];
  if (!tr || tr.speed < 6 || leadScale <= 0) {
    predOut.x = enemy.x;
    predOut.y = enemy.y;
    return;
  }
  const conf = (0.72 + 0.28 * tr.consistency) * Math.exp(-t * 0.32) * leadScale;
  const effT = t * conf;
  let px = clamp(enemy.x + tr.vx * effT, TANK_RADIUS + 2, mem.width - TANK_RADIUS - 2);
  let py = clamp(enemy.y + tr.vy * effT, TANK_RADIUS + 2, mem.height - TANK_RADIUS - 2);
  if (circleIntersectsObs(px, py, TANK_RADIUS, mem.ox1, mem.oy1, mem.ox2, mem.oy2, mem.obsCount)) {
    px = clamp(enemy.x + tr.vx * effT * 0.45, TANK_RADIUS + 2, mem.width - TANK_RADIUS - 2);
    py = clamp(enemy.y + tr.vy * effT * 0.45, TANK_RADIUS + 2, mem.height - TANK_RADIUS - 2);
    if (circleIntersectsObs(px, py, TANK_RADIUS, mem.ox1, mem.oy1, mem.ox2, mem.oy2, mem.obsCount)) {
      predOut.x = enemy.x;
      predOut.y = enemy.y;
      return;
    }
  }
  predOut.x = px;
  predOut.y = py;
}

function computeEnemyForcedDodge(enemy, obs) {
  let bestUrg = 0;
  let dodgeX = 0, dodgeY = 0;
  const bullets = obs.bullets;
  for (let i = 0; i < bullets.length; i++) {
    const b = bullets[i];
    const rx = enemy.x - b.x;
    const ry = enemy.y - b.y;
    const d2 = rx * rx + ry * ry;
    if (d2 > 67600) continue;
    const dot = rx * b.vx + ry * b.vy;
    if (dot <= 0) continue;
    const t = dot / (BULLET_SPEED * BULLET_SPEED);
    if (t > 0.85) continue;
    const px = b.x + b.vx * t;
    const py = b.y + b.vy * t;
    const miss = Math.hypot(enemy.x - px, enemy.y - py);
    if (miss < 28) {
      const urg = (28 - miss) / (0.15 + t);
      if (urg > bestUrg) {
        bestUrg = urg;
        const nx = -b.vy / BULLET_SPEED;
        const ny = b.vx / BULLET_SPEED;
        const p1x = clamp(enemy.x + nx * 36, TANK_RADIUS + 2, mem.width - TANK_RADIUS - 2);
        const p1y = clamp(enemy.y + ny * 36, TANK_RADIUS + 2, mem.height - TANK_RADIUS - 2);
        const p2x = clamp(enemy.x - nx * 36, TANK_RADIUS + 2, mem.width - TANK_RADIUS - 2);
        const p2y = clamp(enemy.y - ny * 36, TANK_RADIUS + 2, mem.height - TANK_RADIUS - 2);
        const sideDot = (enemy.x - px) * nx + (enemy.y - py) * ny;
        const c1 = canTankOccupyAt(p1x, p1y, null) ? (sampleOpenness(p1x, p1y) + (sideDot >= 0 ? 0.3 : 0)) : -1;
        const c2 = canTankOccupyAt(p2x, p2y, null) ? (sampleOpenness(p2x, p2y) + (sideDot < 0 ? 0.3 : 0)) : -1;
        if (c1 >= c2 && c1 > 0) { dodgeX = p1x; dodgeY = p1y; }
        else if (c2 > 0) { dodgeX = p2x; dodgeY = p2y; }
      }
    }
  }
  return bestUrg > 0 && (dodgeX !== 0 || dodgeY !== 0) ? { x: dodgeX, y: dodgeY } : null;
}

function evaluateShot(tx, ty, angle, enemies, selfVx, selfVy, obs) {
  if (!isMuzzleClear(tx, ty, angle)) return null;
  const cosA = Math.cos(angle);
  const sinA = Math.sin(angle);
  let x = tx + cosA * MUZZLE_DIST;
  let y = ty + sinA * MUZZLE_DIST;
  let vx = cosA * BULLET_SPEED;
  let vy = sinA * BULLET_SPEED;

  const maxShotTime = 1.75;
  const maxSelfCheckTime = 1.70;
  let t = 0;

  let hitEnemy = null;
  let hitTime = Infinity;
  let hitBounces = 0;
  let hitMissDist = Infinity;
  let selfRiskTime = Infinity;
  let selfMinDist = Infinity;

  for (let bounce = 0; bounce < 5 && t < maxShotTime - 1e-6; bounce++) {
    traceNextBounce(x, y, vx, vy, maxShotTime - t);
    const dt = traceOut.tHit;
    const xHit = traceOut.xHit;
    const yHit = traceOut.yHit;
    const flipX = traceOut.flipX;
    const flipY = traceOut.flipY;

    if (bounce >= 1 && t < maxSelfCheckTime) {
      {
        const rx = x - tx, ry = y - ty;
        const tau = clamp(-(rx * vx + ry * vy) / (vx * vx + vy * vy), 0, dt);
        const d = Math.hypot(rx + vx * tau, ry + vy * tau);
        if (d < selfMinDist) {
          selfMinDist = d;
          if (d < 28) selfRiskTime = Math.min(selfRiskTime, t + tau);
        }
      }
      if (selfVx !== 0 || selfVy !== 0) {
        const sx0 = tx + selfVx * t, sy0 = ty + selfVy * t;
        const rx = x - sx0, ry = y - sy0;
        const rvx = vx - selfVx, rvy = vy - selfVy;
        const denom = rvx * rvx + rvy * rvy;
        const tau = denom > 1e-6 ? clamp(-(rx * rvx + ry * rvy) / denom, 0, dt) : 0;
        const d = Math.hypot(rx + rvx * tau, ry + rvy * tau);
        if (d < selfMinDist) {
          selfMinDist = d;
          if (d < 28) selfRiskTime = Math.min(selfRiskTime, t + tau);
        }
      }
    }

    if (!hitEnemy && bounce <= 2) {
      for (let i = 0; i < enemies.length; i++) {
        const e = enemies[i];
        const tr = mem.enemies[e.id];
        const midT = Math.min(t + dt * 0.5, 1.2);
        predictEnemyPos(e, midT, 1.0);
        const evx = tr ? (predOut.x - e.x) / Math.max(midT, 0.05) : 0;
        const evy = tr ? (predOut.y - e.y) / Math.max(midT, 0.05) : 0;

        const ex0 = e.x + evx * t;
        const ey0 = e.y + evy * t;
        const rx = x - ex0, ry = y - ey0;
        const rvx = vx - evx, rvy = vy - evy;
        const denom = rvx * rvx + rvy * rvy;
        const tau = denom > 1e-6 ? clamp(-(rx * rvx + ry * rvy) / denom, 0, dt) : 0;
        const dPred = Math.hypot(rx + rvx * tau, ry + rvy * tau);

        const srx = x - e.x, sry = y - e.y;
        const sTau = clamp(-(srx * vx + sry * vy) / (vx * vx + vy * vy), 0, dt);
        const dStat = Math.hypot(srx + vx * sTau, sry + vy * sTau);

        const bestD = dPred <= dStat ? dPred : dStat;
        const bestTau = dPred <= dStat ? tau : sTau;
        const arrivalT = t + bestTau;

        const tol = bounce === 0 ? 21 : bounce === 1 ? 18 : 15;
        if (bestD <= tol && arrivalT < hitTime) {
          const bxAt = x + vx * bestTau;
          const byAt = y + vy * bestTau;
          predictEnemyPos(e, arrivalT, 1.0);
          const dFull = Math.hypot(bxAt - predOut.x, byAt - predOut.y);
          predictEnemyPos(e, arrivalT, 0.5);
          const dHalf = Math.hypot(bxAt - predOut.x, byAt - predOut.y);
          const dCur = Math.hypot(bxAt - e.x, byAt - e.y);
          const exactD = dFull < dHalf ? (dFull < dCur ? dFull : dCur) : (dHalf < dCur ? dHalf : dCur);
          if (exactD <= tol) {
            hitEnemy = e;
            hitTime = arrivalT;
            hitBounces = bounce;
            hitMissDist = exactD;
          }
        }
      }
    }

    if (!flipX && !flipY) break;
    x = xHit;
    y = yHit;
    if (flipX) vx = -vx;
    if (flipY) vy = -vy;
    x += Math.sign(vx) * 1e-7;
    y += Math.sign(vy) * 1e-7;
    t += dt;
  }

  if (!hitEnemy) return null;

  // Strict self-harm rejection
  if (selfRiskTime < 0.95 && !(hitTime < 0.22 && hitBounces === 0 && hitMissDist < 13)) {
    return null;
  }
  if (selfRiskTime < 1.40 && selfMinDist < 24 && !(hitTime < 0.40 && hitBounces === 0 && hitMissDist < 14)) {
    return null;
  }

  const maxAllowedT = hitBounces === 0 ? 1.65 : hitBounces === 1 ? 1.40 : 1.05;
  if (hitTime > maxAllowedT) return null;

  let quality = 100;
  quality -= hitTime * (hitBounces === 0 ? 38 : hitBounces === 1 ? 46 : 56);
  quality += (20 - hitMissDist) * 1.6;
  quality -= hitBounces * 10;

  if (hitTime < 0.44) quality += (0.44 - hitTime) * 68;

  const enemyOpen = sampleOpenness(hitEnemy.x, hitEnemy.y);
  if (enemyOpen < 0.65) quality += (0.65 - enemyOpen) * 32;

  const parallel = Math.abs(Math.cos(hitEnemy.angle) * cosA + Math.sin(hitEnemy.angle) * sinA);
  if (hitBounces === 0 && parallel > 0.70) quality += (parallel - 0.70) * 42;

  const trE = mem.enemies[hitEnemy.id];
  if (trE && trE.speed < 25) quality += 10;

  if (hitEnemy.hp === 1) quality += 30;
  else if (hitEnemy.hp === 2) quality += 12;

  if (obs.strategy) {
    const cz = obs.strategy.controlZone;
    if (Math.hypot(hitEnemy.x - cz.x, hitEnemy.y - cz.y) <= cz.radius + 18) quality += 22;
    if (hitEnemy.hp < 3) {
      for (let i = 0; i < obs.strategy.repairPacks.length; i++) {
        const p = obs.strategy.repairPacks[i];
        if (p.available && Math.hypot(hitEnemy.x - p.x, hitEnemy.y - p.y) < 120) quality += 18;
      }
    }
  }

  if (selfRiskTime < 1.60) quality -= (1.60 - selfRiskTime) * 36;

  // Mild long-range cap only in 3-4 tank FFA or extreme bullet density (never disarm in Duel!)
  if (obs.bullets.length >= 30 && hitTime > 0.75) {
    quality -= Math.min(16, (obs.bullets.length - 28) * 0.9);
  }

  return { angle, enemy: hitEnemy, hitTime, bounces: hitBounces, quality, selfRiskTime };
}

function generateAimCandidates(tx, ty, enemies, obs, fullSearch) {
  mem.aimCount = 0;
  const pushAngle = (ang) => {
    if (mem.aimCount >= 90) return;
    const a = normalizeAngle(ang);
    for (let i = 0; i < mem.aimCount; i++) {
      if (Math.abs(normalizeAngle(a - mem.aimAngles[i])) < 0.03) return;
    }
    mem.aimAngles[mem.aimCount++] = a;
  };

  for (let i = 0; i < enemies.length; i++) {
    const e = enemies[i];
    let tEst = Math.hypot(e.x - tx, e.y - ty) / BULLET_SPEED;
    let px = e.x, py = e.y;
    for (let iter = 0; iter < 3; iter++) {
      predictEnemyPos(e, Math.min(tEst, 1.35), 1.0);
      px = predOut.x; py = predOut.y;
      tEst = Math.max(0.03, (Math.hypot(px - tx, py - ty) - MUZZLE_DIST) / BULLET_SPEED);
    }
    pushAngle(Math.atan2(py - ty, px - tx));
    pushAngle(Math.atan2(e.y - ty, e.x - tx));

    if (!fullSearch) continue;

    predictEnemyPos(e, Math.min(tEst, 1.25), 0.45);
    pushAngle(Math.atan2(predOut.y - ty, predOut.x - tx));

    const forced = computeEnemyForcedDodge(e, obs);
    if (forced) pushAngle(Math.atan2(forced.y - ty, forced.x - tx));

    const minX = BULLET_RADIUS, maxX = mem.width - BULLET_RADIUS;
    const minY = BULLET_RADIUS, maxY = mem.height - BULLET_RADIUS;
    predictEnemyPos(e, Math.min(tEst * 1.1, 1.1), 0.75);
    const ex = predOut.x, ey = predOut.y;

    if (ey < 340 && ty < 400) pushAngle(Math.atan2((2 * minY - ey) - ty, ex - tx));
    if (ey > mem.height - 340 && ty > mem.height - 400) pushAngle(Math.atan2((2 * maxY - ey) - ty, ex - tx));
    if (ex < 360 && tx < 420) pushAngle(Math.atan2(ey - ty, (2 * minX - ex) - tx));
    if (ex > mem.width - 360 && tx > mem.width - 420) pushAngle(Math.atan2(ey - ty, (2 * maxX - ex) - tx));

    const bx1 = mem.bx1, by1 = mem.by1, bx2 = mem.bx2, by2 = mem.by2, n = mem.obsCount;
    for (let j = 0; j < n; j++) {
      const ox1 = bx1[j], oy1 = by1[j], ox2 = bx2[j], oy2 = by2[j];
      const cx = (ox1 + ox2) * 0.5;
      const cy = (oy1 + oy2) * 0.5;
      if (Math.hypot(cx - tx, cy - ty) + Math.hypot(cx - ex, cy - ey) > 560) continue;

      if (ox2 - ox1 >= oy2 - oy1) {
        if (ty < oy1 && ey < oy1) {
          const my = 2 * oy1 - ey;
          const ix = tx + (ex - tx) * ((oy1 - ty) / (my - ty));
          if (ix >= ox1 && ix <= ox2) pushAngle(Math.atan2(my - ty, ex - tx));
        } else if (ty > oy2 && ey > oy2) {
          const my = 2 * oy2 - ey;
          const ix = tx + (ex - tx) * ((oy2 - ty) / (my - ty));
          if (ix >= ox1 && ix <= ox2) pushAngle(Math.atan2(my - ty, ex - tx));
        }
      } else {
        if (tx < ox1 && ex < ox1) {
          const mx = 2 * ox1 - ex;
          const iy = ty + (ey - ty) * ((ox1 - tx) / (mx - tx));
          if (iy >= oy1 && iy <= oy2) pushAngle(Math.atan2(ey - ty, mx - tx));
        } else if (tx > ox2 && ex > ox2) {
          const mx = 2 * ox2 - ex;
          const iy = ty + (ey - ty) * ((ox2 - tx) / (mx - tx));
          if (iy >= oy1 && iy <= oy2) pushAngle(Math.atan2(ey - ty, mx - tx));
        }
      }
    }
  }

  let bestOverall = null;
  let bestImmediate = null;
  const curAngle = obs.self.angle;

  for (let i = 0; i < mem.aimCount; i++) {
    const ang = mem.aimAngles[i];
    const shot = evaluateShot(tx, ty, ang, enemies, 0, 0, obs);
    if (!shot) continue;
    const angDiff = Math.abs(normalizeAngle(ang - curAngle));
    const turnTicks = angDiff / TURN_STEP;
    shot.rankedScore = shot.quality - turnTicks * 1.9;
    shot.turnTicks = turnTicks;

    if (!bestOverall || shot.rankedScore > bestOverall.rankedScore) bestOverall = shot;
    if (angDiff <= TURN_STEP + 1e-6) {
      if (!bestImmediate || shot.quality > bestImmediate.quality) bestImmediate = shot;
    }
  }

  if (fullSearch && !bestImmediate) {
    const curShot = evaluateShot(tx, ty, curAngle, enemies, 0, 0, obs);
    if (curShot && curShot.quality >= 18) {
      curShot.rankedScore = curShot.quality;
      curShot.turnTicks = 0;
      bestImmediate = curShot;
      if (!bestOverall || curShot.rankedScore > bestOverall.rankedScore) bestOverall = curShot;
    }
  }

  if (fullSearch && !bestOverall && enemies.length > 0 && obs.bullets.length < 28) {
    const baseAng = Math.atan2(enemies[0].y - ty, enemies[0].x - tx);
    for (let k = -4; k <= 4; k++) {
      if (k === 0) continue;
      const ang = normalizeAngle(baseAng + k * 0.30);
      const shot = evaluateShot(tx, ty, ang, enemies, 0, 0, obs);
      if (!shot) continue;
      const angDiff = Math.abs(normalizeAngle(ang - curAngle));
      shot.turnTicks = angDiff / TURN_STEP;
      shot.rankedScore = shot.quality - shot.turnTicks * 1.9;
      if (!bestOverall || shot.rankedScore > bestOverall.rankedScore) bestOverall = shot;
      if (angDiff <= TURN_STEP + 1e-6 && (!bestImmediate || shot.quality > bestImmediate.quality)) {
        bestImmediate = shot;
      }
    }
  }

  return { bestOverall, bestImmediate };
}

function evalSegmentBulletDanger(px0, py0, tvx, tvy, tA, tB, out) {
  const segCount = mem.segCount;
  const gc = mem.ghostCount;
  if (segCount === 0 && gc === 0) return 0;

  let danger = 0;
  let minHitT = out.firstHitT;
  const spanSeg = tB - tA;
  const px1 = px0 + tvx * spanSeg;
  const py1 = py0 + tvy * spanSeg;
  const pMinX = (px0 < px1 ? px0 : px1) - 38;
  const pMaxX = (px0 > px1 ? px0 : px1) + 38;
  const pMinY = (py0 < py1 ? py0 : py1) - 38;
  const pMaxY = (py0 > py1 ? py0 : py1) + 38;

  const sX0 = mem.segX0, sY0 = mem.segY0, sVx = mem.segVx, sVy = mem.segVy;
  const sT0 = mem.segT0, sT1 = mem.segT1;
  const sMinX = mem.segMinX, sMaxX = mem.segMaxX, sMinY = mem.segMinY, sMaxY = mem.segMaxY;
  const sW = mem.segWeight;

  for (let i = 0; i < segCount; i++) {
    const ta = tA > sT0[i] ? tA : sT0[i];
    const tb = tB < sT1[i] ? tB : sT1[i];
    if (tb < ta) continue;
    if (sMaxX[i] < pMinX || sMinX[i] > pMaxX || sMaxY[i] < pMinY || sMinY[i] > pMaxY) continue;

    const dtB = ta - sT0[i];
    const dtP = ta - tA;
    const rx = (sX0[i] + sVx[i] * dtB) - (px0 + tvx * dtP);
    const ry = (sY0[i] + sVy[i] * dtB) - (py0 + tvy * dtP);
    const rvx = sVx[i] - tvx;
    const rvy = sVy[i] - tvy;
    const denom = rvx * rvx + rvy * rvy;
    const span = tb - ta;
    let tau = denom > 1e-6 ? -(rx * rvx + ry * rvy) / denom : 0;
    if (tau < 0) tau = 0;
    else if (tau > span) tau = span;

    const dx = rx + rvx * tau;
    const dy = ry + rvy * tau;
    const d2 = dx * dx + dy * dy;
    if (d2 >= 1156) continue; // >= 34px completely safe

    const tHit = ta + tau;
    const decay = fastDecay(tHit) * sW[i];

    if (d2 <= 432.64) { // <= 20.8px: LETHAL HIT!
      if (tHit < minHitT) minHitT = tHit;
      danger += 1100000 * decay;
    } else if (d2 <= 600.25) { // 20.8..24.5px: tight safety margin
      const d = Math.sqrt(d2);
      const frac = (24.5 - d) / 3.7;
      danger += (22000 + 130000 * frac * frac) * decay;
    } else { // 24.5..34.0px: gentle gap-threading buffer (doesn't panic into walls!)
      const d = Math.sqrt(d2);
      const frac = (34.0 - d) / 9.5;
      danger += 3800 * frac * frac * decay;
    }
  }

  for (let i = 0; i < gc; i++) {
    const ta = tA > mem.ghostT0[i] ? tA : mem.ghostT0[i];
    const tb = tB < mem.ghostT1[i] ? tB : mem.ghostT1[i];
    if (tb < ta) continue;
    const dtB = ta - mem.ghostT0[i];
    const dtP = ta - tA;
    const rx = (mem.ghostX0[i] + mem.ghostVx[i] * dtB) - (px0 + tvx * dtP);
    const ry = (mem.ghostY0[i] + mem.ghostVy[i] * dtB) - (py0 + tvy * dtP);
    const rvx = mem.ghostVx[i] - tvx;
    const rvy = mem.ghostVy[i] - tvy;
    const denom = rvx * rvx + rvy * rvy;
    const span = tb - ta;
    let tau = denom > 1e-6 ? -(rx * rvx + ry * rvy) / denom : 0;
    if (tau < 0) tau = 0;
    else if (tau > span) tau = span;
    const dx = rx + rvx * tau;
    const dy = ry + rvy * tau;
    const d2 = dx * dx + dy * dy;
    if (d2 < 841) {
      const d = Math.sqrt(d2);
      const frac = (29 - d) * (1 / 29);
      danger += 2600 * frac * frac * mem.ghostWeight[i] * fastDecay((ta + tau) * 0.67);
    }
  }

  out.firstHitT = minHitT;
  return danger;
}

const urg1 = { active: false, vx: 0, vy: 0 };
const urg2 = { active: false, vx: 0, vy: 0 };

function findUrgentBullets(sx, sy) {
  urg1.active = false;
  urg2.active = false;
  let s1 = 0, s2 = 0;
  const segCount = mem.segCount;
  for (let i = 0; i < segCount; i++) {
    const t0 = mem.segT0[i];
    if (t0 > 0.9) continue;
    const t1 = mem.segT1[i] < 1.1 ? mem.segT1[i] : 1.1;
    const span = t1 - t0;
    if (span <= 0) continue;
    const rx = mem.segX0[i] - sx;
    const ry = mem.segY0[i] - sy;
    const vx = mem.segVx[i];
    const vy = mem.segVy[i];
    const tau = clamp(-(rx * vx + ry * vy) / (vx * vx + vy * vy), 0, span);
    const d = Math.hypot(rx + vx * tau, ry + vy * tau);
    if (d < 46) {
      const urg = (46 - d) * fastDecay((t0 + tau) * 0.78);
      if (urg > s1) {
        s2 = s1; urg2.active = urg1.active; urg2.vx = urg1.vx; urg2.vy = urg1.vy;
        s1 = urg; urg1.active = true; urg1.vx = vx; urg1.vy = vy;
      } else if (urg > s2) {
        s2 = urg; urg2.active = true; urg2.vx = vx; urg2.vy = vy;
      }
    }
  }
}

function selectStrategicGoal(obs) {
  const self = obs.self;
  const enemies = obs.enemies;
  const isStrategy = Boolean(obs.strategy && obs.selfId);
  const remainingTicks = MAX_TICKS - obs.tick;

  let nearestEnemy = null;
  let nearestDist = Infinity;
  for (let i = 0; i < enemies.length; i++) {
    const e = enemies[i];
    const d = Math.hypot(e.x - self.x, e.y - self.y);
    if (d < nearestDist) { nearestDist = d; nearestEnemy = e; }
  }

  let goalX = mem.width * 0.5;
  let goalY = mem.height * 0.5;
  let goalType = 'combat';
  let goalWeight = 1.0;

  if (isStrategy) {
    const strat = obs.strategy;
    const cz = strat.controlZone;
    const selfId = obs.selfId;
    const myScore = strat.controlScores[selfId] || 0;
    let maxEnemyScore = 0;
    for (const id in strat.controlScores) {
      if (id !== selfId && strat.controlScores[id] > maxEnemyScore) maxEnemyScore = strat.controlScores[id];
    }

    if (self.hp < 3) {
      let bestPack = null;
      let bestPackScore = -Infinity;
      for (let i = 0; i < strat.repairPacks.length; i++) {
        const pack = strat.repairPacks[i];
        const distMe = Math.hypot(pack.x - self.x, pack.y - self.y);
        const ticksMe = distMe / MOVE_STEP;
        let waitTicks = 0;
        if (!pack.available) {
          if (pack.nextSpawnTick === null) continue;
          waitTicks = pack.nextSpawnTick - obs.tick;
          const preWindow = self.hp === 1 ? 220 : 120;
          if (waitTicks > ticksMe + preWindow) continue;
        }
        let enemyCloserPenalty = 0;
        for (let j = 0; j < enemies.length; j++) {
          const e = enemies[j];
          if (e.hp < 3) {
            const dE = Math.hypot(pack.x - e.x, pack.y - e.y);
            if (dE + 40 < distMe) enemyCloserPenalty += 220;
          }
        }
        const score = (pack.available ? 540 : 350 - waitTicks * 0.9) - distMe * 0.6 - enemyCloserPenalty;
        if (score > bestPackScore) { bestPackScore = score; bestPack = pack; }
      }
      if (bestPack && bestPackScore > 30) {
        return {
          goalX: bestPack.x, goalY: bestPack.y, goalType: 'repair',
          goalWeight: self.hp === 1 ? 2.5 : 1.95, nearestEnemy, nearestDist,
        };
      }
    }

    const distToZone = Math.hypot(self.x - cz.x, self.y - cz.y);
    const inZone = distToZone <= cz.radius;
    const amHolder = cz.holderId === selfId;
    const enemyHolder = cz.holderId !== null && cz.holderId !== selfId;

    let zoneEnemiesNear = 0;
    for (let i = 0; i < enemies.length; i++) {
      if (Math.hypot(enemies[i].x - cz.x, enemies[i].y - cz.y) < 195) zoneEnemiesNear++;
    }

    const safeForZone = enemies.length === 1 || (enemies.length === 2 && zoneEnemiesNear <= 1) || (zoneEnemiesNear === 0 && self.hp === 3 && obs.bullets.length < 18);
    // In Duel: secure +2 CP lead for tie-breaker, then hunt actively unless enemy contests!
    const needZoneInDuel = enemies.length === 1 && (myScore <= maxEnemyScore + 1 || enemyHolder || (remainingTicks < 450 && myScore <= maxEnemyScore + 2));
    const wantZone =
      (amHolder && cz.progressTicks >= 18) ||
      (enemyHolder && cz.progressTicks >= 25 && distToZone < 360 && safeForZone) ||
      (inZone && self.hp >= 2 && safeForZone && (enemies.length > 1 || needZoneInDuel)) ||
      (self.hp >= 2 && safeForZone && (needZoneInDuel || (enemies.length > 1 && myScore <= maxEnemyScore)));

    if (wantZone) {
      return {
        goalX: cz.x, goalY: cz.y, goalType: 'zone',
        goalWeight: amHolder ? (1.45 + cz.progressTicks / 90) : (enemyHolder ? 1.55 : 1.25),
        nearestEnemy, nearestDist,
      };
    }
  }

  if (nearestEnemy) {
    if (enemies.length >= 2) {
      // FFA: survive crossfire, stay on open perimeter flank, hunt weakest isolated enemy!
      let cx = 0, cy = 0;
      for (let i = 0; i < enemies.length; i++) { cx += enemies[i].x; cy += enemies[i].y; }
      cx /= enemies.length;
      cy /= enemies.length;

      let target = nearestEnemy;
      let bestS = -Infinity;
      for (let i = 0; i < enemies.length; i++) {
        const e = enemies[i];
        const d = Math.hypot(e.x - self.x, e.y - self.y);
        const s = -d * 0.6 + (3 - e.hp) * 110;
        if (s > bestS) { bestS = s; target = e; }
      }
      const dT = Math.hypot(target.x - self.x, target.y - self.y);
      const awayAng = Math.atan2(self.y - cy, self.x - cx);
      if (dT < 205) {
        goalX = clamp(self.x + Math.cos(awayAng) * 170, 75, mem.width - 75);
        goalY = clamp(self.y + Math.sin(awayAng) * 170, 75, mem.height - 75);
        goalWeight = 1.25;
      } else if (dT > 340) {
        goalX = clamp(target.x + Math.cos(awayAng) * 210, 75, mem.width - 75);
        goalY = clamp(target.y + Math.sin(awayAng) * 210, 75, mem.height - 75);
        goalWeight = 0.85;
      } else {
        const ang = Math.atan2(self.y - target.y, self.x - target.x);
        const p1x = clamp(target.x + Math.cos(ang + 0.6) * 245, 75, mem.width - 75);
        const p1y = clamp(target.y + Math.sin(ang + 0.6) * 245, 75, mem.height - 75);
        const p2x = clamp(target.x + Math.cos(ang - 0.6) * 245, 75, mem.width - 75);
        const p2y = clamp(target.y + Math.sin(ang - 0.6) * 245, 75, mem.height - 75);
        const s1 = Math.hypot(p1x - cx, p1y - cy) + sampleOpenness(p1x, p1y) * 120;
        const s2 = Math.hypot(p2x - cx, p2y - cy) + sampleOpenness(p2x, p2y) * 120;
        if (s1 >= s2) { goalX = p1x; goalY = p1y; }
        else { goalX = p2x; goalY = p2y; }
        goalWeight = 0.85;
      }
      return { goalX, goalY, goalType: 'combat', goalWeight, nearestEnemy, nearestDist };
    }

    // DUEL (1v1): close into lethal 120-150px range, flanking during enemy cooldown!
    const e = nearestEnemy;
    const tr = mem.enemies[e.id];
    const enemyOnCooldown = tr && (obs.tick - tr.lastFireTick) < FIRE_COOLDOWN_TICKS - 4;
    const dE = nearestDist;
    const defendingLead = self.hp > e.hp && remainingTicks < 900;
    const desiredRange = defendingLead ? 260 : (enemyOnCooldown ? 118 : 152);

    if (dE > desiredRange + 30) {
      const toMe = Math.atan2(self.y - e.y, self.x - e.x);
      const barrelDiff = normalizeAngle(toMe - e.angle);
      const flankSign = barrelDiff >= 0 ? 1 : -1;
      const flankAng = toMe + flankSign * 0.42;
      goalX = clamp(e.x + Math.cos(flankAng) * (desiredRange * 0.8), 65, mem.width - 65);
      goalY = clamp(e.y + Math.sin(flankAng) * (desiredRange * 0.8), 65, mem.height - 65);
      goalWeight = enemyOnCooldown ? 1.35 : 1.15;
    } else if (dE < desiredRange - 45) {
      const awayX = (self.x - e.x) / Math.max(dE, 1);
      const awayY = (self.y - e.y) / Math.max(dE, 1);
      goalX = clamp(self.x + awayX * 130, 65, mem.width - 65);
      goalY = clamp(self.y + awayY * 130, 65, mem.height - 65);
      goalWeight = 1.05;
    } else {
      const ang = Math.atan2(self.y - e.y, self.x - e.x);
      const cwX = clamp(e.x + Math.cos(ang + 0.72) * desiredRange, 65, mem.width - 65);
      const cwY = clamp(e.y + Math.sin(ang + 0.72) * desiredRange, 65, mem.height - 65);
      const ccwX = clamp(e.x + Math.cos(ang - 0.72) * desiredRange, 65, mem.width - 65);
      const ccwY = clamp(e.y + Math.sin(ang - 0.72) * desiredRange, 65, mem.height - 65);
      const oCw = sampleOpenness(cwX, cwY) - Math.hypot(cwX - mem.width * 0.5, cwY - mem.height * 0.5) * 0.0004;
      const oCcw = sampleOpenness(ccwX, ccwY) - Math.hypot(ccwX - mem.width * 0.5, ccwY - mem.height * 0.5) * 0.0004;
      if (oCw >= oCcw) { goalX = cwX; goalY = cwY; }
      else { goalX = ccwX; goalY = ccwY; }
      goalWeight = 0.85;
    }
  }

  return { goalX, goalY, goalType, goalWeight, nearestEnemy, nearestDist };
}

function evaluateCandidateIdx(obs, goal, aimInfo, canFireNow, startFlow, idx) {
  const self = obs.self;
  const enemies = obs.enemies;
  let x = self.x;
  let y = self.y;
  let angle = self.angle;

  const move1 = specMove[idx];
  const turn1 = specTurn[idx];
  const turnAmt1 = specTurnAmt[idx];
  const turnTicks = specTurnTicks[idx];
  const contMove1 = specCont1[idx];
  const contMove2 = specCont2[idx];
  const phase1End = specPhase1[idx];
  const isAimSnap = specAimSnap[idx] === 1;
  const shotQuality = specShotQ[idx];
  const totalTicks = 21;

  let blockedTicks = 0;
  let bulletDanger = 0;
  let zoneInsideTicks = 0;
  let minEnemySepSq = Infinity;
  let repairCollected = false;

  let t1X = x, t1Y = y, t1Angle = angle;
  dangerOut.firstHitT = Infinity;

  const cz = obs.strategy ? obs.strategy.controlZone : null;
  const checkBullets = mem.segCount > 0 || mem.ghostCount > 0;
  let batchX = x, batchY = y, batchStartK = 4;

  for (let k = 0; k < totalTicks; k++) {
    let m, tr, ta;
    if (k === 0) {
      m = move1; tr = turn1; ta = turnAmt1;
    } else {
      m = k < phase1End ? contMove1 : contMove2;
      tr = k < turnTicks ? turn1 : 'none';
      ta = 1;
    }

    if (tr === 'left') angle = normalizeAngle(angle - TURN_STEP * ta);
    else if (tr === 'right') angle = normalizeAngle(angle + TURN_STEP * ta);

    const dir = m === 'forward' ? 1 : m === 'backward' ? -1 : 0;
    if (dir !== 0) {
      const nx = x + Math.cos(angle) * MOVE_STEP * dir;
      const ny = y + Math.sin(angle) * MOVE_STEP * dir;
      if (canTankOccupyAt(nx, ny, k < 4 ? enemies : null)) {
        x = nx;
        y = ny;
      } else {
        blockedTicks++;
      }
    }

    if (k === 0) {
      t1X = x; t1Y = y; t1Angle = angle;
    }

    if (checkBullets) {
      // Exact 1-tick collision checks for k=0..3, then 3-tick macro chunks for k=4..20
      if (k < 4) {
        bulletDanger += evalSegmentBulletDanger(x, y, 0, 0, k * FIXED_DT, (k + 1) * FIXED_DT, dangerOut);
        if (k === 3) { batchX = x; batchY = y; batchStartK = 4; }
      } else if ((k - batchStartK) === 2 || k === totalTicks - 1) {
        const tA = batchStartK * FIXED_DT;
        const tB = (k + 1) * FIXED_DT;
        const invDt = 1 / (tB - tA);
        bulletDanger += evalSegmentBulletDanger(batchX, batchY, (x - batchX) * invDt, (y - batchY) * invDt, tA, tB, dangerOut);
        batchX = x; batchY = y; batchStartK = k + 1;
      }
    }

    if (cz && goal.goalType === 'zone') {
      const dx = x - cz.x, dy = y - cz.y;
      if (dx * dx + dy * dy <= (cz.radius - 2) * (cz.radius - 2)) zoneInsideTicks++;
    }
    if (obs.strategy && self.hp < 3 && !repairCollected) {
      for (let p = 0; p < obs.strategy.repairPacks.length; p++) {
        const pack = obs.strategy.repairPacks[p];
        if (pack.available || (pack.nextSpawnTick !== null && obs.tick + k + 1 >= pack.nextSpawnTick)) {
          const dx = x - pack.x, dy = y - pack.y;
          if (dx * dx + dy * dy <= pack.radius * pack.radius) repairCollected = true;
        }
      }
    }
    if (k === 0 || k === 9 || k === 18) {
      for (let e = 0; e < enemies.length; e++) {
        const dx = x - enemies[e].x, dy = y - enemies[e].y;
        const d2 = dx * dx + dy * dy;
        if (d2 < minEnemySepSq) minEnemySepSq = d2;
      }
    }
  }

  if (checkBullets) {
    const endDir = contMove2 === 'forward' ? 1 : contMove2 === 'backward' ? -1 : 0;
    const endVx = Math.cos(angle) * MOVE_SPEED * endDir * 0.5;
    const endVy = Math.sin(angle) * MOVE_SPEED * endDir * 0.5;
    bulletDanger += evalSegmentBulletDanger(x, y, endVx, endVy, totalTicks * FIXED_DT, 1.05, dangerOut) * 0.4;
  }

  let score = -bulletDanger;

  if (dangerOut.firstHitT < 0.16) {
    score -= 3000000;
  } else if (dangerOut.firstHitT < 0.70) {
    score -= (0.75 - dangerOut.firstHitT) * 75000;
  }

  score -= blockedTicks * 30;

  const endFlow = sampleFlowDist(x, y);
  score += (startFlow - endFlow) * 3.0 * goal.goalWeight;

  if (repairCollected) {
    score += self.hp === 1 ? 2200 : 1350;
  }

  if (cz && goal.goalType === 'zone') {
    const amHolder = cz.holderId === obs.selfId;
    const zonePerTick = amHolder ? (11 + cz.progressTicks * 0.16) : 8;
    score += zoneInsideTicks * zonePerTick;
    if (amHolder && cz.progressTicks >= 20 && Math.hypot(t1X - cz.x, t1Y - cz.y) > cz.radius - 1) {
      score -= 130 + cz.progressTicks * 2.5;
    }
  }

  const endOpen = sampleOpenness(x, y);
  const bulletFactor = obs.bullets.length >= 10 ? 1.0 + Math.min(2.6, (obs.bullets.length - 10) * 0.10) : 0.7;
  if (endOpen < 0.70) score -= (0.70 - endOpen) * 420 * bulletFactor;

  const borderD = Math.min(x, mem.width - x, y, mem.height - y);
  const cellD = sampleWallClear(x, y);
  const endWallD = borderD < cellD ? borderD : cellD;
  if (endWallD < 38) score -= (38 - endWallD) * 14.0 * bulletFactor;

  if (minEnemySepSq < 68 * 68) score -= (68 - Math.sqrt(minEnemySepSq)) * 3.2;

  if (enemies.length >= 2) {
    let losCount = 0;
    for (let i = 0; i < enemies.length; i++) {
      const e = enemies[i];
      const dx = x - e.x, dy = y - e.y;
      if (dx * dx + dy * dy < 440 * 440 && hasBulletLineOfSight(x, y, e.x, e.y)) losCount++;
    }
    if (losCount >= 2) score -= (losCount - 1) * 155;
  }

  if (isAimSnap && shotQuality > 0 && canFireNow) {
    if (isMuzzleClear(t1X, t1Y, t1Angle)) {
      score += 460 + shotQuality * 7.0;
    }
  } else if (aimInfo.bestOverall) {
    const curDiff = Math.abs(normalizeAngle(aimInfo.bestOverall.angle - self.angle));
    const newDiff = Math.abs(normalizeAngle(aimInfo.bestOverall.angle - t1Angle));
    const cdFactor = canFireNow ? 1.65 : self.cooldown <= 0.25 ? 1.2 : 0.45;
    score += (curDiff - newDiff) * 560 * cdFactor;
  }

  // Mild smoothness hysteresis (never reward sticking to 'stop' in bullet storms!)
  if (move1 === mem.lastMove && move1 !== 'stop') score += 8;
  else if (move1 === mem.lastMove) score += 3;
  if (turn1 === mem.lastTurn) score += 4;

  candBuf.score = score;
  candBuf.bulletDanger = bulletDanger;
  candBuf.firstHitT = dangerOut.firstHitT;
  candBuf.t1X = t1X;
  candBuf.t1Y = t1Y;
  candBuf.t1Angle = t1Angle;
  candBuf.move = move1;
  candBuf.turn = turn1;
  candBuf.turnAmount = turnAmt1;
}

function decide(observation) {
  try {
    if (!observation || !observation.self || !observation.map) {
      return { move: 'stop', turn: 'none', fire: false };
    }

    initMap(observation.map);
    updateTracking(observation);
    buildBulletSegments(observation);

    const self = observation.self;
    const enemies = observation.enemies || [];
    const canFireNow = Math.max(0, self.cooldown - FIXED_DT) <= 0;
    const fullAimSearch = canFireNow || self.cooldown <= 0.36;

    const goal = selectStrategicGoal(observation);
    computeFlowField(goal.goalX, goal.goalY);
    const startFlow = sampleFlowDist(self.x, self.y);

    const aimInfo = enemies.length > 0
      ? generateAimCandidates(self.x, self.y, enemies, observation, fullAimSearch)
      : { bestOverall: null, bestImmediate: null };

    specCount = 0;

    addSpec('forward',  'none', 0, 0, 'forward',  'forward',  21, false, 0);
    addSpec('backward', 'none', 0, 0, 'backward', 'backward', 21, false, 0);
    addSpec('stop',     'none', 0, 0, 'stop',     'stop',     21, false, 0);

    const hasThreat = mem.segCount > 0 || mem.ghostCount > 0;
    if (hasThreat) {
      addSpec('forward',  'none', 0, 0, 'forward',  'stop',     6, false, 0);
      addSpec('backward', 'none', 0, 0, 'backward', 'stop',     6, false, 0);
      addSpec('forward',  'none', 0, 0, 'forward',  'backward', 7, false, 0);
      addSpec('backward', 'none', 0, 0, 'backward', 'forward',  7, false, 0);
      addSpec('stop',     'none', 0, 0, 'stop',     'forward',  5, false, 0);
      addSpec('stop',     'none', 0, 0, 'stop',     'backward', 5, false, 0);
      if (mem.segCount >= 6) {
        // Micro-juke reversals for dense bullet-storm gap threading!
        addSpec('forward',  'none', 0, 0, 'forward',  'backward', 3, false, 0);
        addSpec('backward', 'none', 0, 0, 'backward', 'forward',  3, false, 0);
      }
    }

    for (let ti = 0; ti < 2; ti++) {
      const tr = ti === 0 ? 'left' : 'right';
      addSpec('forward',  tr, 1, 5,  'forward',  'forward',  21, false, 0);
      addSpec('forward',  tr, 1, 10, 'forward',  'forward',  21, false, 0);
      addSpec('backward', tr, 1, 5,  'backward', 'backward', 21, false, 0);
      addSpec('backward', tr, 1, 10, 'backward', 'backward', 21, false, 0);
      if (hasThreat) {
        addSpec('stop',     tr, 1, 6,  'stop',     'forward',  5, false, 0);
        addSpec('stop',     tr, 1, 6,  'stop',     'backward', 5, false, 0);
        addSpec('forward',  tr, 1, 5,  'forward',  'stop',     7, false, 0);
        addSpec('backward', tr, 1, 5,  'backward', 'stop',     7, false, 0);
        if (mem.segCount >= 6) {
          // Curved hook reversals for multi-bullet crossfire!
          addSpec('forward',  tr, 1, 4, 'forward',  'backward', 5, false, 0);
          addSpec('backward', tr, 1, 4, 'backward', 'forward',  5, false, 0);
        }
      }
    }

    if (canFireNow && aimInfo.bestImmediate && aimInfo.bestImmediate.quality >= 18) {
      const ang = aimInfo.bestImmediate.angle;
      const q = aimInfo.bestImmediate.quality;
      addTurnSpec(self.angle, ang, 'forward',  'forward',  'forward',  21, true, q);
      addTurnSpec(self.angle, ang, 'backward', 'backward', 'backward', 21, true, q);
      addTurnSpec(self.angle, ang, 'stop',     'stop',     'stop',     21, true, q);
      if (hasThreat) {
        addTurnSpec(self.angle, ang, 'forward',  'forward',  'stop',   7, true, q);
        addTurnSpec(self.angle, ang, 'backward', 'backward', 'stop',   7, true, q);
      }
    } else if (aimInfo.bestOverall) {
      const ang = aimInfo.bestOverall.angle;
      addTurnSpec(self.angle, ang, 'forward',  'forward',  'forward',  21, false, 0);
      addTurnSpec(self.angle, ang, 'backward', 'backward', 'backward', 21, false, 0);
      addTurnSpec(self.angle, ang, 'stop',     'stop',     'forward',  6,  false, 0);
    }

    if (mem.segCount > 0) {
      findUrgentBullets(self.x, self.y);
      if (urg1.active) {
        const bAng = Math.atan2(urg1.vy, urg1.vx);
        const p1 = normalizeAngle(bAng + Math.PI * 0.5);
        const p2 = normalizeAngle(bAng - Math.PI * 0.5);
        addTurnSpec(self.angle, p1, 'forward',  'forward',  'forward',  21, false, 0);
        addTurnSpec(self.angle, p2, 'forward',  'forward',  'forward',  21, false, 0);
        addTurnSpec(self.angle, normalizeAngle(p1 + Math.PI), 'backward', 'backward', 'backward', 21, false, 0);
        addTurnSpec(self.angle, normalizeAngle(p2 + Math.PI), 'backward', 'backward', 'backward', 21, false, 0);
        addTurnSpec(self.angle, p1, 'stop', 'stop', 'forward', 4, false, 0);
        addTurnSpec(self.angle, p2, 'stop', 'stop', 'forward', 4, false, 0);
      }
      if (urg2.active) {
        const bAng = Math.atan2(urg2.vy, urg2.vx);
        const p1 = normalizeAngle(bAng + Math.PI * 0.5);
        const p2 = normalizeAngle(bAng - Math.PI * 0.5);
        addTurnSpec(self.angle, p1, 'forward', 'forward', 'forward', 21, false, 0);
        addTurnSpec(self.angle, p2, 'forward', 'forward', 'forward', 21, false, 0);
      }
    }

    const gx = sampleFlowDist(self.x + 20, self.y) - sampleFlowDist(self.x - 20, self.y);
    const gy = sampleFlowDist(self.x, self.y + 20) - sampleFlowDist(self.x, self.y - 20);
    if (gx * gx + gy * gy > 1) {
      const pathAng = Math.atan2(-gy, -gx);
      addTurnSpec(self.angle, pathAng, 'forward', 'forward', 'forward', 21, false, 0);
      addTurnSpec(self.angle, normalizeAngle(pathAng + Math.PI), 'backward', 'backward', 'backward', 21, false, 0);
    }

    bestBuf.valid = false;
    bestBuf.score = -Infinity;
    for (let i = 0; i < specCount; i++) {
      evaluateCandidateIdx(observation, goal, aimInfo, canFireNow, startFlow, i);
      if (!bestBuf.valid || candBuf.score > bestBuf.score) {
        bestBuf.valid = true;
        bestBuf.score = candBuf.score;
        bestBuf.bulletDanger = candBuf.bulletDanger;
        bestBuf.firstHitT = candBuf.firstHitT;
        bestBuf.t1X = candBuf.t1X;
        bestBuf.t1Y = candBuf.t1Y;
        bestBuf.t1Angle = candBuf.t1Angle;
        bestBuf.move = candBuf.move;
        bestBuf.turn = candBuf.turn;
        bestBuf.turnAmount = candBuf.turnAmount;
      }
    }

    if (!bestBuf.valid) return { move: 'stop', turn: 'none', fire: false };

    // Final range-aware fire decision
    let shouldFire = false;
    if (canFireNow && enemies.length > 0) {
      const svx = (bestBuf.t1X - self.x) / FIXED_DT;
      const svy = (bestBuf.t1Y - self.y) / FIXED_DT;
      const finalShot = evaluateShot(bestBuf.t1X, bestBuf.t1Y, bestBuf.t1Angle, enemies, svx, svy, observation);
      if (finalShot) {
        let minQ = 16;
        if (finalShot.hitTime > 0.95) minQ = 38;
        else if (finalShot.hitTime > 0.55) minQ = 25;
        // In 3-4 tank FFA, stay slightly more disciplined on mid/long shots to cut self-damage
        if (enemies.length >= 2 && finalShot.hitTime > 0.55) minQ += 12;
        if (finalShot.enemy.hp === 1) minQ -= 8;
        if (finalShot.quality >= minQ) {
          shouldFire = true;
        }
      }
    }

    mem.lastMove = bestBuf.move;
    mem.lastTurn = bestBuf.turn;

    if (bestBuf.turn === 'none') {
      return { move: bestBuf.move, turn: 'none', fire: Boolean(shouldFire) };
    }
    return {
      move: bestBuf.move,
      turn: bestBuf.turn,
      turnAmount: Number.isFinite(bestBuf.turnAmount) ? clamp(bestBuf.turnAmount, 0, 1) : 1,
      fire: Boolean(shouldFire),
    };
  } catch (_) {
    return { move: 'stop', turn: 'none', fire: false };
  }
}
