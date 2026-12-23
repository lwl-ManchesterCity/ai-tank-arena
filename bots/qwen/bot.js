"use strict";

const { abs, atan2, min, max, sign, sqrt, floor, ceil, cos, sin, hypot, PI } = Math;
const TURN = PI * 1.6 / 30;
const BODY = 17;
const SHELL = 3;
const IMPACT = BODY + SHELL;
const MUZZLE = IMPACT + 0.01;
const DRIVE = 3;
const SPEED = 10;
const LOOK = 22;
const CELL = 20;
const STOP = { move: "stop", turn: "none", fire: false };
const wrap = (a) => atan2(sin(a), cos(a));
const clamp = (v, lo, hi) => max(lo, min(v, hi));

let M = null;
let T = null;

function syncTerrain(map) {
  const walls = map.obstacles;
  if (T && T.width === map.width && T.height === map.height &&
      T.walls.length === walls.length &&
      T.walls.every((w, i) => w.x === walls[i].x && w.y === walls[i].y &&
        w.r === walls[i].x + walls[i].width && w.b === walls[i].y + walls[i].height)) return;
  const solid = walls.map(w => ({ x: w.x, y: w.y, r: w.x + w.width, b: w.y + w.height }));
  T = {
    width: map.width, height: map.height, walls: solid,
    reflectors: solid.map(w => ({ x: w.x - SHELL, y: w.y - SHELL, r: w.r + SHELL, b: w.b + SHELL })),
    grid: null
  };
}

function clearance(x, y) {
  let best = min(x, y, T.width - x, T.height - y);
  for (const w of T.walls) {
    const dx = max(w.x - x, x - w.r, 0);
    const dy = max(w.y - y, y - w.b, 0);
    if (dx < best && dy < best) best = min(best, sqrt(dx * dx + dy * dy));
  }
  return best;
}

function open(x, y, radius, walls) {
  if (x < radius || y < radius || x > T.width - radius || y > T.height - radius) return false;
  const sq = radius * radius;
  const list = walls || T.walls;
  for (const w of list) {
    const dx = x < w.x ? w.x - x : x > w.r ? x - w.r : 0;
    if (dx >= radius) continue;
    const dy = y < w.y ? w.y - y : y > w.b ? y - w.b : 0;
    if (dx * dx + dy * dy < sq) return false;
  }
  return true;
}

function wallHit(x, y, vx, vy, span, bounds) {
  let end = span, mask = 0;
  const tx = vx ? ((vx > 0 ? T.width - SHELL : SHELL) - x) / vx : Infinity;
  const ty = vy ? ((vy > 0 ? T.height - SHELL : SHELL) - y) / vy : Infinity;
  if (bounds && tx >= -1e-9 && tx <= end) { end = max(0, tx); mask = 1; }
  if (bounds && ty >= -1e-9 && ty <= end + 1e-9) {
    mask = abs(end - ty) <= 1e-9 ? mask | 2 : 2;
    end = max(0, min(end, ty));
  }
  const ix = vx ? 1 / vx : 0, iy = vy ? 1 / vy : 0;
  for (const w of T.reflectors) {
    if ((!vx && (x < w.x || x > w.r)) || (!vy && (y < w.y || y > w.b))) continue;
    const left = vx ? ((vx > 0 ? w.x : w.r) - x) * ix : -Infinity;
    const top = vy ? ((vy > 0 ? w.y : w.b) - y) * iy : -Infinity;
    const enter = max(left, top);
    if (enter < -1e-9 || enter > end) continue;
    const right = vx ? ((vx > 0 ? w.r : w.x) - x) * ix : Infinity;
    const bottom = vy ? ((vy > 0 ? w.b : w.y) - y) * iy : Infinity;
    if (enter > min(right, bottom) || min(right, bottom) < 0) continue;
    end = max(0, enter);
    mask = (left >= top - 1e-9 ? 1 : 0) | (top >= left - 1e-9 ? 2 : 0);
  }
  return { end, mask };
}

function visible(x, y, u, v) {
  for (const w of T.reflectors) {
    if (x >= w.x && x <= w.r && y >= w.y && y <= w.b) return false;
  }
  return wallHit(x, y, u - x, v - y, 1, false).mask === 0;
}

function trace(x, y, vx, vy, horizon) {
  const legs = [];
  let start = 0;
  for (let i = 0; i < 14 && start < horizon; i++) {
    const hit = wallHit(x, y, vx, vy, horizon - start, true);
    const end = start + hit.end;
    legs.push({ x, y, vx, vy, start, end, reflected: i > 0 });
    if (!hit.mask) return legs;
    x += vx * hit.end;
    y += vy * hit.end;
    if (hit.mask & 1) vx = -vx;
    if (hit.mask & 2) vy = -vy;
    x += sign(vx) * 1e-7;
    y += sign(vy) * 1e-7;
    start = end;
  }
  return legs;
}

