"use strict";

// 以 tick 为时间单位。热点循环复用局部数学函数和已展开的碰撞矩形。
const { abs, atan2, min, max, sign, sqrt, floor, ceil, cos, sin, hypot, PI } = Math;
const TURN = PI * 1.6 / 30;
const BODY = 17;
const SHELL = 3;
const IMPACT = BODY + SHELL;
const MUZZLE = IMPACT + 0.01;
const DRIVE = 3;
const SPEED = 10; // Distance per tick.
const LOOK = 23;
const CELL = 20;
const STOP = { move: "stop", turn: "none", fire: false };
const wrap = (a) => atan2(sin(a), cos(a));
const clamp = (v, lo, hi) => max(lo, min(v, hi));
const direction = (from, to) => atan2(to.y - from.y, to.x - from.x);

let memory;
let terrain;

function syncTerrain(map) {
  const walls = map.obstacles;
  if (terrain && terrain.width === map.width && terrain.height === map.height &&
      terrain.walls.length === walls.length &&
      terrain.walls.every((w, i) => w.x === walls[i].x && w.y === walls[i].y &&
        w.r === walls[i].x + walls[i].width && w.b === walls[i].y + walls[i].height)) return;

  const solid = walls.map(w => ({
    x: w.x, y: w.y, r: w.x + w.width, b: w.y + w.height
  }));
  terrain = {
    width: map.width, height: map.height, walls: solid,
    reflectors: solid.map(w => ({
      x: w.x - SHELL, y: w.y - SHELL, r: w.r + SHELL, b: w.b + SHELL
    })),
    grid: null
  };
  memory = null;
}

function clearance(x, y) {
  let best = min(x, y, terrain.width - x, terrain.height - y);
  for (const w of terrain.walls) {
    const dx = max(w.x - x, x - w.r, 0);
    const dy = max(w.y - y, y - w.b, 0);
    if (dx < best && dy < best) best = min(best, sqrt(dx * dx + dy * dy));
  }
  return best;
}

function open(x, y, radius, walls = terrain.walls) {
  if (x < radius || y < radius || x > terrain.width - radius || y > terrain.height - radius) return false;
  const squared = radius * radius;
  for (const w of walls) {
    const dx = x < w.x ? w.x - x : x > w.r ? x - w.r : 0;
    if (dx >= radius) continue;
    const dy = y < w.y ? w.y - y : y > w.b ? y - w.b : 0;
    if (dx * dx + dy * dy < squared) return false;
  }
  return true;
}

// 返回射线首次碰撞的参数和反射轴。参数的单位由传入的方向向量决定。
function wallHit(x, y, vx, vy, span, bounds) {
  let end = span, mask = 0;
  const tx = vx ? ((vx > 0 ? terrain.width - SHELL : SHELL) - x) / vx : Infinity;
  const ty = vy ? ((vy > 0 ? terrain.height - SHELL : SHELL) - y) / vy : Infinity;
  if (bounds && tx >= -1e-9 && tx <= end) { end = max(0, tx); mask = 1; }
  if (bounds && ty >= -1e-9 && ty <= end + 1e-9) {
    mask = abs(end - ty) <= 1e-9 ? mask | 2 : 2;
    end = max(0, min(end, ty));
  }
  const ix = vx ? 1 / vx : 0, iy = vy ? 1 / vy : 0;
  for (const w of terrain.reflectors) {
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
  for (const w of terrain.reflectors) {
    if (x >= w.x && x <= w.r && y >= w.y && y <= w.b) return false;
  }
  return wallHit(x, y, u - x, v - y, 1, false).mask === 0;
}

// 每次反弹都保留剩余时间，限制单条轨迹的分段数量。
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
  const speed2 = vx * vx + vy * vy;
  const at = speed2 > 1e-12 ? clamp(-(x * vx + y * vy) / speed2, 0, t) : 0;
  const dx = x + vx * at, dy = y + vy * at;
  return dx * dx + dy * dy;
}

