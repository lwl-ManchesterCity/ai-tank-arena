var grokMem = {
  tick: -1,
  enemies: {},
  x: 0,
  y: 0,
  stuck: 0,
  lastMove: "stop",
  targetId: "",
  side: 1,
  sideTick: -99,
  sx: 0,
  sy: 0,
  haveSpawn: 0,
  leaveAng: 0,
  leaveUntil: -1,
  commitAng: 0,
  commitUntil: -1,
  flipTick: -99
};

function decide(observation) {
  if (!observation || !observation.self || !observation.map) {
    return { move: "stop", turn: "none", fire: false };
  }
  return grokAct(observation);
}

function grokAct(o) {
  var tick = grokNum(o.tick, 0);
  if (!(tick >= grokMem.tick && tick - grokMem.tick <= 120)) grokReset();

  var W = grokNum(o.map.width, 960);
  var H = grokNum(o.map.height, 640);
  if (!(W >= 80)) W = 960;
  if (!(H >= 80)) H = 640;
  var x = grokNum(o.self.x, W / 2);
  var y = grokNum(o.self.y, H / 2);
  var angle = grokNorm(grokNum(o.self.angle, 0));
  var cooldown = grokNum(o.self.cooldown, 0);
  var DT = 1 / 30;
  var MAX_STEP = Math.PI * 1.6 * DT;
  var R = 17;
  var BR = 3;
  var BS = 300;
  var MUZZLE = 20.01;
  var SAFE = 24;

  if (!grokMem.haveSpawn) {
    grokMem.sx = x;
    grokMem.sy = y;
    grokMem.haveSpawn = 1;
    grokMem.side = 1;
  }

  var bodies = [];
  var walls = [];
  var raw = o.map.obstacles;
  var i;
  if (raw && typeof raw.length === "number") {
    var nObs = raw.length > 48 ? 48 : raw.length;
    for (i = 0; i < nObs; i++) {
      var item = raw[i];
      if (!item) continue;
      var rw = grokNum(item.width, 0);
      var rh = grokNum(item.height, 0);
      if (!(rw > 0) || !(rh > 0)) continue;
      var body = { x: grokNum(item.x, 0), y: grokNum(item.y, 0), w: rw, h: rh };
      bodies.push(body);
      walls.push({ x: body.x - BR, y: body.y - BR, w: body.w + BR * 2, h: body.h + BR * 2 });
    }
  }

  var enemies = [];
  var nextMem = {};
  var inputEnemies = o.enemies;
  if (inputEnemies && typeof inputEnemies.length === "number") {
    var nEn = inputEnemies.length > 8 ? 8 : inputEnemies.length;
    for (i = 0; i < nEn; i++) {
      var e = inputEnemies[i];
      if (!e || !isFinite(e.x) || !isFinite(e.y) || grokNum(e.hp, 1) <= 0) continue;
      var id = typeof e.id === "string" ? e.id : "e" + i;
      var prev = grokMem.enemies["$" + id];
      var evx = 0;
      var evy = 0;
      var esp = 0;
      var stable = 0;
      if (prev && tick > prev.tick && tick - prev.tick <= 8) {
        var et = (tick - prev.tick) * DT;
        if (et > 1e-6) {
          evx = (e.x - prev.x) / et;
          evy = (e.y - prev.y) / et;
        }
        esp = Math.sqrt(evx * evx + evy * evy);
        if (esp > 100) {
          evx *= 100 / esp;
          evy *= 100 / esp;
          esp = 100;
        }
        var jump = Math.sqrt((evx - prev.vx) * (evx - prev.vx) + (evy - prev.vy) * (evy - prev.vy));
        stable = jump < 45 ? prev.stable + 1 : 0;
      }
      nextMem["$" + id] = { x: e.x, y: e.y, vx: evx, vy: evy, tick: tick, stable: stable };
      var scale = stable >= 2 ? 1 : stable >= 1 ? 0.45 : 0;
      enemies.push({
        id: id,
        x: e.x,
        y: e.y,
        vx: evx * scale,
        vy: evy * scale,
        angle: grokNorm(grokNum(e.angle, 0)),
        hp: grokNum(e.hp, 3)
      });
    }
  }
  grokMem.enemies = nextMem;

  var pool = [];
  var inputBullets = o.bullets;
  if (inputBullets && typeof inputBullets.length === "number") {
    for (i = 0; i < inputBullets.length; i++) {
      var b = inputBullets[i];
      if (!b || !isFinite(b.x) || !isFinite(b.y) || !isFinite(b.vx) || !isFinite(b.vy)) continue;
      var sp2 = b.vx * b.vx + b.vy * b.vy;
      var sp = Math.sqrt(sp2);
      if (!(sp > 20) || sp > 2000) continue;
      var dxb = b.x - x;
      var dyb = b.y - y;
      var d2 = dxb * dxb + dyb * dyb;
      if (d2 > 440 * 440) continue;
      var rx = x - b.x;
      var ry = y - b.y;
      var eta = d2 > 1 ? Math.sqrt(d2) / sp : 0;
      var miss = eta;
      if (sp2 > 1) {
        var tHit = (rx * b.vx + ry * b.vy) / sp2;
        if (tHit > 0) {
          eta = tHit;
          miss = Math.sqrt((b.x + b.vx * tHit - x) * (b.x + b.vx * tHit - x) + (b.y + b.vy * tHit - y) * (b.y + b.vy * tHit - y));
        } else miss = Math.sqrt(d2);
      }
      var inbound = miss < 48 && eta < 1.15;
      pool.push({ x: b.x, y: b.y, vx: b.vx, vy: b.vy, d2: d2, eta: inbound ? eta : eta + 3, miss: miss });
    }
  }
  if (pool.length > 10) {
    pool.sort(function (a, c) { return a.eta - c.eta; });
    pool.length = 10;
  }

  var gap = grokMem.tick >= 0 ? tick - grokMem.tick : 1;
  if (grokMem.tick >= 0 && gap >= 1 && gap <= 8) {
    var moved = Math.sqrt((x - grokMem.x) * (x - grokMem.x) + (y - grokMem.y) * (y - grokMem.y));
    var expected = grokMem.lastMove === "stop" ? 0 : 90 * DT * gap;
    if (grokMem.lastMove !== "stop" && moved < Math.max(0.45, expected * 0.22)) grokMem.stuck += 1;
    else if (grokMem.stuck > 0) grokMem.stuck -= 1;
  }

  function hitBound(px, py, vx, vy, maxT) {
    var best = maxT;
    var flipX = false;
    var flipY = false;
    var hit = false;
    function take(t, fx, fy) {
      if (!(t >= -1e-8) || t > best + 1e-8) return;
      if (t < best - 1e-8) {
        best = t < 0 ? 0 : t;
        flipX = fx;
        flipY = fy;
        hit = true;
      } else if (hit) {
        flipX = flipX || fx;
        flipY = flipY || fy;
      }
    }
    if (vx > 1e-8) take((W - BR - px) / vx, true, false);
    else if (vx < -1e-8) take((BR - px) / vx, true, false);
    if (vy > 1e-8) take((H - BR - py) / vy, false, true);
    else if (vy < -1e-8) take((BR - py) / vy, false, true);
    for (var k = 0; k < walls.length; k++) {
      var box = walls[k];
      if ((vx === 0 && (px < box.x || px > box.x + box.w)) || (vy === 0 && (py < box.y || py > box.y + box.h))) continue;
      var tx1 = vx === 0 ? -Infinity : (box.x - px) / vx;
      var tx2 = vx === 0 ? Infinity : (box.x + box.w - px) / vx;
      var ty1 = vy === 0 ? -Infinity : (box.y - py) / vy;
      var ty2 = vy === 0 ? Infinity : (box.y + box.h - py) / vy;
      var tx = tx1 < tx2 ? tx1 : tx2;
      var ty = ty1 < ty2 ? ty1 : ty2;
      var entry = tx > ty ? tx : ty;
      var exit = Math.min(tx1 > tx2 ? tx1 : tx2, ty1 > ty2 ? ty1 : ty2);
      if (entry > exit || entry > best || exit < 0 || entry < -1e-8) continue;
      take(entry < 0 ? 0 : entry, tx >= ty - 1e-9, ty >= tx - 1e-9);
    }
    return { t: best, flipX: flipX, flipY: flipY, hit: hit };
  }

  function traceBullet(px, py, vx, vy, duration, maxBounce) {
    var segs = [];
    var left = duration;
    var guard = 0;
    var cap = maxBounce > 0 ? maxBounce : 4;
    while (left > 1e-5 && guard < cap) {
      var hb = hitBound(px, py, vx, vy, left);
      var travel = hb.hit ? hb.t : left;
      if (!(travel >= 0)) travel = 0;
      if (travel > left) travel = left;
      var start = duration - left;
      segs.push({ x: px, y: py, vx: vx, vy: vy, t0: start, t1: start + travel, bounce: guard });
      if (!hb.hit || travel >= left - 1e-8) break;
      px += vx * travel;
      py += vy * travel;
      left -= travel;
      if (hb.flipX) vx = -vx;
      if (hb.flipY) vy = -vy;
      px += Math.sign(vx) * 1e-7;
      py += Math.sign(vy) * 1e-7;
      guard += 1;
    }
    return segs;
  }

  function closest(seg, px, py, pvx, pvy) {
    var dur = seg.t1 - seg.t0;
    if (dur <= 1e-8) return { dist: 1e9, time: seg.t0 };
    var ex = px + pvx * seg.t0;
    var ey = py + pvy * seg.t0;
    var rx0 = seg.x - ex;
    var ry0 = seg.y - ey;
    var rvx = seg.vx - pvx;
    var rvy = seg.vy - pvy;
    var ss = rvx * rvx + rvy * rvy;
    var u = ss > 1e-8 ? -(rx0 * rvx + ry0 * rvy) / ss : 0;
    if (u < 0) u = 0;
    else if (u > dur) u = dur;
    var dx = rx0 + rvx * u;
    var dy = ry0 + rvy * u;
    return { dist: Math.sqrt(dx * dx + dy * dy), time: seg.t0 + u };
  }

  function subClosest(seg, t0, t1, px, py, pvx, pvy) {
    if (!(t1 > t0 + 1e-6)) return { dist: 1e9, time: t0 };
    var x0 = seg.x + seg.vx * (t0 - seg.t0);
    var y0 = seg.y + seg.vy * (t0 - seg.t0);
    return closest({ x: x0, y: y0, vx: seg.vx, vy: seg.vy, t0: t0, t1: t1 }, px, py, pvx, pvy);
  }

  function missPath(segs, px, py, pvx, pvy, dur) {
    var bestD = 99;
    var bestT = 9;
    var moving = pvx * pvx + pvy * pvy > 1 && dur > 0.02;
    for (var s = 0; s < segs.length; s++) {
      var seg = segs[s];
      if (seg.bounce === 0) {
        var away = (seg.x - x) * seg.vx + (seg.y - y) * seg.vy;
        if (away > 0) {
          var now = closest(seg, x, y, 0, 0);
          if (now.time <= 0.06 && now.dist > 16) continue;
        }
      }
      var m;
      if (moving) {
        m = subClosest(seg, seg.t0, Math.min(seg.t1, dur), px, py, pvx, pvy);
        if (m.time > 0.04 && m.dist < bestD) { bestD = m.dist; bestT = m.time; }
        if (seg.t1 > dur) {
          var stopped = subClosest(seg, Math.max(seg.t0, dur), seg.t1, px + pvx * dur, py + pvy * dur, 0, 0);
          if (stopped.time > 0.04 && stopped.dist < bestD) { bestD = stopped.dist; bestT = stopped.time; }
        }
      } else {
        m = subClosest(seg, seg.t0, seg.t1, px, py, 0, 0);
        if (m.time > 0.04 && m.dist < bestD) { bestD = m.dist; bestT = m.time; }
      }
    }
    return { miss: bestD, time: bestT };
  }

  function occupied(px, py, extra) {
    if (px < R || py < R || px > W - R || py > H - R) return true;
    var rad = R + extra;
    for (var k = 0; k < bodies.length; k++) {
      var box = bodies[k];
      var cx = px < box.x ? box.x : px > box.x + box.w ? box.x + box.w : px;
      var cy = py < box.y ? box.y : py > box.y + box.h ? box.y + box.h : py;
      var dx = px - cx;
      var dy = py - cy;
      if (dx * dx + dy * dy < rad * rad) return true;
    }
    for (var n = 0; n < enemies.length; n++) {
      var dx2 = px - enemies[n].x;
      var dy2 = py - enemies[n].y;
      if (dx2 * dx2 + dy2 * dy2 < 34 * 34) return true;
    }
    return false;
  }

  function pathClear(px, py, ang, dist) {
    var vx = Math.cos(ang);
    var vy = Math.sin(ang);
    var steps = Math.ceil(dist / 6);
    if (steps < 2) steps = 2;
    if (steps > 8) steps = 8;
    for (var s = 1; s <= steps; s++) {
      if (occupied(px + vx * dist * s / steps, py + vy * dist * s / steps, 0)) return false;
    }
    return true;
  }

  function room(px, py, ang) {
    var vx = Math.cos(ang);
    var vy = Math.sin(ang);
    for (var d = 16; d <= 96; d += 16) {
      if (occupied(px + vx * d, py + vy * d, 1)) return d;
    }
    return 112;
  }

  function segmentBlocked(x1, y1, x2, y2) {
    var hb = hitBound(x1, y1, x2 - x1, y2 - y1, 1);
    return hb.hit && hb.t < 0.985;
  }

  function muzzleClear(px, py, ang) {
    var mx = px + Math.cos(ang) * MUZZLE;
    var my = py + Math.sin(ang) * MUZZLE;
    if (mx < BR || my < BR || mx > W - BR || my > H - BR) return false;
    return !segmentBlocked(px, py, mx, my);
  }

  var packs = [];
  for (i = 0; i < pool.length; i++) {
    var bullet = pool[i];
    if (!(bullet.d2 < 240 * 240 || (bullet.miss < 60 && bullet.eta < 1.2))) continue;
    var segs = traceBullet(bullet.x, bullet.y, bullet.vx, bullet.vy, 1.12, 5);
    var stay = missPath(segs, x, y, 0, 0, 2);
    var go = missPath(segs, x, y, Math.cos(angle) * 90, Math.sin(angle) * 90, 0.7);
    var back = missPath(segs, x, y, -Math.cos(angle) * 90, -Math.sin(angle) * 90, 0.7);
    if (stay.miss < 40 || go.miss < 34 || back.miss < 34) packs.push(segs);
    if (packs.length >= 8) break;
  }

  function rate(pvx, pvy, dur) {
    var worst = 99;
    var when = 9;
    for (var p = 0; p < packs.length; p++) {
      var m = missPath(packs[p], x, y, pvx, pvy, dur);
      if (m.miss < worst) { worst = m.miss; when = m.time; }
    }
    return { miss: worst, time: when };
  }

  function profile(mv) {
    var dir = mv === "forward" ? 1 : mv === "backward" ? -1 : 0;
    var face = dir < 0 ? angle + Math.PI : angle;
    if (dir !== 0 && !pathClear(x, y, face, 12)) return { move: mv, miss: -1, time: 0 };
    var pvx = Math.cos(angle) * 90 * dir;
    var pvy = Math.sin(angle) * 90 * dir;
    var dur = dir === 0 ? 2 : Math.max(0.05, (room(x, y, face) - 4) / 90);
    var rated = rate(pvx, pvy, dur);
    return { move: mv, miss: rated.miss, time: rated.time };
  }

  var fwdP = { move: "forward", miss: 99, time: 9 };
  var backP = { move: "backward", miss: 99, time: 9 };
  var stopP = { move: "stop", miss: 99, time: 9 };
  if (packs.length) {
    fwdP = profile("forward");
    backP = profile("backward");
    stopP = profile("stop");
  }

  function missOf(p) { return p.miss < 0 ? -1 : p.miss; }

  var dodge = false;
  var heading = angle;
  var move = "stop";
  var axisMove = "stop";
  var axisMiss = -1;
  if (missOf(fwdP) > axisMiss) { axisMiss = fwdP.miss; axisMove = "forward"; }
  if (missOf(backP) > axisMiss) { axisMiss = backP.miss; axisMove = "backward"; }
  if (missOf(stopP) > axisMiss) { axisMiss = stopP.miss; axisMove = "stop"; }

  if (packs.length && stopP.miss >= 0 && stopP.miss < SAFE && axisMove !== "stop" && axisMiss >= SAFE) {
    dodge = true;
    move = axisMove;
    heading = move === "backward" ? angle + Math.PI : angle;
  } else if (packs.length && axisMiss < SAFE - 2 && (stopP.miss < SAFE || fwdP.miss < SAFE || backP.miss < SAFE)) {
    var bestAng = angle;
    var bestM = axisMiss;
    for (i = 0; i < 8; i++) {
      var cand = i * Math.PI / 4;
      var clear = room(x, y, cand);
      if (clear < 20) continue;
      var dur = Math.max(0.05, (clear - 4) / 90);
      var rated = rate(Math.cos(cand) * 90, Math.sin(cand) * 90, dur);
      if (rated.miss > bestM + 2) {
        bestM = rated.miss;
        bestAng = cand;
      }
    }
    dodge = true;
    heading = bestAng;
    var toward = Math.abs(grokNorm(bestAng - angle)) < 0.5;
    var away = Math.abs(grokNorm(bestAng - (angle + Math.PI))) < 0.5;
    if (toward && fwdP.miss > stopP.miss + 5 && pathClear(x, y, angle, 12)) move = "forward";
    else if (away && backP.miss > stopP.miss + 5 && pathClear(x, y, angle + Math.PI, 12)) move = "backward";
    else move = "stop";
  }

  var target = null;
  var bestScore = -1e9;
  for (i = 0; i < enemies.length; i++) {
    var enemy = enemies[i];
    var edx = enemy.x - x;
    var edy = enemy.y - y;
    var dist = Math.sqrt(edx * edx + edy * edy) || 1;
    var los = !segmentBlocked(x, y, enemy.x, enemy.y);
    var facing = Math.cos(grokNorm(Math.atan2(y - enemy.y, x - enemy.x) - enemy.angle));
    enemy.dist = dist;
    enemy.los = los;
    enemy.facing = facing;
    var score = (4 - enemy.hp) * 80 + 220 / (dist + 50) + (los ? 40 : 0);
    if (facing > 0.45 && dist < 420) score += 36;
    if (enemy.id === grokMem.targetId) score += 24;
    if (score > bestScore) {
      bestScore = score;
      target = enemy;
    }
  }
  if (target) grokMem.targetId = target.id;

  function aimAt(en) {
    var rx = en.x - x;
    var ry = en.y - y;
    var sp = Math.sqrt(en.vx * en.vx + en.vy * en.vy);
    if (!(sp > 8)) return Math.atan2(ry, rx);
    var qa = en.vx * en.vx + en.vy * en.vy - BS * BS;
    var qb = 2 * (rx * en.vx + ry * en.vy);
    var qc = rx * rx + ry * ry;
    var disc = qb * qb - 4 * qa * qc;
    var t = Math.sqrt(qc) / BS;
    if (disc >= 0 && Math.abs(qa) > 1e-4) {
      var root = Math.sqrt(disc);
      var tA = (-qb - root) / (2 * qa);
      var tB = (-qb + root) / (2 * qa);
      var pick = 1e9;
      if (tA > 0.02 && tA < pick) pick = tA;
      if (tB > 0.02 && tB < pick) pick = tB;
      if (pick < 1.05) t = pick;
    }
    if (t > 0.85) t = 0.85;
    var px = en.x + en.vx * t;
    var py = en.y + en.vy * t;
    if (px < R) px = R;
    else if (px > W - R) px = W - R;
    if (py < R) py = R;
    else if (py > H - R) py = H - R;
    return Math.atan2(py - y, px - x);
  }

  function escapeOk(segs, ox, oy, ang) {
    var px = -Math.sin(ang);
    var py = Math.cos(ang);
    function clearance(sx, sy) {
      var m = 99;
      for (var s = 0; s < segs.length; s++) {
        if (segs[s].bounce === 0) continue;
        var c = closest(segs[s], sx, sy, 0, 0);
        if (c.time > 0.08 && c.time < 1.45 && c.dist < m) m = c.dist;
      }
      return m;
    }
    var here = clearance(ox, oy);
    var left = clearance(ox + px * 48, oy + py * 48);
    var right = clearance(ox - px * 48, oy - py * 48);
    var sign = left >= right ? 1 : -1;
    var best = left >= right ? left : right;
    var leaveDir = ang + sign * Math.PI / 2;
    var canLeave = room(ox, oy, leaveDir) >= 28 || room(ox, oy, ang - sign * Math.PI / 2) >= 28;
    return { ok: here >= SAFE || (best >= 26 && canLeave), sign: sign, mustLeave: here < SAFE };
  }

  function shotReport(originX, originY, ang, en) {
    var mx = originX + Math.cos(ang) * MUZZLE;
    var my = originY + Math.sin(ang) * MUZZLE;
    var segs = traceBullet(mx, my, Math.cos(ang) * BS, Math.sin(ang) * BS, 1.4, 5);
    var enemyT = 1e9;
    var enemyBounce = 0;
    for (var s = 0; s < segs.length; s++) {
      var c = closest(segs[s], en.x, en.y, en.vx, en.vy);
      if (c.dist <= 19.4 && c.time < enemyT) {
        enemyT = c.time;
        enemyBounce = segs[s].bounce;
      }
    }
    return { enemyT: enemyT, enemyBounce: enemyBounce, escape: escapeOk(segs, originX, originY, ang) };
  }

  var aim = angle;
  var aiming = false;
  if (target) aim = aimAt(target);

  if (!dodge && target && !target.los && cooldown <= 0.16) {
    var aimX = target.x + target.vx * 0.28;
    var aimY = target.y + target.vy * 0.28;
    var surfaces = [
      { axis: "x", value: BR },
      { axis: "x", value: W - BR },
      { axis: "y", value: BR },
      { axis: "y", value: H - BR }
    ];
    var bestBank = 1e9;
    var bestBang = aim;
    for (i = 0; i < surfaces.length; i++) {
      var surface = surfaces[i];
      var mirX = surface.axis === "x" ? 2 * surface.value - aimX : aimX;
      var mirY = surface.axis === "y" ? 2 * surface.value - aimY : aimY;
      var mdx = mirX - x;
      var mdy = mirY - y;
      if (Math.abs(mdx) + Math.abs(mdy) < 1) continue;
      var tt = surface.axis === "x" ? (surface.value - x) / mdx : (surface.value - y) / mdy;
      if (!(tt > 0.08) || tt > 0.9) continue;
      var hx = x + mdx * tt;
      var hy = y + mdy * tt;
      if (hx < BR || hy < BR || hx > W - BR || hy > H - BR) continue;
      var bang = Math.atan2(mdy, mdx);
      if (Math.abs(grokNorm(bang - angle)) > 0.8) continue;
      var bank = shotReport(x, y, bang, target);
      if (bank.enemyBounce > 0 && bank.enemyBounce <= 1 && bank.enemyT < 0.78 && bank.escape.ok && bank.enemyT < bestBank) {
        bestBank = bank.enemyT;
        bestBang = bang;
      }
    }
    if (bestBank < 1e8) aim = bestBang;
  }

  function sidestep() {
    var base = Math.atan2(target.y - y, target.x - x);
    function score(ang) {
      var clear = room(x, y, ang);
      var reach = Math.min(36, Math.max(8, clear - 8));
      var px = x + Math.cos(ang) * reach;
      var py = y + Math.sin(ang) * reach;
      var hidden = segmentBlocked(px, py, target.x, target.y) ? 70 : 0;
      return clear + hidden;
    }
    var a = base + grokMem.side * 1.05;
    var bth = base - grokMem.side * 1.05;
    if (score(a) + 8 < score(bth)) {
      grokMem.side = -grokMem.side;
      return bth;
    }
    return a;
  }

  function openDir(preferSee) {
    var bestA = angle;
    var bestS = -1e9;
    for (var k = 0; k < 8; k++) {
      var ang = k * Math.PI / 4;
      var clear = room(x, y, ang);
      if (clear < 22) continue;
      var step = Math.min(42, clear - 6);
      var px = x + Math.cos(ang) * step;
      var py = y + Math.sin(ang) * step;
      var see = target && !segmentBlocked(px, py, target.x, target.y) ? 1 : 0;
      var to = target ? Math.atan2(target.y - y, target.x - x) : 0;
      var lateral = target ? Math.abs(Math.sin(grokNorm(ang - to))) : 0;
      var sc = clear * 0.25 + (preferSee ? see * 140 : (1 - see) * 50 + lateral * 24);
      if (target) sc -= Math.sqrt((px - target.x) * (px - target.x) + (py - target.y) * (py - target.y)) * 0.08;
      if (sc > bestS) { bestS = sc; bestA = ang; }
    }
    return bestA;
  }

  var fromSpawn = Math.sqrt((x - grokMem.sx) * (x - grokMem.sx) + (y - grokMem.sy) * (y - grokMem.sy));
  var aimErr = target ? Math.abs(grokNorm(aim - angle)) : 9;
  var leaving = tick < grokMem.leaveUntil && cooldown > 0.18;
  var bulletOnMe = packs.length > 0 && stopP.miss < SAFE && stopP.time < 0.85;

  if (!dodge) {
    if (leaving) {
      heading = grokMem.leaveAng;
      move = room(x, y, heading) >= 18 ? "forward" : "stop";
    } else if (fromSpawn < 64 && !(aimErr < 0.22 && cooldown <= DT + 1e-3 && target && target.los)) {
      heading = target ? sidestep() : openDir(false);
      move = "forward";
    } else if (target && target.los && (cooldown <= 0.24 || aimErr < 0.28)) {
      aiming = true;
      heading = aim;
      if (target.dist < 140) move = "backward";
      else if (target.dist > 270 && target.facing < 0.25) move = "forward";
      else move = "stop";
    } else if (target && target.los) {
      heading = sidestep();
      move = "forward";
    } else if (target) {
      heading = openDir(!bulletOnMe);
      move = "forward";
    } else {
      heading = openDir(false);
      move = "forward";
    }

    if (!aiming && !leaving && tick < grokMem.commitUntil) {
      heading = grokMem.commitAng;
      move = "forward";
    }

    if (!aiming && !leaving && grokMem.stuck >= 4) {
      grokMem.side = -grokMem.side;
      grokMem.sideTick = tick;
      heading = openDir(!bulletOnMe);
      move = "forward";
      grokMem.commitAng = heading;
      grokMem.commitUntil = tick + 7;
      grokMem.stuck = 0;
    }

    var travel = move === "backward" ? angle + Math.PI : angle;
    if (move !== "stop" && !pathClear(x, y, travel, 14)) {
      var alt = move === "forward" ? "backward" : "forward";
      var altDir = alt === "backward" ? angle + Math.PI : angle;
      if (pathClear(x, y, altDir, 14) && grokMem.flipTick !== tick - 1) {
        move = alt;
        grokMem.flipTick = tick;
      } else {
        heading = angle + grokMem.side * Math.PI / 2;
        if (room(x, y, heading) < room(x, y, heading + Math.PI)) heading += Math.PI;
        move = pathClear(x, y, heading, 12) ? "forward" : "stop";
        grokMem.flipTick = tick;
        grokMem.commitAng = heading;
        grokMem.commitUntil = tick + 6;
      }
    }

    if (packs.length) {
      var picked = move === "forward" ? fwdP : move === "backward" ? backP : stopP;
      if (picked.miss >= 0 && picked.miss < SAFE && picked.time < 0.9) {
        if (stopP.miss >= SAFE) move = "stop";
        else if (move !== "forward" && fwdP.miss >= SAFE) move = "forward";
        else if (move !== "backward" && backP.miss >= SAFE) move = "backward";
      }
    }
  }

  if (!dodge && target && cooldown <= DT + 1e-3 && Math.abs(grokNorm(aim - angle)) <= MAX_STEP * 1.05) {
    heading = aim;
  }

  var err = grokNorm(heading - angle);
  var turn = "none";
  var amount = 0;
  var newAngle = angle;
  if (Math.abs(err) > 0.012) {
    amount = Math.abs(err) / MAX_STEP;
    if (amount > 1) amount = 1;
    amount = Math.round(amount * 1000) / 1000;
    if (amount >= 0.02 && amount <= 1) {
      turn = err > 0 ? "right" : "left";
      newAngle = grokNorm(angle + (err > 0 ? 1 : -1) * MAX_STEP * amount);
    } else {
      amount = 0;
      turn = "none";
    }
  }

  var moveDir = move === "forward" ? 1 : move === "backward" ? -1 : 0;
  var nx = x;
  var ny = y;
  if (moveDir !== 0) {
    var stepX = Math.cos(newAngle) * 90 * DT;
    var stepY = Math.sin(newAngle) * 90 * DT;
    if (!occupied(x + stepX * moveDir, y + stepY * moveDir, 0)) {
      nx = x + stepX * moveDir;
      ny = y + stepY * moveDir;
    } else {
      move = "stop";
      moveDir = 0;
    }
  }

  var fire = false;
  if (cooldown <= DT + 1e-4 && target && muzzleClear(nx, ny, newAngle)) {
    var cone = Math.max(0.06, Math.min(0.16, 20 / Math.max(36, target.dist)));
    if (Math.abs(grokNorm(aim - newAngle)) <= cone) {
      var fired = shotReport(nx, ny, newAngle, target);
      var lx = -Math.sin(newAngle);
      var ly = Math.cos(newAngle);
      var lat = Math.abs(target.vx * lx + target.vy * ly);
      var cap = lat < 24 ? 0.7 : lat < 52 ? 0.46 : 0.3;
      if (target.dist > 260) cap = Math.min(cap, 0.48);
      if (fired.enemyBounce > 0) cap = Math.min(cap, 0.55);
      var urgentStop = dodge && stopP.miss < 22 && stopP.time < 0.45;
      if (!urgentStop && fired.enemyT < cap && fired.enemyBounce <= 1 && fired.escape.ok) {
        fire = true;
        if (fired.escape.mustLeave) {
          var sign = fired.escape.sign;
          var leave = newAngle + sign * 1.15;
          if (room(nx, ny, leave) < 22) {
            sign = -sign;
            leave = newAngle + sign * 1.15;
          }
          grokMem.leaveAng = leave;
          grokMem.leaveUntil = tick + 12;
          grokMem.side = sign;
        }
      }
    }
  }

  grokMem.tick = tick;
  grokMem.x = x;
  grokMem.y = y;
  grokMem.lastMove = move;

  var action = {
    move: move === "forward" || move === "backward" ? move : "stop",
    turn: turn === "left" || turn === "right" ? turn : "none",
    fire: fire === true
  };
  if (action.turn !== "none") action.turnAmount = amount > 0 && amount <= 1 ? amount : 1;
  return action;
}

function grokReset() {
  grokMem.tick = -1;
  grokMem.enemies = {};
  grokMem.x = 0;
  grokMem.y = 0;
  grokMem.stuck = 0;
  grokMem.lastMove = "stop";
  grokMem.targetId = "";
  grokMem.side = 1;
  grokMem.sideTick = -99;
  grokMem.sx = 0;
  grokMem.sy = 0;
  grokMem.haveSpawn = 0;
  grokMem.leaveAng = 0;
  grokMem.leaveUntil = -1;
  grokMem.commitAng = 0;
  grokMem.commitUntil = -1;
  grokMem.flipTick = -99;
}

function grokNum(value, fallback) {
  return typeof value === "number" && isFinite(value) ? value : fallback;
}

function grokNorm(angle) {
  return Math.atan2(Math.sin(angle), Math.cos(angle));
}