function miss2(x, y, vx, vy, t) {
  const s2 = vx * vx + vy * vy;
  const at = s2 > 1e-12 ? clamp(-(x * vx + y * vy) / s2, 0, t) : 0;
  const dx = x + vx * at, dy = y + vy * at;
  return dx * dx + dy * dy;
}

function buildGrid() {
  const cols = ceil(T.width / CELL), rows = ceil(T.height / CELL);
  const pass = new Uint8Array(cols * rows), links = new Uint8Array(pass.length);
  const cx = i => (i % cols + 0.5) * CELL;
  const cy = i => (floor(i / cols) + 0.5) * CELL;
  for (let i = 0; i < pass.length; i++) pass[i] = open(cx(i), cy(i), BODY + 2) ? 1 : 0;
  for (let i = 0; i < pass.length; i++) {
    if (!pass[i]) continue;
    if (i % cols !== 0 && pass[i - 1] && open(cx(i) - CELL / 2, cy(i), BODY + 2)) {
      links[i] |= 1; links[i - 1] |= 2;
    }
    if (i >= cols && pass[i - cols] && open(cx(i), cy(i) - CELL / 2, BODY + 2)) {
      links[i] |= 4; links[i - cols] |= 8;
    }
  }
  T.grid = { cols, rows, pass, links, cx, cy };
}

function nearestCell(grid, x, y) {
  const col = clamp(floor(x / CELL), 0, grid.cols - 1);
  const row = clamp(floor(y / CELL), 0, grid.rows - 1);
  let best = -1, bestD = Infinity;
  for (let j = max(0, row - 2); j <= min(grid.rows - 1, row + 2); j++) {
    for (let k = max(0, col - 2); k <= min(grid.cols - 1, col + 2); k++) {
      const i = j * grid.cols + k;
      if (!grid.pass[i]) continue;
      const d = (grid.cx(i) - x) ** 2 + (grid.cy(i) - y) ** 2;
      if (d < bestD) { best = i; bestD = d; }
    }
  }
  return best;
}

function routeHeading(me, gx, gy, key, tick) {
  if (!T.grid) buildGrid();
  const grid = T.grid;
  const goal = nearestCell(grid, gx, gy), start = nearestCell(grid, me.x, me.y);
  if (goal < 0 || start < 0) return atan2(gy - me.y, gx - me.x);
  if (!M.route || M.route.key !== key || (M.route.goal !== goal && tick - M.route.tick >= 6)) {
    const dist = new Int16Array(grid.pass.length).fill(-1);
    const queue = new Int16Array(grid.pass.length);
    const offsets = [-1, 1, -grid.cols, grid.cols];
    let head = 0, tail = 1;
    dist[goal] = 0; queue[0] = goal;
    while (head < tail) {
      const c = queue[head++];
      for (let k = 0; k < 4; k++) {
        if (!(grid.links[c] & (1 << k))) continue;
        const n = c + offsets[k];
        if (dist[n] >= 0) continue;
        dist[n] = dist[c] + 1;
        queue[tail++] = n;
      }
    }
    M.route = { dist, goal, tick, key };
  }
  const dist = M.route.dist;
  let waypoint = start, best = -Infinity;
  const sr = floor(start / grid.cols), sc = start % grid.cols;
  for (let j = max(0, sr - 4); j <= min(grid.rows - 1, sr + 4); j++) {
    for (let i = max(0, sc - 4); i <= min(grid.cols - 1, sc + 4); i++) {
      const c = j * grid.cols + i;
      if (dist[c] < 0 || dist[c] >= dist[start]) continue;
      const dx = grid.cx(c) - me.x, dy = grid.cy(c) - me.y;
      const length = hypot(dx, dy);
      const score = (dist[start] - dist[c]) - length / 75;
      if (score <= best || length < 5) continue;
      const n = ceil(length / 8);
      let valid = true;
      for (let s = 1; s <= n; s++) {
        if (!open(me.x + dx * s / n, me.y + dy * s / n, BODY + 0.5)) { valid = false; break; }
      }
      if (valid) { best = score; waypoint = c; }
    }
  }
  if (waypoint === start && hypot(grid.cx(start) - me.x, grid.cy(start) - me.y) < 5) {
    return atan2(gy - me.y, gx - me.x);
  }
  return atan2(grid.cy(waypoint) - me.y, grid.cx(waypoint) - me.x);
}