// 由目标所在格反向搜索，再在距离场中挑选车身能直接到达的前方路点。
function routeHeading(me, target, tick) {
  if (!terrain.grid) {
    const cols = ceil(terrain.width / CELL), rows = ceil(terrain.height / CELL);
    const pass = new Uint8Array(cols * rows), links = new Uint8Array(pass.length);
    const cx = i => (i % cols + 0.5) * CELL;
    const cy = i => (floor(i / cols) + 0.5) * CELL;
    for (let i = 0; i < pass.length; i++) pass[i] = open(cx(i), cy(i), BODY + 2) ? 1 : 0;
    for (let i = 0; i < pass.length; i++) {
      if (!pass[i]) continue;
      if (i % cols !== 0 && pass[i - 1] && open(cx(i) - CELL / 2, cy(i), BODY + 2)) {
        links[i] |= 1;
        links[i - 1] |= 2;
      }
      if (i >= cols && pass[i - cols] && open(cx(i), cy(i) - CELL / 2, BODY + 2)) {
        links[i] |= 4;
        links[i - cols] |= 8;
      }
    }
    terrain.grid = { cols, rows, pass, links, cx, cy };
  }
  const { cols, rows, pass, links, cx, cy } = terrain.grid;
  function nearest(x, y) {
    const col = clamp(floor(x / CELL), 0, cols - 1);
    const row = clamp(floor(y / CELL), 0, rows - 1);
    let best = -1, bestD = Infinity;
    for (let j = max(0, row - 2); j <= min(rows - 1, row + 2); j++) {
      for (let k = max(0, col - 2); k <= min(cols - 1, col + 2); k++) {
        const i = j * cols + k;
        if (!pass[i]) continue;
        const d = (cx(i) - x) ** 2 + (cy(i) - y) ** 2;
        if (d < bestD) { best = i; bestD = d; }
      }
    }
    return best;
  }
  const goal = nearest(target.x, target.y), start = nearest(me.x, me.y);
  if (goal < 0 || start < 0) return direction(me, target);
  if (!memory.route || memory.route.goal !== goal && tick - memory.route.tick >= 8 ||
      memory.route.id !== target.id) {
    const dist = new Int16Array(pass.length).fill(-1);
    const queue = new Int16Array(pass.length);
    const offsets = [-1, 1, -cols, cols];
    let head = 0, tail = 1;
    dist[goal] = 0;
    queue[0] = goal;
    while (head < tail) {
      const c = queue[head++];
      for (let k = 0; k < 4; k++) {
        if (!(links[c] & (1 << k))) continue;
        const next = c + offsets[k];
        if (dist[next] >= 0) continue;
        dist[next] = dist[c] + 1;
        queue[tail++] = next;
      }
    }
    memory.route = { dist, goal, tick, id: target.id };
  }
  const dist = memory.route.dist;
  let waypoint = start, best = -Infinity;
  for (let j = max(0, floor(start / cols) - 4);
       j <= min(rows - 1, floor(start / cols) + 4); j++) {
    for (let i = max(0, start % cols - 4); i <= min(cols - 1, start % cols + 4); i++) {
      const c = j * cols + i;
      if (dist[c] < 0 || dist[c] >= dist[start]) continue;
      const dx = cx(c) - me.x, dy = cy(c) - me.y;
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
  if (waypoint === start && hypot(cx(start) - me.x, cy(start) - me.y) < 5) {
    return direction(me, target);
  }
  return atan2(cy(waypoint) - me.y, cx(waypoint) - me.x);
}

// 观测可能晚一帧才执行。只在连续帧的实际转角能区分两种时序时更新估计。
function synchronize(me, tick) {
  if (!memory || tick <= memory.tick || tick - memory.tick > 6) {
    memory = { enemies: new Map(), lag: 0, drive: 0, delta: 0, previous: 0 };
  } else if (tick === memory.tick + 1) {
    const actual = wrap(me.angle - memory.angle);
    if (abs(memory.delta - memory.previous) > 0.001) {
      if (abs(actual - memory.previous) < 1e-5) memory.lag = 1;
      if (abs(actual - memory.delta) < 1e-5) memory.lag = 0;
    }
  } else {
    memory.drive = memory.delta = memory.previous = 0;
    memory.lag = 0;
    memory.plan = null;
  }
  memory.tick = tick;
  memory.angle = me.angle;
}

function canDrive(x, y, enemies, walls) {
  if (!open(x, y, BODY, walls)) return false;
  for (const e of enemies) {
    if ((x - e.x) ** 2 + (y - e.y) ** 2 < 4 * BODY * BODY) return false;
  }
  return true;
}

function pendingPose(me, enemies) {
  if (!memory.lag) return me;
  const angle = wrap(me.angle + memory.delta);
  const x = me.x + DRIVE * memory.drive * cos(angle);
  const y = me.y + DRIVE * memory.drive * sin(angle);
  const moved = canDrive(x, y, enemies);
  return { angle, hp: me.hp, x: moved ? x : me.x, y: moved ? y : me.y,
    cooldown: memory.fire ? 0.6 : max(0, me.cooldown - 1 / 30) };
}

// 速度用实际位移估计，另记连续同向的时间，避免把一次换向外推到整段航程。
function track(input, me, tick, bullets) {
  const tracks = new Map();
  for (const raw of input) {
    const last = memory.enemies.get(raw.id);
    const gap = last ? tick - last.tick : 0;
    let vx = gap ? (raw.x - last.raw.x) / gap : 0;
    let vy = gap ? (raw.y - last.raw.y) / gap : 0;
    if (vx * vx + vy * vy > DRIVE * DRIVE + 0.01) vx = vy = 0;
    const stable = last && vx * last.vx + vy * last.vy > 8 ? last.stable + gap : 0;
    const x = raw.x + memory.lag * vx, y = raw.y + memory.lag * vy;
    const range = hypot(x - me.x, y - me.y);
    // 刚发出的直行弹会在炮口外再走一帧。仅在位置和方向都吻合时
    // 记录这次开火，未观察到的反弹或漏帧按对方随时可开火处理。
    let fired = last ? last.fired : -Infinity;
    const ux = cos(raw.angle), uy = sin(raw.angle);
    for (const b of bullets) {
      if (b.ownerId !== raw.id) continue;
      if (abs(b.x - raw.x - (MUZZLE + SPEED) * ux) < 0.01 &&
          abs(b.y - raw.y - (MUZZLE + SPEED) * uy) < 0.01 &&
          b.vx * ux + b.vy * uy > 299.99) {
        fired = tick - 1;
        break;
      }
    }
    const reload = max(0, fired + 18 - tick - memory.lag);
    const turn = gap ? wrap(raw.angle - last.raw.angle) / gap : 0;
    const curve = stable && last.turn * turn > 0 ? (last.turn + turn) / 2 : 0;
    tracks.set(raw.id, {
      raw, tick, x, y, vx, vy, stable, range, fired, reload, turn, curve, id: raw.id, hp: raw.hp,
      clear: visible(me.x, me.y, x, y),
      bearing: atan2(y - me.y, x - me.x),
      facing: abs(wrap(atan2(me.y - y, me.x - x) - raw.angle))
    });
  }
  memory.enemies = tracks;
  return [...tracks.values()];
}

// 交点迭代时缩短不稳定轨迹的提前量。碰到墙就截断在最后可达处。
function intercept(me, e, bankLength = 0) {
  let dx = e.x - me.x, dy = e.y - me.y;
  // 只延续最近数帧的转弯趋势，远距离时降低直线外推的权重。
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
    if (!open(e.x + vx * step, e.y + vy * step, BODY)) {
      t = max(0, step - 3);
      break;
    }
    if (step === t) break;
  }
  return { x: e.x + vx * t, y: e.y + vy * t };
}

// 枚举镜像后用真实首撞面和第二段射线复核，过滤被其他障碍截断的反弹。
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
  mirror(true, SHELL, 0, terrain.height);
  mirror(true, terrain.width - SHELL, 0, terrain.height);
  mirror(false, SHELL, 0, terrain.width);
  mirror(false, terrain.height - SHELL, 0, terrain.width);
  for (const w of terrain.reflectors) {
    mirror(true, me.x < w.x ? w.x : w.r, w.y, w.b);
    mirror(false, me.y < w.y ? w.y : w.b, w.x, w.r);
  }
  return best;
}

