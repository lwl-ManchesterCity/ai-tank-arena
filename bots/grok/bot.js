var grokMem = {
  tick: -1,
  enemies: {},
  x: 0,
  y: 0,
  stuck: 0,
  idle: 0,
  lastMove: "stop",
  moveTick: -99,
  targetId: "",
  side: 1,
  sideTick: -999,
  dodgeAng: 0,
  dodgeMove: "",
  dodgeUntil: -1,
  peekX: 0,
  peekY: 0,
  peekUntil: -1,
  myId: "",
  pending: null
};

function decide(observation) {
  try {
    return grokAct(observation);
  } catch (err) {
    return { move: "stop", turn: "none", fire: false };
  }
}

function grokAct(o) {
  if (!o || !o.self || !o.map) return { move: "stop", turn: "none", fire: false };

  var tick = grokNum(o.tick, 0);
  if (!(tick >= grokMem.tick && tick - grokMem.tick <= 45)) grokReset();

  var W = grokNum(o.map.width, 960);
  var H = grokNum(o.map.height, 640);
  if (W < 80) W = 960;
  if (H < 80) H = 640;
  var x = grokNum(o.self.x, W / 2);
  var y = grokNum(o.self.y, H / 2);
  var angle = grokNorm(grokNum(o.self.angle, 0));
  var hp = grokNum(o.self.hp, 3);
  var cooldown = grokNum(o.self.cooldown, 0);
  var DT = 1 / 30;
  var STEP = Math.PI * 1.6 * DT;
  var R = 17;
  var BS = 330;
  var MUZZLE = 22;

  var rects = [];
  var raw = o.map.obstacles;
  var i;
  if (raw && typeof raw.length === "number") {
    var nObs = raw.length > 40 ? 40 : raw.length;
    for (i = 0; i < nObs; i++) {
      var item = raw[i];
      if (!item) continue;
      var rw = grokNum(item.width, 0);
      var rh = grokNum(item.height, 0);
      if (rw > 0 && rh > 0) rects.push({ x: grokNum(item.x, 0), y: grokNum(item.y, 0), w: rw, h: rh });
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
      var key = "$" + id;
      var prev = grokMem.enemies[key];
      var evx = 0;
      var evy = 0;
      var stable = 0;
      if (prev && tick > prev.tick && tick - prev.tick <= 6) {
        var et = (tick - prev.tick) * DT;
        evx = (e.x - prev.x) / et;
        evy = (e.y - prev.y) / et;
        var esp = Math.sqrt(evx * evx + evy * evy);
        if (esp > 96) {
          evx *= 96 / esp;
          evy *= 96 / esp;
          esp = 96;
        }
        var jump = Math.sqrt((evx - prev.vx) * (evx - prev.vx) + (evy - prev.vy) * (evy - prev.vy));
        stable = jump < 28 ? prev.stable + 1 : 0;
      }
      nextMem[key] = { x: e.x, y: e.y, vx: evx, vy: evy, tick: tick, stable: stable };
      enemies.push({
        id: id,
        x: e.x,
        y: e.y,
        vx: evx,
        vy: evy,
        angle: grokNorm(grokNum(e.angle, 0)),
        hp: grokNum(e.hp, 3),
        stable: stable
      });
    }
  }
  grokMem.enemies = nextMem;

  var bullets = [];
  var inputBullets = o.bullets;
  if (inputBullets && typeof inputBullets.length === "number") {
    var nBu = inputBullets.length > 40 ? 40 : inputBullets.length;
    for (i = 0; i < nBu; i++) {
      var b = inputBullets[i];
      if (!b || !isFinite(b.x) || !isFinite(b.y) || !isFinite(b.vx) || !isFinite(b.vy)) continue;
      var bsp = Math.sqrt(b.vx * b.vx + b.vy * b.vy);
      if (bsp < 1 || bsp > 2000) continue;
      bullets.push({
        x: b.x,
        y: b.y,
        vx: b.vx,
        vy: b.vy,
        ownerId: typeof b.ownerId === "string" ? b.ownerId : "",
        d: (b.x - x) * (b.x - x) + (b.y - y) * (b.y - y)
      });
    }
  }
  if (bullets.length > 20) {
    bullets.sort(function (a, c) { return a.d - c.d; });
    bullets.length = 20;
  }

  if (grokMem.pending && tick > grokMem.pending.tick && tick - grokMem.pending.tick <= 2) {
    var pend = grokMem.pending;
    var pdt = (tick - pend.tick) * DT;
    var expectX = pend.x + pend.vx * pdt;
    var expectY = pend.y + pend.vy * pdt;
    var bestClaim = 36;
    for (i = 0; i < bullets.length; i++) {
      var claim = Math.sqrt((bullets[i].x - expectX) * (bullets[i].x - expectX) + (bullets[i].y - expectY) * (bullets[i].y - expectY));
      if (claim < bestClaim && Math.abs(bullets[i].vx - pend.vx) < 60 && Math.abs(bullets[i].vy - pend.vy) < 60) {
        bestClaim = claim;
        grokMem.myId = bullets[i].ownerId;
      }
    }
  }

  if (grokMem.tick >= 0 && tick === grokMem.tick + 1) {
    var moved = Math.sqrt((x - grokMem.x) * (x - grokMem.x) + (y - grokMem.y) * (y - grokMem.y));
    if (grokMem.lastMove !== "stop" && moved < 0.35) grokMem.stuck += 1;
    else grokMem.stuck = grokMem.stuck > 0 ? grokMem.stuck - 1 : 0;
  }

  function hitBound(px, py, vx, vy, maxT, boxes, minX, minY, maxX, maxY) {
    var best = maxT;
    var flipX = false;
    var flipY = false;
    var hit = false;
    var rect = null;
    function take(t, fx, fy, box) {
      if (!(t >= -1e-8) || t > best + 1e-8) return;
      if (t < best - 1e-8) {
        best = t < 0 ? 0 : t;
        flipX = fx;
        flipY = fy;
        hit = true;
        rect = box || null;
      } else if (hit) {
        flipX = flipX || fx;
        flipY = flipY || fy;
      }
    }
    if (vx > 1e-8) take((maxX - px) / vx, true, false, null);
    else if (vx < -1e-8) take((minX - px) / vx, true, false, null);
    if (vy > 1e-8) take((maxY - py) / vy, false, true, null);
    else if (vy < -1e-8) take((minY - py) / vy, false, true, null);
    for (var k = 0; k < boxes.length; k++) {
      var box = boxes[k];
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
      take(entry < 0 ? 0 : entry, tx >= ty - 1e-8, ty >= tx - 1e-8, box);
    }
    return { t: best, flipX: flipX, flipY: flipY, hit: hit, rect: rect };
  }

  function traceBullet(px, py, vx, vy, duration, maxBounce) {
    var segs = [];
    var elapsed = 0;
    var bounce = 0;
    while (elapsed < duration - 1e-6 && bounce <= maxBounce && segs.length < 7) {
      var remain = duration - elapsed;
      var hit = hitBound(px, py, vx, vy, remain, rects, 0, 0, W, H);
      var travel = hit.hit ? hit.t : remain;
      if (travel < 0) travel = 0;
      segs.push({ x: px, y: py, vx: vx, vy: vy, t0: elapsed, t1: elapsed + travel, bounce: bounce });
      if (!hit.hit || bounce === maxBounce) break;
      px += vx * travel;
      py += vy * travel;
      elapsed += travel;
      if (hit.flipX) vx = -vx;
      if (hit.flipY) vy = -vy;
      var sp = Math.sqrt(vx * vx + vy * vy) || 1;
      px += vx / sp * 0.02;
      py += vy / sp * 0.02;
      bounce += 1;
    }
    return segs;
  }

  function closest(seg, px, py, pvx, pvy, win0, win1) {
    var dur = seg.t1 - seg.t0;
    var lo = 0;
    var hi = dur;
    if (win0 !== undefined) {
      lo = win0 - seg.t0;
      hi = win1 - seg.t0;
      if (lo < 0) lo = 0;
      if (hi > dur) hi = dur;
      if (hi < lo) return { dist: 1e9, time: seg.t0 };
    }
    if (hi <= 1e-8) return { dist: 1e9, time: seg.t0 };
    var ex = px + pvx * seg.t0;
    var ey = py + pvy * seg.t0;
    var rx = seg.x - ex;
    var ry = seg.y - ey;
    var rvx = seg.vx - pvx;
    var rvy = seg.vy - pvy;
    var ss = rvx * rvx + rvy * rvy;
    var u = ss > 1e-6 ? -(rx * rvx + ry * rvy) / ss : lo;
    if (u < lo) u = lo;
    else if (u > hi) u = hi;
    var dx = rx + rvx * u;
    var dy = ry + rvy * u;
    return { dist: Math.sqrt(dx * dx + dy * dy), time: seg.t0 + u };
  }

  function occupied(px, py, extra) {
    if (px < R || py < R || px > W - R || py > H - R) return true;
    for (var k = 0; k < rects.length; k++) {
      var box = rects[k];
      var cx = px < box.x ? box.x : px > box.x + box.w ? box.x + box.w : px;
      var cy = py < box.y ? box.y : py > box.y + box.h ? box.y + box.h : py;
      var dx = px - cx;
      var dy = py - cy;
      if (dx * dx + dy * dy < (R + extra) * (R + extra)) return true;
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
    var steps = dist > 16 ? 3 : 2;
    for (var s = 1; s <= steps; s++) {
      if (occupied(px + vx * dist * s / steps, py + vy * dist * s / steps, 0.5)) return false;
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

  function wallBetween(x1, y1, x2, y2) {
    var hit = hitBound(x1, y1, x2 - x1, y2 - y1, 1, rects, -1e6, -1e6, 1e6, 1e6);
    return hit.hit && hit.t < 0.98 ? hit.rect : null;
  }

  var paths = [];
  for (i = 0; i < bullets.length; i++) {
    var own = !!(grokMem.myId && bullets[i].ownerId === grokMem.myId);
    paths.push({ own: own, segs: traceBullet(bullets[i].x, bullets[i].y, bullets[i].vx, bullets[i].vy, 1.15, own ? 2 : 4) });
  }

  var threats = [];
  for (i = 0; i < paths.length; i++) {
    var path = paths[i];
    for (var s = 0; s < path.segs.length; s++) {
      var seg = path.segs[s];
      if (path.own && seg.bounce === 0) continue;
      var c = closest(seg, x, y, 0, 0);
      if (c.dist < 26 && c.time > 0.04 && c.time < 0.95) {
        threats.push({ seg: seg, dist: c.dist, time: c.time, own: path.own, urg: (26 - c.dist) / (c.time + 0.08) });
      }
    }
  }
  threats.sort(function (a, c) { return c.urg - a.urg; });
  var hard = threats.length > 0 && threats[0].dist < 21 && threats[0].time < 0.62;

  var target = null;
  var bestScore = -1e9;
  var losCount = 0;
  for (i = 0; i < enemies.length; i++) {
    var enemy = enemies[i];
    var edx = enemy.x - x;
    var edy = enemy.y - y;
    var dist = Math.sqrt(edx * edx + edy * edy) || 1;
    var los = !wallBetween(x, y, enemy.x, enemy.y);
    var facing = Math.cos(grokNorm(Math.atan2(y - enemy.y, x - enemy.x) - enemy.angle));
    enemy.dist = dist;
    enemy.los = los;
    enemy.facing = facing;
    if (los && dist < 450) losCount += 1;
    var score = (4 - enemy.hp) * 110 + 260 / (dist + 40) + (los ? 90 : 0) + Math.max(0, facing) * 24;
    if (enemy.hp <= 1) score += 70;
    if (enemy.id === grokMem.targetId) score += 40;
    if (score > bestScore) {
      bestScore = score;
      target = enemy;
    }
  }
  if (target) grokMem.targetId = target.id;

  function aimAt(en) {
    var speed = Math.sqrt(en.vx * en.vx + en.vy * en.vy);
    var useLead = speed > 18 && en.stable >= 3;
    var relX = en.x - x;
    var relY = en.y - y;
    var t = Math.sqrt(relX * relX + relY * relY) / BS;
    if (useLead) {
      var qa = en.vx * en.vx + en.vy * en.vy - BS * BS;
      var qb = 2 * (relX * en.vx + relY * en.vy);
      var qc = relX * relX + relY * relY;
      var disc = qb * qb - 4 * qa * qc;
      if (disc >= 0 && Math.abs(qa) > 1e-4) {
        var root = Math.sqrt(disc);
        var tA = (-qb - root) / (2 * qa);
        var tB = (-qb + root) / (2 * qa);
        var pick = 1e9;
        if (tA > 0.03 && tA < pick) pick = tA;
        if (tB > 0.03 && tB < pick) pick = tB;
        if (pick < 3) t = pick;
      }
      var px = en.x + en.vx * t;
      var py = en.y + en.vy * t;
      if (px < R) px = R;
      else if (px > W - R) px = W - R;
      if (py < R) py = R;
      else if (py > H - R) py = H - R;
      if (wallBetween(en.x, en.y, px, py)) {
        px = en.x;
        py = en.y;
      }
      return Math.atan2(py - y, px - x);
    }
    return Math.atan2(en.y - y, en.x - x);
  }

  function shotHits(originX, originY, ang, selfVx, selfVy) {
    if (!enemies.length) return null;
    var segs = traceBullet(originX + Math.cos(ang) * MUZZLE, originY + Math.sin(ang) * MUZZLE, Math.cos(ang) * BS, Math.sin(ang) * BS, 2.2, 2);
    var enemyT = 1e9;
    var selfT = 1e9;
    for (var s = 0; s < segs.length; s++) {
      var seg = segs[s];
      for (var n = 0; n < enemies.length; n++) {
        var en = enemies[n];
        var c = closest(seg, en.x, en.y, en.vx, en.vy);
        if (c.dist < 16.5 && c.time < enemyT) enemyT = c.time;
      }
      if (seg.bounce > 0) {
        var selfHit = closest(seg, originX, originY, selfVx, selfVy);
        if (selfHit.dist < 18 && selfHit.time < selfT) selfT = selfHit.time;
      }
    }
    return { enemyT: enemyT, selfT: selfT, segs: segs };
  }

  var aim = target ? aimAt(target) : angle;
  var desired = 190;
  if (target) desired = hp <= 1 ? 260 : target.hp <= 1 ? 150 : target.facing > 0.7 ? 220 : 180;
  var pressured = hp <= 1 || (losCount >= 2 && hp <= 2);

  if (tick - grokMem.sideTick > 36 || grokMem.stuck >= 8) {
    grokMem.side = room(x, y, angle + Math.PI / 2) >= room(x, y, angle - Math.PI / 2) ? 1 : -1;
    grokMem.sideTick = tick;
    if (grokMem.stuck >= 8) {
      grokMem.side = -grokMem.side;
      grokMem.stuck = 0;
      grokMem.peekUntil = -1;
    }
  }

  function choosePeek() {
    if (!target) return { x: W / 2, y: H / 2 };
    if (tick < grokMem.peekUntil) return { x: grokMem.peekX, y: grokMem.peekY };
    var wall = wallBetween(x, y, target.x, target.y);
    var best = null;
    var bestS = -1e9;
    var spots = [];
    if (wall) {
      var m = 40;
      spots.push([wall.x - m, wall.y + wall.h / 2]);
      spots.push([wall.x + wall.w + m, wall.y + wall.h / 2]);
      spots.push([wall.x + wall.w / 2, wall.y - m]);
      spots.push([wall.x + wall.w / 2, wall.y + wall.h + m]);
      spots.push([wall.x - m, wall.y + wall.h + m]);
      spots.push([wall.x + wall.w + m, wall.y + wall.h + m]);
      spots.push([wall.x - m, wall.y - m]);
      spots.push([wall.x + wall.w + m, wall.y - m]);
    }
    for (var k = 0; k < spots.length; k++) {
      var px = spots[k][0];
      var py = spots[k][1];
      if (px < R + 6) px = R + 6;
      else if (px > W - R - 6) px = W - R - 6;
      if (py < R + 6) py = R + 6;
      else if (py > H - R - 6) py = H - R - 6;
      if (occupied(px, py, 2)) continue;
      var see = !wallBetween(px, py, target.x, target.y);
      var dd = (px - x) * (px - x) + (py - y) * (py - y);
      var sc = (see ? 800 : 0) - Math.sqrt(dd);
      if (pressured && wallBetween(px, py, target.x, target.y)) sc += 120;
      if (sc > bestS) {
        bestS = sc;
        best = { x: px, y: py };
      }
    }
    if (!best) {
      var orbit = Math.atan2(target.y - y, target.x - x) + grokMem.side * (target.dist > desired + 50 ? 0.7 : 1.45);
      best = {
        x: x + Math.cos(orbit) * 70,
        y: y + Math.sin(orbit) * 70
      };
      if (best.x < R + 6) best.x = R + 6;
      else if (best.x > W - R - 6) best.x = W - R - 6;
      if (best.y < R + 6) best.y = R + 6;
      else if (best.y > H - R - 6) best.y = H - R - 6;
    }
    grokMem.peekX = best.x;
    grokMem.peekY = best.y;
    grokMem.peekUntil = tick + 18;
    return best;
  }

  var heading = angle;
  var move = "stop";
  var aiming = false;

  if (hard) {
    var threat = threats[0];
    if (tick >= grokMem.dodgeUntil || !grokMem.dodgeMove) {
      var tvx = threat.seg.vx;
      var tvy = threat.seg.vy;
      var tsp = Math.sqrt(tvx * tvx + tvy * tvy) || 1;
      var nx0 = -tvy / tsp;
      var ny0 = tvx / tsp;
      function sideMiss(sign) {
        var fx = x + nx0 * sign * 48;
        var fy = y + ny0 * sign * 48;
        if (occupied(fx, fy, 1)) return -1;
        var c = closest(threat.seg, x, y, nx0 * sign * 90, ny0 * sign * 90);
        return c.dist + room(x, y, Math.atan2(ny0 * sign, nx0 * sign)) * 0.02;
      }
      var plus = sideMiss(1);
      var minus = sideMiss(-1);
      var sign = plus >= minus ? 1 : -1;
      grokMem.dodgeAng = Math.atan2(ny0 * sign, nx0 * sign);
      var fwdMiss = closest(threat.seg, x, y, Math.cos(angle) * 90, Math.sin(angle) * 90).dist;
      var backMiss = closest(threat.seg, x, y, -Math.cos(angle) * 90, -Math.sin(angle) * 90).dist;
      var fwdOk = pathClear(x, y, angle, 20);
      var backOk = pathClear(x, y, angle + Math.PI, 20);
      if (fwdOk && (!backOk || fwdMiss >= backMiss)) grokMem.dodgeMove = "forward";
      else if (backOk) grokMem.dodgeMove = "backward";
      else grokMem.dodgeMove = "stop";
      grokMem.dodgeUntil = tick + 8;
    }
    heading = grokMem.dodgeAng;
    move = grokMem.dodgeMove;
    if (move === "forward" && !pathClear(x, y, angle, 16)) move = pathClear(x, y, angle + Math.PI, 16) ? "backward" : "stop";
    if (move === "backward" && !pathClear(x, y, angle + Math.PI, 16)) move = pathClear(x, y, angle, 16) ? "forward" : "stop";
  } else if (target && cooldown <= 0.38 && !pressured) {
    aiming = true;
    heading = aim;
    if (target.dist > desired + 40 && pathClear(x, y, angle, 24)) move = "forward";
    else if (target.dist < desired - 50 && pathClear(x, y, angle + Math.PI, 24)) move = "backward";
    else move = "stop";
    if (Math.abs(grokNorm(aim - angle)) > 0.55) move = "stop";
  } else if (target && target.los && target.facing > 0.82 && target.dist < 380) {
    heading = Math.atan2(target.y - y, target.x - x) + grokMem.side * 1.35;
    move = "forward";
  } else {
    var peek = choosePeek();
    var toPeek = Math.atan2(peek.y - y, peek.x - x);
    var peekDist = Math.sqrt((peek.x - x) * (peek.x - x) + (peek.y - y) * (peek.y - y));
    if (target && peekDist < 28 && target.los) {
      var offset = target.dist > desired + 30 ? 0.65 : target.dist < desired - 40 ? 2.35 : 1.5;
      heading = Math.atan2(target.y - y, target.x - x) + grokMem.side * offset;
    } else {
      heading = toPeek;
    }
    move = "forward";
    if (target && cooldown < 0.55 && Math.abs(grokNorm((heading + Math.PI) - aim)) + 0.15 < Math.abs(grokNorm(heading - aim))) {
      heading = aim;
      move = "backward";
    }
  }

  if (!hard && grokMem.stuck >= 5) {
    heading = angle + grokMem.side * 1.2;
    move = "backward";
  }

  var moveAng = move === "backward" ? angle + Math.PI : angle;
  if (move !== "stop" && !pathClear(x, y, moveAng, 18)) {
    var alt = move === "forward" ? "backward" : "forward";
    var altAng = alt === "backward" ? angle + Math.PI : angle;
    if (!aiming && pathClear(x, y, altAng, 18) && tick - grokMem.moveTick > 5) move = alt;
    else move = "stop";
  }

  if (!hard && move !== grokMem.lastMove && grokMem.lastMove !== "stop" && tick - grokMem.moveTick < 5 && pathClear(x, y, grokMem.lastMove === "backward" ? angle + Math.PI : angle, 16)) {
    move = grokMem.lastMove;
  }

  var face = move === "backward" && !aiming && !hard ? angle + Math.PI : heading;
  var turnDelta = grokNorm((aiming || hard ? heading : face) - (move === "backward" && !aiming && !hard ? angle + Math.PI : angle));
  if (aiming || hard) turnDelta = grokNorm(heading - angle);
  var turn = "none";
  if (turnDelta > STEP * 0.5) turn = "right";
  else if (turnDelta < -STEP * 0.5) turn = "left";

  if (move === "stop") grokMem.idle += 1;
  else grokMem.idle = 0;
  if (grokMem.idle > 14 && !hard && !aiming) {
    if (pathClear(x, y, angle, 22)) move = "forward";
    else if (pathClear(x, y, angle + Math.PI, 22)) move = "backward";
    else if (turn === "none") turn = grokMem.side > 0 ? "right" : "left";
  }

  var newAngle = grokNorm(angle + (turn === "right" ? STEP : turn === "left" ? -STEP : 0));
  var moveDir = move === "forward" ? 1 : move === "backward" ? -1 : 0;
  var nx = x + Math.cos(newAngle) * 90 * DT * moveDir;
  var ny = y + Math.sin(newAngle) * 90 * DT * moveDir;
  if (moveDir !== 0 && occupied(nx, ny, 0)) {
    nx = x;
    ny = y;
  }
  var selfVx = moveDir === 0 ? 0 : Math.cos(newAngle) * 90 * moveDir;
  var selfVy = moveDir === 0 ? 0 : Math.sin(newAngle) * 90 * moveDir;
  var fire = false;
  if (cooldown <= DT + 1e-4 && target) {
    var fired = shotHits(nx, ny, newAngle, selfVx, selfVy);
    var speed = Math.sqrt(target.vx * target.vx + target.vy * target.vy);
    var trustworthy = speed < 26 || target.stable >= 4 || target.dist < 165;
    var aligned = Math.abs(grokNorm(aim - newAngle)) < Math.max(0.045, Math.min(0.16, 18 / Math.max(40, target.dist)));
    var cap = trustworthy ? 1.7 : 0.85;
    fire = !!(fired && fired.enemyT < cap && fired.enemyT + 0.04 < fired.selfT && (trustworthy || aligned));
    if (fire && hard && threats[0].time < 0.28) fire = false;
  }

  if (fire) {
    grokMem.pending = {
      tick: tick,
      x: nx + Math.cos(newAngle) * MUZZLE,
      y: ny + Math.sin(newAngle) * MUZZLE,
      vx: Math.cos(newAngle) * BS,
      vy: Math.sin(newAngle) * BS
    };
  }

  if (move !== grokMem.lastMove) grokMem.moveTick = tick;
  grokMem.tick = tick;
  grokMem.x = x;
  grokMem.y = y;
  grokMem.lastMove = move;

  return {
    move: move === "forward" || move === "backward" ? move : "stop",
    turn: turn === "left" || turn === "right" ? turn : "none",
    fire: fire === true
  };
}

function grokReset() {
  grokMem.tick = -1;
  grokMem.enemies = {};
  grokMem.x = 0;
  grokMem.y = 0;
  grokMem.stuck = 0;
  grokMem.idle = 0;
  grokMem.lastMove = "stop";
  grokMem.moveTick = -99;
  grokMem.targetId = "";
  grokMem.side = 1;
  grokMem.sideTick = -999;
  grokMem.dodgeAng = 0;
  grokMem.dodgeMove = "";
  grokMem.dodgeUntil = -1;
  grokMem.peekX = 0;
  grokMem.peekY = 0;
  grokMem.peekUntil = -1;
  grokMem.myId = "";
  grokMem.pending = null;
}

function grokNum(value, fallback) {
  return typeof value === "number" && isFinite(value) ? value : fallback;
}

function grokNorm(angle) {
  return Math.atan2(Math.sin(angle), Math.cos(angle));
}