function synchronize(me, tick) {
  if (!M || tick <= M.tick || tick - M.tick > 6) {
    M = { enemies: new Map(), lag: 0, drive: 0, delta: 0, previous: 0, tick: tick - 1,
          mode: "fight", modeTick: -99, myDamage: 0, takenHits: 0, deadLoss: 0,
          prevBullets: new Map(), prevHp: new Map(), prevMyHp: undefined,
          wait: 0, route: null, plan: null, fire: false };
  } else if (tick === M.tick + 1) {
    const actual = wrap(me.angle - M.angle);
    if (abs(M.delta - M.previous) > 0.001) {
      if (abs(actual - M.previous) < 1e-5) M.lag = 1;
      if (abs(actual - M.delta) < 1e-5) M.lag = 0;
    }
  } else {
    M.drive = M.delta = M.previous = 0;
    M.lag = 0;
    M.plan = null;
    M.route = null;
  }
  M.tick = tick;
  M.angle = me.angle;
}

function canDrive(x, y, enemies, walls) {
  if (!open(x, y, BODY, walls)) return false;
  for (const e of enemies) {
    if ((x - e.x) ** 2 + (y - e.y) ** 2 < 4 * BODY * BODY) return false;
  }
  return true;
}

function pendingPose(me, enemies) {
  if (!M.lag) return me;
  const angle = wrap(me.angle + M.delta);
  const x = me.x + DRIVE * M.drive * cos(angle);
  const y = me.y + DRIVE * M.drive * sin(angle);
  const moved = canDrive(x, y, enemies);
  return { angle, hp: me.hp, x: moved ? x : me.x, y: moved ? y : me.y,
    cooldown: M.fire ? 0.6 : max(0, me.cooldown - 1 / 30) };
}

function track(input, me, tick, bullets, selfId) {
  const tracks = new Map();
  const seen = new Set();
  for (const b of bullets) seen.add(b.id);
  for (const [id, b] of M.prevBullets) {
    if (seen.has(id) || b.ownerId !== selfId) continue;
    let credited = false;
    for (const raw of input) {
      const lastHp = M.prevHp.get(raw.id);
      if (lastHp !== undefined && raw.hp < lastHp && hypot(b.x - raw.x, b.y - raw.y) < 40) {
        M.myDamage++; credited = true; break;
      }
    }
  }
  M.prevBullets = new Map();
  for (const b of bullets) M.prevBullets.set(b.id, b);
  for (const raw of input) M.prevHp.set(raw.id, raw.hp);

  for (const raw of input) {
    const last = M.enemies.get(raw.id);
    const gap = last ? tick - last.tick : 0;
    let vx = gap ? (raw.x - last.raw.x) / gap : 0;
    let vy = gap ? (raw.y - last.raw.y) / gap : 0;
    if (vx * vx + vy * vy > DRIVE * DRIVE + 0.01) vx = vy = 0;
    const stable = last && vx * last.vx + vy * last.vy > 6 ? last.stable + gap : 0;
    const x = raw.x + M.lag * vx, y = raw.y + M.lag * vy;
    const range = hypot(x - me.x, y - me.y);
    let fired = last ? last.fired : -Infinity;
    const ux = cos(raw.angle), uy = sin(raw.angle);
    for (const b of bullets) {
      if (b.ownerId !== raw.id) continue;
      if (abs(b.x - raw.x - (MUZZLE + SPEED) * ux) < 0.01 &&
          abs(b.y - raw.y - (MUZZLE + SPEED) * uy) < 0.01 &&
          b.vx * ux + b.vy * uy > 299.99) { fired = tick - 1; break; }
    }
    const reload = max(0, fired + 18 - tick - M.lag);
    const turn = gap ? wrap(raw.angle - last.raw.angle) / gap : 0;
    const curve = stable && last.turn * turn > 0 ? (last.turn + turn) / 2 : 0;
    tracks.set(raw.id, {
      raw, tick, x, y, vx, vy, stable, range, fired, reload, turn, curve, id: raw.id, hp: raw.hp,
      clear: visible(me.x, me.y, x, y),
      bearing: atan2(y - me.y, x - me.x),
      facing: abs(wrap(atan2(me.y - y, me.x - x) - raw.angle))
    });
  }
  for (const [id, last] of M.enemies) {
    if (!tracks.has(id)) M.deadLoss += 4 - last.raw.hp;
  }
  M.enemies = tracks;
  return [...tracks.values()];
}