function selectTarget(me, enemies) {
  let best, cost = Infinity;
  for (const e of enemies) {
    const p = intercept(me, e);
    if (visible(me.x, me.y, p.x, p.y)) {
      e.aim = { angle: direction(me, p), length: hypot(p.x - me.x, p.y - me.y), bank: false };
    } else if (e.clear) {
      e.aim = { angle: e.bearing, length: e.range, bank: false };
    } else if (e.range < 600) {
      const first = bankShot(me, p);
      e.aim = first && first.length > e.range + 40 && e.stable >= 3
        ? bankShot(me, intercept(me, e, first.length)) : first;
    }
    const turn = abs(wrap((e.aim ? e.aim.angle : e.bearing) - me.angle));
    const distance = e.aim ? e.aim.length * 0.6 + e.range * 0.4 : e.range;
    const score = distance + turn * 42 + (e.aim ? (e.aim.bank ? 85 : 0) : 235)
      - (e.clear ? e.reload * 1.4 : 0) + e.hp * 43 - (e.id === memory.target ? 49 : 0) - (e.clear && e.range < 180 ? 90 : 0);
    if (score < cost) { cost = score; best = e; }
  }
  memory.target = best.id;
  return best;
}

// 先剔除追不上本车可达区域的弹，再按反弹后的首次接近时间排序。
// 不区分归属，同一颗弹的一次 tick 可拆成多条线段，但风险只计一次。
function incoming(bullets, me) {
  const horizon = LOOK + memory.lag;
  const nearby = [];
  for (const b of bullets) {
    const d2 = (me.x - b.x) ** 2 + (me.y - b.y) ** 2;
    if (d2 < ((SPEED + DRIVE) * horizon + 34) ** 2) nearby.push({ b, d2 });
  }
  if (nearby.length > 64) {
    nearby.sort((a, b) => a.d2 - b.d2);
    nearby.length = 64;
  }
  const threats = [];
  for (const { b } of nearby) {
    const legs = trace(b.x, b.y, b.vx / 30, b.vy / 30, horizon);
    const segments = [];
    let priority = Infinity;
    for (const p of legs) {
      const rx = p.x - me.x, ry = p.y - me.y;
      if (miss2(rx, ry, p.vx, p.vy, p.end - p.start) > (34 + DRIVE * p.end) ** 2) continue;
      for (let k = max(memory.lag, floor(p.start)); k < p.end; k++) {
        const t = max(p.start, k);
        const dt = min(p.end, k + 1) - t;
        const x = p.x + p.vx * (t - p.start), y = p.y + p.vy * (t - p.start);
        const i = k + 1 - memory.lag;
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

// 先移动车身，再对该帧内整条线段求最近点。真碰撞与擦边留量分开计分。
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
      if (d <= IMPACT) {
        peak = 10 + (22 + (IMPACT - d) * 0.4) * urgency;
        break;
      }
      peak = max(peak, (34 - d) ** 2 * 0.026 * urgency);
    }
    total += peak;
  }
  return total;
}

// 按最终朝向模拟一段受转速限制的弧线，可在途中变速或倒车。
// 留存上帧最优轨迹的剩余部分，避免连续重规划时丢掉已找到的脱离路线。
function steer(me, enemies, target, threats, tick) {
  const aim = target.aim;
  const ready = me.cooldown <= 1 / 30;
  const heading = target.clear ? target.bearing : routeHeading(me, target, tick);
  const ux = cos(heading), uy = sin(heading);
  // 对手处于冷却或背向本车时靠近。附近还有其他敌人能直射时保持机动空间。
  const flanked = enemies.some(e => e !== target && e.clear && e.range < 300);
  const opening = !flanked && me.hp > 1 && (target.reload > 9 || target.facing > 2.1);
  const standOff = me.hp === 1 || flanked ? 224 : opening ? 138 : 184;

  // 本帧所有轨迹共享同一个可达区域，只保留范围内的碰撞体。
  const reach = LOOK * DRIVE;
  const pad = reach + BODY;
  const localWalls = terrain.walls.filter(w => w.x <= me.x + pad && w.r >= me.x - pad &&
    w.y <= me.y + pad && w.b >= me.y - pad);
  const localTanks = enemies.filter(e => e.range <= reach + BODY * 2);
  const navigating = !target.clear && (!aim || aim.bank);
  const assigned = aim ? aim.angle : heading;
  const turnNeed = abs(wrap(assigned - me.angle));
  const wantAim = !aim ? 0.2 : (ready ? 2.6 : me.cooldown < 0.22 ? 1.5 : 0.5);
  let best, value = -Infinity;

  function consider(facing, drive, change = 0, next = drive, exit = facing) {
    let x = me.x, y = me.y, angle = me.angle;
    let error = wrap(facing - angle);
    const delta = clamp(error, -TURN, TURN);
    let blocked = 0, dx = 0, dy = 0;
    for (let i = 1; i <= LOOK; i++) {
      if (change && i === change + 1 && exit !== facing) error = wrap(exit - angle);
      const correction = clamp(error, -TURN, TURN);
      error -= correction;
      angle += correction;
      if (i === 1 || correction !== 0) {
        dx = DRIVE * cos(angle);
        dy = DRIVE * sin(angle);
      }
      const gear = change && i > change ? next : drive;
      if (gear) {
        const nx = x + dx * gear, ny = y + dy * gear;
        if (canDrive(nx, ny, localTanks, localWalls)) { x = nx; y = ny; }
        else if (i === 1) return;
        else blocked++;
      }
      pathX[i] = x;
      pathY[i] = y;
    }

    const risk = pathRisk(threats);
    const moved = hypot(x - me.x, y - me.y);
    const remaining = abs(wrap(assigned - me.angle - delta));
    const aimNow = aim && ready && remaining < 1e-6;
    let score = -risk + min(moved, 45) * 0.006 - blocked * 0.026;
    score -= max(0, 39 - clearance(x, y)) * 0.028;
    score += wantAim * (turnNeed - remaining);
    if (aimNow) score += aim.bank ? 0.63 : 0.97;
    if (navigating) {
      score += ((x - me.x) * ux + (y - me.y) * uy) * 0.019;
    } else {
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
    if (drive === memory.drive) score += 0.055;
    if (delta * memory.delta < 0) score -= 0.035;
    if (score <= value) return;
    value = score;
    if (ready && aim) {
      chosenX.set(pathX);
      chosenY.set(pathY);
    }
    best = { delta, drive, facing, change, next, exit, risk, x: pathX[1], y: pathY[1] };
  }

  const last = memory.plan;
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
  // 只有基础轨迹仍有风险时才扩展刹停、先转后走和中途换向。
  if (best.risk > 0.32) {
    for (const offset of [-1.9, 0, 1.9]) {
      const facing = me.angle + offset;
      for (const drive of [-1, 1]) {
        consider(facing, 0, 3, drive);
        consider(facing, drive, 5, 0);
        for (const change of [2, 5, 8, 11]) consider(facing, drive, change, -drive);
      }
    }
  }
  // 多条弹道交叉时，一段匀转弧线可能无法同时躲过两次交汇。
  // 让前半段保持当前的避让方向，后半段再转向、反打或反向驶出。
  if (best.risk > 0.8) {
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
  return best;
}

// 用移动后的真实炮口验证所选射线。允许在转向途中抓住近距离的命中窗口，
// 但要求射线到达预计交点，且最早几次反弹不会立刻回到本车附近。
function shouldFire(me, target, plan) {
  const aim = target.aim;
  if (!aim || me.cooldown > 1 / 30 || aim.length > 680) return false;
  // 敌人刚换向或持续转弯时，远处的交点不可靠。短暂等候，避免长期压住开火。
  const uncertain = (target.stable < 4 && target.vx ** 2 + target.vy ** 2 > 1) ||
    abs(target.curve) > 0.08;
  if (uncertain && aim.length > (aim.bank ? 235 : 290) && memory.wait < 6) return false;
  const angle = me.angle + plan.delta;
  const error = abs(wrap(aim.angle - angle));
  if (error * aim.length > (aim.bank ? 0.01 : 10)) return false;
  const ux = cos(angle), uy = sin(angle);
  const { x, y } = plan;
  const mx = x + MUZZLE * ux, my = y + MUZZLE * uy;
  if (mx < SHELL || my < SHELL || mx > terrain.width - SHELL || my > terrain.height - SHELL ||
      !visible(x, y, mx, my)) return false;

  const travel = (aim.length - MUZZLE - DRIVE * plan.drive) / SPEED;
  const legs = trace(mx, my, SPEED * ux, SPEED * uy, max(30, travel + 1));
  const last = legs[aim.bank ? 1 : 0];
  if (!last || last.start > travel || last.end < travel - 0.01) return false;
  for (const p of legs) {
    if (!p.reflected || p.start > 28) continue;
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

// 输入为当前快照。每次只执行最优轨迹的第一步，下次用新观测重新规划。
function decide(observation) {
  const { self, enemies: input, tick, bullets, map } = observation;
  if (self.hp <= 0 || !input.length) return STOP;
  syncTerrain(map);
  synchronize(self, tick);
  const me = pendingPose(self, input);
  const enemies = track(input, me, tick, bullets);
  memory.wait = me.cooldown > 1 / 30 ? 0 : (memory.wait || 0) + 1;
  const target = selectTarget(me, enemies);
  const plan = steer(me, enemies, target, incoming(bullets, me), tick);
  const fire = shouldFire(me, target, plan);
  memory.plan = plan;
  memory.drive = plan.drive;
  memory.previous = memory.delta;
  memory.delta = plan.delta;
  memory.fire = fire;
  return {
    move: plan.drive > 0 ? "forward" : plan.drive < 0 ? "backward" : "stop",
    turn: plan.delta > 0 ? "right" : plan.delta < 0 ? "left" : "none",
    turnAmount: min(1, abs(plan.delta) / TURN),
    fire
  };
}