function intercept(me, e, bankLength) {
  let dx = e.x - me.x, dy = e.y - me.y;
  const bend = e.curve * min(2.5, e.range / 24);
  const vx = e.vx * cos(bend) - e.vy * sin(bend);
  const vy = e.vy * cos(bend) + e.vx * sin(bend);
  const trust = (0.52 + 0.48 * min(1, e.stable / 7)) *
    (1 - min(0.25, abs(bend) * 0.6)) * clamp(1.24 - e.range / 700, 0.62, 1);
  let t = 0;
  for (let i = 0; i < (bankLength ? 1 : 3); i++) {
    const length = bankLength || hypot(dx, dy);
    t = min(36, max(1, (length - MUZZLE) / SPEED + 0.5)) * trust;
    dx = e.x - me.x + t * vx;
    dy = e.y - me.y + t * vy;
  }
  for (let step = min(t, 3); step <= t; step = min(step + 3, t)) {
    if (!open(e.x + vx * step, e.y + vy * step, BODY)) { t = max(0, step - 3); break; }
    if (step === t) break;
  }
  return { x: e.x + vx * t, y: e.y + vy * t };
}

function bankShot(me, p) {
  let best = null, cost = Infinity;
  function mirror(vertical, face, lo, hi) {
    const a = vertical ? me.x : me.y;
    const b = vertical ? p.x : p.y;
    if ((a - face) * (b - face) <= 0) return;
    const u = vertical ? me.y : me.x;
    const v = vertical ? p.y : p.x;
    const span = 2 * face - a - b;
    const f = (face - a) / span;
    const cross = u + (v - u) * f;
    if (cross < lo + 3 || cross > hi - 3) return;
    const length = hypot(span, v - u);
    if (length > 620 || length * f < MUZZLE + 4) return;
    const dx = vertical ? span : v - u, dy = vertical ? v - u : span;
    const angle = atan2(dy, dx);
    const score = length + 50 * abs(wrap(angle - me.angle));
    if (score >= cost) return;
    const hit = wallHit(me.x, me.y, dx, dy, 1, true);
    if (hit.mask !== (vertical ? 1 : 2) || abs(hit.end - f) > 1e-6) return;
    const x = me.x + dx * (f - 1e-6), y = me.y + dy * (f - 1e-6);
    if (!visible(x, y, p.x, p.y)) return;
    cost = score;
    best = { angle, length, bank: true };
  }
  mirror(true, SHELL, 0, T.height);
  mirror(true, T.width - SHELL, 0, T.height);
  mirror(false, SHELL, 0, T.width);
  mirror(false, T.height - SHELL, 0, T.width);
  for (const w of T.reflectors) {
    mirror(true, me.x < w.x ? w.x : w.r, w.y, w.b);
    mirror(false, me.y < w.y ? w.y : w.b, w.x, w.r);
  }
  return best;
}

function selectTarget(me, enemies, ctx) {
  let best = null, cost = Infinity;
  for (const e of enemies) {
    const p = intercept(me, e);
    if (visible(me.x, me.y, p.x, p.y)) {
      e.aim = { angle: atan2(p.y - me.y, p.x - me.x), length: hypot(p.x - me.x, p.y - me.y), bank: false };
    } else if (e.clear) {
      e.aim = { angle: e.bearing, length: e.range, bank: false };
    } else if (e.range < 600) {
      const first = bankShot(me, p);
      e.aim = first && first.length > e.range + 40 && e.stable >= 3
        ? bankShot(me, intercept(me, e, first.length)) : first;
    }
    const turn = abs(wrap((e.aim ? e.aim.angle : e.bearing) - me.angle));
    const distance = e.aim ? e.aim.length * 0.6 + e.range * 0.4 : e.range;
    let score = distance + turn * 42 + (e.aim ? (e.aim.bank ? 85 : 0) : 235)
      - (e.clear ? e.reload * 1.4 : 0) + e.hp * 43 - (e.id === M.target ? 49 : 0)
      - (e.clear && e.range < 180 ? 90 : 0);
    if (e.hp === 1) score -= 55;
    if (ctx.zoneHolder === e.id && ctx.zoneWanted) score -= 70;
    if (score < cost) { cost = score; best = e; }
  }
  M.target = best ? best.id : null;
  return best;
}

function incoming(bullets, me) {
  const horizon = LOOK + M.lag;
  const nearby = [];
  const reach = (SPEED + DRIVE) * horizon + 34;
  for (const b of bullets) {
    const d2 = (me.x - b.x) ** 2 + (me.y - b.y) ** 2;
    if (d2 < reach * reach) nearby.push({ b, d2 });
  }
  if (nearby.length > 48) {
    nearby.sort((a, b) => a.d2 - b.d2);
    nearby.length = 48;
  }
  const threats = [];
  for (const { b } of nearby) {
    const legs = trace(b.x, b.y, b.vx / 30, b.vy / 30, horizon);
    const segments = [];
    let priority = Infinity;
    for (const p of legs) {
      const rx = p.x - me.x, ry = p.y - me.y;
      if (miss2(rx, ry, p.vx, p.vy, p.end - p.start) > (34 + DRIVE * p.end) ** 2) continue;
      for (let k = max(M.lag, floor(p.start)); k < p.end; k++) {
        const t = max(p.start, k);
        const dt = min(p.end, k + 1) - t;
        const x = p.x + p.vx * (t - p.start), y = p.y + p.vy * (t - p.start);
        const i = k + 1 - M.lag;
        const d2 = miss2(x - me.x, y - me.y, p.vx, p.vy, dt);
        if (d2 > (34 + i * DRIVE) ** 2) continue;
        priority = min(priority, i + max(0, sqrt(d2) - IMPACT) * 0.45);
        segments.push({ i, x, y, vx: p.vx, vy: p.vy, dt });
      }
    }
    if (segments.length) threats.push({ segments, priority });
  }
  threats.sort((a, b) => a.priority - b.priority);
  return threats.slice(0, 18);
}

const pathX = new Float64Array(LOOK + 1);
const pathY = new Float64Array(LOOK + 1);
const chosenX = new Float64Array(LOOK + 1);
const chosenY = new Float64Array(LOOK + 1);

function pathRisk(threats) {
  let total = 0;
  for (const threat of threats) {
    let peak = 0;
    for (const s of threat.segments) {
      const x = s.x - pathX[s.i], y = s.y - pathY[s.i];
      if (abs(x) > 44 || abs(y) > 44) continue;
      const d2 = miss2(x, y, s.vx, s.vy, s.dt);
      if (d2 > 34 * 34) continue;
      const d = sqrt(d2);
      const urgency = 1 / (1 + 0.013 * s.i * s.i);
      if (d <= IMPACT) { peak = 10 + (22 + (IMPACT - d) * 0.4) * urgency; break; }
      peak = max(peak, (34 - d) ** 2 * 0.026 * urgency);
    }
    total += peak;
  }
  return total;
}

function steer(me, enemies, target, threats, ctx, tick) {
  const aim = target ? target.aim : null;
  const ready = me.cooldown <= 1 / 30;
  const mode = ctx.mode;
  let heading, navigating, standOff = 0, goalX = 0, goalY = 0;
  const flanked = enemies.some(e => e !== target && e.clear && e.range < 300);
  const assault = ctx.assault;
  if (mode === "repair") {
    goalX = ctx.pack.x; goalY = ctx.pack.y;
    heading = visible(me.x, me.y, goalX, goalY) ? atan2(goalY - me.y, goalX - me.x)
      : routeHeading(me, goalX, goalY, "pack" + ctx.pack.id, tick);
    navigating = true;
  } else if (mode === "hold" || mode === "take") {
    goalX = ctx.zone.x; goalY = ctx.zone.y;
    const dz = hypot(me.x - goalX, me.y - goalY);
    heading = dz < 30 ? me.angle : visible(me.x, me.y, goalX, goalY)
      ? atan2(goalY - me.y, goalX - me.x) : routeHeading(me, goalX, goalY, "zone", tick);
    navigating = dz >= 30;
  } else if (mode === "safe") {
    let cx = 0, cy = 0, n = 0;
    for (const e of enemies) { if (e.range < 500) { cx += e.x; cy += e.y; n++; } }
    if (n) {
      const away = atan2(me.y - cy / n, me.x - cx / n);
      goalX = clamp(me.x + cos(away) * 180, 60, T.width - 60);
      goalY = clamp(me.y + sin(away) * 180, 60, T.height - 60);
    } else { goalX = me.x; goalY = me.y; }
    heading = routeHeading(me, goalX, goalY, "safe", tick);
    navigating = true;
  } else {
    const opening = !flanked && me.hp > 1 && target && (target.reload > 9 || target.facing > 2.1);
    standOff = (me.hp === 1 && !assault) || flanked ? 224 : assault ? 110 : opening ? 138 : 184;
    heading = target && target.clear ? target.bearing
      : target ? routeHeading(me, target.x, target.y, "t" + target.id, tick) : me.angle;
    navigating = !target || !target.clear;
  }
  const ux = cos(heading), uy = sin(heading);
  const reach = LOOK * DRIVE;
  const pad = reach + BODY;
  const localWalls = T.walls.filter(w => w.x <= me.x + pad && w.r >= me.x - pad &&
    w.y <= me.y + pad && w.b >= me.y - pad);
  const localTanks = enemies.filter(e => e.range <= reach + BODY * 2);
  const assigned = aim ? aim.angle : heading;
  const turnNeed = abs(wrap(assigned - me.angle));
  let wantAim = !aim ? 0.2 : (ready ? 2.6 : me.cooldown < 0.22 ? 1.5 : 0.5);
  if (mode === "repair") wantAim *= 0.5;
  if (mode === "safe") wantAim *= 0.4;
  const riskW = mode === "safe" ? 1.7 : assault ? 0.75 : 1;
  let best = null, value = -Infinity;

  function consider(facing, drive, change, next, exit) {
    change = change || 0; next = next === undefined ? drive : next; exit = exit === undefined ? facing : exit;
    let x = me.x, y = me.y, angle = me.angle;
    let error = wrap(facing - angle);
    const delta = clamp(error, -TURN, TURN);
    let blocked = 0, dx = 0, dy = 0;
    for (let i = 1; i <= LOOK; i++) {
      if (change && i === change + 1 && exit !== facing) error = wrap(exit - angle);
      const correction = clamp(error, -TURN, TURN);
      error -= correction;
      angle += correction;
      if (i === 1 || correction !== 0) { dx = DRIVE * cos(angle); dy = DRIVE * sin(angle); }
      const gear = change && i > change ? next : drive;
      if (gear) {
        const nx = x + dx * gear, ny = y + dy * gear;
        if (canDrive(nx, ny, localTanks, localWalls)) { x = nx; y = ny; }
        else if (i === 1) return;
        else blocked++;
      }
      pathX[i] = x; pathY[i] = y;
    }
    const risk = pathRisk(threats);
    const moved = hypot(x - me.x, y - me.y);
    const remaining = abs(wrap(assigned - me.angle - delta));
    const aimNow = aim && ready && remaining < 1e-6;
    let score = -risk * riskW + min(moved, 45) * 0.006 - blocked * 0.026;
    score -= max(0, 39 - clearance(x, y)) * 0.028;
    score += wantAim * (turnNeed - remaining);
    if (aimNow) score += aim.bank ? 0.63 : 0.97;
    if (mode === "hold" || mode === "take") {
      const endD = hypot(x - ctx.zone.x, y - ctx.zone.y);
      const startD = hypot(me.x - ctx.zone.x, me.y - ctx.zone.y);
      if (endD <= ctx.zone.radius - 4) score += 0.9;
      if (startD > ctx.zone.radius - 4) score += (startD - endD) * 0.02;
      else score -= max(0, endD - startD) * 0.03;
    } else if (mode === "repair") {
      const endD = hypot(x - ctx.pack.x, y - ctx.pack.y);
      if (endD <= ctx.pack.radius - 2) score += 1.3;
      score += ((x - me.x) * ux + (y - me.y) * uy) * 0.022;
    } else if (navigating) {
      score += ((x - me.x) * ux + (y - me.y) * uy) * 0.019;
    } else if (target) {
      const dist = hypot(target.x - x, target.y - y);
      score += (abs(target.range - standOff) - abs(dist - standOff)) * 0.011;
    }
    for (const e of enemies) {
      if (e.range > 340) continue;
      const dist = hypot(e.x - x, e.y - y);
      const exposed = e.clear && e.facing < 1.2 && e.reload < 9;
      const radius = exposed ? 173 : e.clear ? (e.reload > 9 ? 121 : 141) : 93;
      score -= max(0, radius - dist) * (exposed ? 0.037 : 0.018);
      if (exposed) {
        const side = abs((x - me.x) * (e.y - me.y) - (y - me.y) * (e.x - me.x)) / e.range;
        score += min(36, side) * (e.range < 210 ? 0.014 : 0.006);
      }
      if (e !== target && e.clear && dist < 225 && !visible(x, y, e.x, e.y)) score += 0.32;
    }
    if (drive === M.drive) score += 0.055;
    if (delta * M.delta < 0) score -= 0.035;
    if (score <= value) return;
    value = score;
    if (ready && aim) { chosenX.set(pathX); chosenY.set(pathY); }
    best = { delta, drive, facing, change, next, exit, risk, x: pathX[1], y: pathY[1] };
  }

  const last = M.plan;
  if (last) {
    if (last.change === 1) consider(last.exit, last.next);
    else consider(last.facing, last.drive, max(0, last.change - 1), last.next, last.exit);
  }
  for (const drive of [1, -1, 0]) {
    consider(assigned, drive);
    if (drive) {
      consider(me.angle, drive);
      consider(drive > 0 ? heading : heading + PI, drive);
      for (const offset of [-1.65, -0.85, -0.42, 0.42, 0.85, 1.65]) {
        consider(me.angle + offset, drive);
      }
    }
  }
  if (best && best.risk > 0.32) {
    for (const offset of [-1.9, 0, 1.9]) {
      const facing = me.angle + offset;
      for (const drive of [-1, 1]) {
        consider(facing, 0, 3, drive);
        consider(facing, drive, 5, 0);
        for (const change of [2, 5, 8, 11]) consider(facing, drive, change, -drive);
      }
    }
  }
  if (best && best.risk > 0.8) {
    const first = best;
    for (const cut of [3, 7, 11]) {
      for (const side of [-1, 1]) {
        const out = me.angle + side * 1.8;
        consider(first.facing, first.drive, cut, 1, out);
        consider(first.facing, first.drive, cut, -1, out);
        for (const gear of [1, -1]) {
          consider(out, gear, cut, gear, me.angle - side * 1.2);
          consider(out, gear, cut, -gear, me.angle - side * 1.2);
        }
      }
    }
  }
  return best || { delta: 0, drive: 0, facing: me.angle, change: 0, next: 0, exit: me.angle, risk: 0, x: me.x, y: me.y };
}

function shouldFire(me, target, plan, ctx) {
  const aim = target ? target.aim : null;
  if (!aim || me.cooldown > 1 / 30 || aim.length > 680) return false;
  const uncertain = (target.stable < 4 && target.vx ** 2 + target.vy ** 2 > 1) ||
    abs(target.curve) > 0.08;
  if (uncertain && aim.length > (aim.bank ? 235 : 290) && M.wait < 6) return false;
  const angle = me.angle + plan.delta;
  const error = abs(wrap(aim.angle - angle));
  if (error * aim.length > (aim.bank ? 0.01 : 10)) return false;
  const ux = cos(angle), uy = sin(angle);
  const x = plan.x, y = plan.y;
  const mx = x + MUZZLE * ux, my = y + MUZZLE * uy;
  if (mx < SHELL || my < SHELL || mx > T.width - SHELL || my > T.height - SHELL ||
      !visible(x, y, mx, my)) return false;
  const travel = (aim.length - MUZZLE - DRIVE * plan.drive) / SPEED;
  const camping = ctx.mode === "hold" || ctx.mode === "take";
  const horizon = camping ? 90 : max(90, travel + 1);
  const legs = trace(mx, my, SPEED * ux, SPEED * uy, horizon);
  const last = legs[aim.bank ? 1 : 0];
  if (!last || last.start > travel || last.end < travel - 0.01) return false;
  for (const p of legs) {
    if (!p.reflected) continue;
    if (camping && miss2(p.x - ctx.zone.x, p.y - ctx.zone.y, p.vx, p.vy, p.end - p.start) < 34 * 34) return false;
    if (p.start > 28) {
      const lateR = camping ? 30 : 26;
      if (miss2(p.x - x, p.y - y, p.vx, p.vy, p.end - p.start) < lateR * lateR) return false;
      continue;
    }
    const d2 = miss2(p.x - x, p.y - y, p.vx, p.vy, p.end - p.start);
    if (d2 < (p.start < 14 ? 38 : 28) ** 2) return false;
    for (let k = floor(p.start); k < min(LOOK, p.end); k++) {
      const t = max(k, p.start);
      const dx = p.x + p.vx * (t - p.start) - chosenX[k + 1];
      const dy = p.y + p.vy * (t - p.start) - chosenY[k + 1];
      if (miss2(dx, dy, p.vx, p.vy, min(p.end, k + 1) - t) < (IMPACT + 3) ** 2) return false;
    }
  }
  return true;
}

function leading(me, enemies, ctx) {
  if (enemies.length + 1 > 2) return false;
  const e = enemies[0];
  if (me.hp !== e.hp) return me.hp > e.hp;
  const theirMax = M.takenHits + M.deadLoss;
  if (M.myDamage > theirMax) return true;
  if (M.myDamage < M.takenHits) return false;
  if (ctx.scores) {
    const my = ctx.scores[ctx.selfId] || 0;
    const top = ctx.scores[e.id] || 0;
    if (my !== top) return my > top;
  }
  return false;
}

function chooseMode(me, enemies, target, ctx, tick) {
  if (tick >= 2520 && leading(me, enemies, ctx)) return "safe";
  if (!ctx.strategy) return "fight";
  const zone = ctx.zone;
  const zD = hypot(me.x - zone.x, me.y - zone.y);
  const inside = zD <= zone.radius - 4;
  let nearest = Infinity, pressClear = false;
  for (const e of enemies) {
    nearest = min(nearest, e.range);
    if (e.clear && e.range < 300 && e.facing < 1.3 && e.reload < 8) pressClear = true;
  }
  if (me.hp < 3 && ctx.pack) {
    const pD = hypot(me.x - ctx.pack.x, me.y - ctx.pack.y);
    let enemyPackD = Infinity;
    for (const e of enemies) enemyPackD = min(enemyPackD, hypot(e.x - ctx.pack.x, e.y - ctx.pack.y));
    const contested = enemyPackD < pD * 0.6 && me.hp > 1;
    const soon = !ctx.pack.available && ctx.pack.nextSpawnTick !== null &&
      ctx.pack.nextSpawnTick - tick <= pD / DRIVE + 8 && ctx.pack.nextSpawnTick - tick > 0;
    if (!contested && ctx.pack.available && (me.hp === 1 || pD < 170) && pD < 460 &&
        (!pressClear || pD < nearest * 0.7)) return "repair";
    if (!contested && ctx.pack.available && me.hp === 2 && !pressClear &&
        pD < 360 && ctx.zoneHolder !== ctx.selfId) return "repair";
    if (!contested && soon && me.hp <= 2 && pD < 260 && !pressClear) return "repair";
  }
  if (ctx.zoneHolder === ctx.selfId) {
    const approach = enemies.some(e => hypot(e.x - zone.x, e.y - zone.y) < 150);
    if (!approach && (!pressClear || (inside && nearest > 260))) return "hold";
    return "fight";
  }
  if (!zone.contested && zone.holderId === null && me.hp >= 2 && tick < 2400) {
    const zoneThreat = enemies.some(e => e.clear &&
      hypot(e.x - zone.x, e.y - zone.y) < 420 && e.facing < 1.5);
    const far = enemies.every(e => hypot(e.x - zone.x, e.y - zone.y) > 330);
    if ((far || !zoneThreat) && (!pressClear || zD < 120)) return "take";
  }
  return "fight";
}

function decide(observation) {
  const self = observation.self;
  const input = observation.enemies;
  const tick = observation.tick;
  const bullets = observation.bullets;
  const map = observation.map;
  const selfId = observation.selfId || "qwen";
  if (!self || self.hp <= 0 || !input || !input.length) return STOP;
  syncTerrain(map);
  synchronize(self, tick);
  if (M.prevMyHp !== undefined && self.hp < M.prevMyHp) M.takenHits += M.prevMyHp - self.hp;
  M.prevMyHp = self.hp;
  const me = pendingPose(self, input);
  const enemies = track(input, me, tick, bullets, selfId);
  M.wait = me.cooldown > 1 / 30 ? 0 : M.wait + 1;

  const strategy = observation.strategy || null;
  const ctx = { strategy, selfId, mode: "fight", zone: null, pack: null,
    zoneHolder: null, zoneWanted: false, scores: null, assault: false };
  if (strategy) {
    ctx.zone = strategy.controlZone;
    ctx.zoneHolder = strategy.controlZone.holderId;
    ctx.scores = strategy.controlScores;
    ctx.zoneWanted = true;
    let bestPack = null, bestVal = Infinity;
    for (const p of strategy.repairPacks) {
      if (!p.available && p.nextSpawnTick === null) continue;
      const d = hypot(me.x - p.x, me.y - p.y);
      const wait = p.available ? 0 : max(0, p.nextSpawnTick - tick);
      const val = d + wait * DRIVE * 0.8;
      if (val < bestVal) { bestVal = val; bestPack = p; }
    }
    ctx.pack = bestPack;
  }
  const target = selectTarget(me, enemies, ctx);
  let mode = chooseMode(me, enemies, target, ctx, tick);
  if (mode !== M.mode && tick - M.modeTick < 10 && mode !== "repair" && M.mode !== "repair") {
    mode = M.mode;
  } else if (mode !== M.mode) {
    M.modeTick = tick;
  }
  if (mode === "repair" && !ctx.pack) mode = "fight";
  if ((mode === "hold" || mode === "take") && !ctx.zone) mode = "fight";
  ctx.mode = mode;
  M.mode = mode;
  if (tick >= 2400 && enemies.length === 1 && mode === "fight" && !leading(me, enemies, ctx)) {
    const e = enemies[0];
    if (me.hp < e.hp || (me.hp === e.hp && M.myDamage < M.takenHits)) ctx.assault = true;
  }

  const threats = incoming(bullets, me);
  const plan = steer(me, enemies, target, threats, ctx, tick);
  const fire = shouldFire(me, target, plan, ctx);
  M.plan = plan;
  M.drive = plan.drive;
  M.previous = M.delta;
  M.delta = plan.delta;
  M.fire = fire;
  return {
    move: plan.drive > 0 ? "forward" : plan.drive < 0 ? "backward" : "stop",
    turn: plan.delta > 0 ? "right" : plan.delta < 0 ? "left" : "none",
    turnAmount: min(1, abs(plan.delta) / TURN),
    fire
  };
}