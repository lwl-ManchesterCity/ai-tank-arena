var S = {
  lastTick: -1,
  prevEnemies: {},
  enemyVel: {},
  bulletSpeed: 260,
  still: 0,
  lastX: 0,
  lastY: 0,
  wander: 0.7,
  reposUntil: -1
};

var TANK_R = 15;
var DT = 1 / 30;
var TURN_STEP = 0.1;
var MOVE_STEP = 3;

function num(v, d) {
  return (typeof v === "number" && isFinite(v)) ? v : d;
}

function clamp(v, lo, hi) {
  return v < lo ? lo : (v > hi ? hi : v);
}

function angNorm(a) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function angDiff(target, current) {
  return angNorm(target - current);
}

function hypot(x, y) {
  return Math.sqrt(x * x + y * y);
}

function segRect(x1, y1, x2, y2, r, pad) {
  var loX = r.x - pad, hiX = r.x + r.width + pad;
  var loY = r.y - pad, hiY = r.y + r.height + pad;
  var dx = x2 - x1, dy = y2 - y1;
  var t0 = 0, t1 = 1, ta, tb, tmp;
  if (Math.abs(dx) < 1e-9) {
    if (x1 < loX || x1 > hiX) return false;
  } else {
    ta = (loX - x1) / dx; tb = (hiX - x1) / dx;
    if (ta > tb) { tmp = ta; ta = tb; tb = tmp; }
    t0 = Math.max(t0, ta); t1 = Math.min(t1, tb);
    if (t0 > t1) return false;
  }
  if (Math.abs(dy) < 1e-9) {
    if (y1 < loY || y1 > hiY) return false;
  } else {
    ta = (loY - y1) / dy; tb = (hiY - y1) / dy;
    if (ta > tb) { tmp = ta; ta = tb; tb = tmp; }
    t0 = Math.max(t0, ta); t1 = Math.min(t1, tb);
    if (t0 > t1) return false;
  }
  return true;
}

function clearPath(x1, y1, x2, y2, obs, pad) {
  for (var i = 0; i < obs.length; i++) {
    if (segRect(x1, y1, x2, y2, obs[i], pad)) return false;
  }
  return true;
}

function pointBlocked(x, y, W, H, obs, pad, margin) {
  if (x < margin || x > W - margin || y < margin || y > H - margin) return true;
  for (var i = 0; i < obs.length; i++) {
    var r = obs[i];
    if (x > r.x - pad && x < r.x + r.width + pad &&
        y > r.y - pad && y < r.y + r.height + pad) return true;
  }
  return false;
}

function lookaheadClear(x, y, ang, W, H, obs) {
  var c = Math.cos(ang), s = Math.sin(ang);
  for (var d = 26; d <= 58; d += 16) {
    if (pointBlocked(x + c * d, y + s * d, W, H, obs, TANK_R + 2, 16)) return false;
  }
  return true;
}

function simBullet(x, y, vx, vy, W, H, obs, steps, cb) {
  var bounces = 0;
  for (var i = 0; i < steps; i++) {
    var nx = x + vx * DT;
    var ny = y + vy * DT;
    if (nx < 0) { nx = -nx; vx = -vx; bounces++; }
    else if (nx > W) { nx = 2 * W - nx; vx = -vx; bounces++; }
    if (ny < 0) { ny = -ny; vy = -vy; bounces++; }
    else if (ny > H) { ny = 2 * H - ny; vy = -vy; bounces++; }
    if (bounces > 2) return;
    for (var j = 0; j < obs.length; j++) {
      var r = obs[j];
      if (nx > r.x && nx < r.x + r.width && ny > r.y && ny < r.y + r.height) {
        if (x <= r.x || x >= r.x + r.width) { vx = -vx; nx = x; }
        else { vy = -vy; ny = y; }
        bounces++;
        break;
      }
    }
    if (bounces > 2) return;
    x = nx; y = ny;
    if (cb && cb(x, y, i, vx, vy)) return;
  }
}

function buildPaths(bullets, W, H, obs) {
  var paths = [];
  for (var i = 0; i < bullets.length; i++) {
    var b = bullets[i];
    var pts = [];
    simBullet(b.x, b.y, b.vx, b.vy, W, H, obs, 48, function (x, y, idx, vx, vy) {
      pts.push({ x: x, y: y, vx: vx, vy: vy });
      return false;
    });
    paths.push(pts);
  }
  return paths;
}

function findThreat(paths, me) {
  var best = null;
  for (var i = 0; i < paths.length; i++) {
    var p = paths[i];
    for (var j = 0; j < p.length; j++) {
      if (hypot(p[j].x - me.x, p[j].y - me.y) < TANK_R + 10) {
        var t = j * DT;
        if (!best || t < best.t) best = { t: t, vx: p[j].vx, vy: p[j].vy };
        break;
      }
    }
  }
  return best;
}

function evadeAction(me, paths, goalAngle, W, H, obs) {
  var moves = ["forward", "backward", "stop"];
  var turns = ["none", "left", "right"];
  var best = null, bestScore = -1e9;
  var gc = Math.cos(goalAngle), gs = Math.sin(goalAngle);
  for (var mi = 0; mi < 3; mi++) {
    for (var ti = 0; ti < 3; ti++) {
      var a = me.angle, x = me.x, y = me.y;
      var da = turns[ti] === "right" ? TURN_STEP : (turns[ti] === "left" ? -TURN_STEP : 0);
      var sp = moves[mi] === "forward" ? MOVE_STEP : (moves[mi] === "backward" ? -MOVE_STEP : 0);
      var minD = 1e9;
      for (var step = 0; step < 30; step++) {
        a += da;
        x += Math.cos(a) * sp;
        y += Math.sin(a) * sp;
        x = clamp(x, TANK_R, W - TANK_R);
        y = clamp(y, TANK_R, H - TANK_R);
        for (var pi = 0; pi < paths.length; pi++) {
          var p = paths[pi];
          if (step < p.length) {
            var d = hypot(p[step].x - x, p[step].y - y);
            if (d < minD) minD = d;
          }
        }
      }
      var score = Math.min(minD, 70);
      if (pointBlocked(x, y, W, H, obs, TANK_R, 15)) score -= 60;
      score += ((x - me.x) * gc + (y - me.y) * gs) * 0.2;
      if (score > bestScore) {
        bestScore = score;
        best = { move: moves[mi], turn: turns[ti] };
      }
    }
  }
  return best || { move: "stop", turn: "none" };
}

function ownShotSafe(me, ang, W, H, obs, speed) {
  var c = Math.cos(ang), s = Math.sin(ang);
  var mx = me.x + c * (TANK_R + 8);
  var my = me.y + s * (TANK_R + 8);
  if (pointBlocked(mx, my, W, H, obs, 0, 0)) return false;
  var safe = true;
  simBullet(mx, my, c * speed, s * speed, W, H, obs, 66, function (x, y, i) {
    if (i > 6 && hypot(x - me.x, y - me.y) < TANK_R + 8) {
      safe = false;
      return true;
    }
    return false;
  });
  return safe;
}

function bankAngle(me, px, py, W, H, obs, speed) {
  var mirrors = [
    { x: -px, y: py },
    { x: 2 * W - px, y: py },
    { x: px, y: -py },
    { x: px, y: 2 * H - py }
  ];
  for (var i = 0; i < mirrors.length; i++) {
    var ang = Math.atan2(mirrors[i].y - me.y, mirrors[i].x - me.x);
    var c = Math.cos(ang), s = Math.sin(ang);
    var mx = me.x + c * (TANK_R + 8);
    var my = me.y + s * (TANK_R + 8);
    var hit = false;
    simBullet(mx, my, c * speed, s * speed, W, H, obs, 90, function (x, y, idx) {
      if (idx > 4 && hypot(x - px, y - py) < 20) { hit = true; return true; }
      return false;
    });
    if (hit && ownShotSafe(me, ang, W, H, obs, speed)) return ang;
  }
  return null;
}

function navAngle(me, wx, wy, W, H, obs) {
  var base = Math.atan2(wy - me.y, wx - me.x);
  var offsets = [0, 0.5, -0.5, 1.0, -1.0, 1.6, -1.6, 2.3, -2.3, Math.PI];
  for (var i = 0; i < offsets.length; i++) {
    var a = angNorm(base + offsets[i]);
    if (lookaheadClear(me.x, me.y, a, W, H, obs)) return a;
  }
  return base;
}

function coverPoint(me, enemies, W, H, obs) {
  var best = null, bestScore = -1e9;
  for (var k = 0; k < 8; k++) {
    var a = k * Math.PI / 4 + 0.35;
    var cx = me.x + Math.cos(a) * 115;
    var cy = me.y + Math.sin(a) * 115;
    if (pointBlocked(cx, cy, W, H, obs, TANK_R + 4, 22)) continue;
    var score = 0, minD = 1e9;
    for (var i = 0; i < enemies.length; i++) {
      var e = enemies[i];
      var d = hypot(cx - e.x, cy - e.y);
      if (d < minD) minD = d;
      if (!clearPath(cx, cy, e.x, e.y, obs, 2)) score += 160;
    }
    score += Math.min(minD, 400) * 0.4;
    if (score > bestScore) { bestScore = score; best = { x: cx, y: cy }; }
  }
  return best;
}

function decide(observation) {
  var action = { move: "stop", turn: "none", fire: false };
  try {
    if (!observation || typeof observation !== "object") return action;
    var tick = num(observation.tick, 0);
    if (tick <= S.lastTick) {
      S.prevEnemies = {};
      S.enemyVel = {};
      S.still = 0;
      S.reposUntil = -1;
    }

    var map = observation.map || {};
    var W = num(map.width, 960), H = num(map.height, 640);
    var obs = [];
    if (Object.prototype.toString.call(map.obstacles) === "[object Array]") {
      for (var i = 0; i < map.obstacles.length && obs.length < 40; i++) {
        var o = map.obstacles[i];
        if (!o) continue;
        var r = { x: num(o.x, 0), y: num(o.y, 0), width: num(o.width, 0), height: num(o.height, 0) };
        if (r.width > 0 && r.height > 0) obs.push(r);
      }
    }

    var s = observation.self;
    if (!s) { S.lastTick = tick; return action; }
    var me = {
      x: num(s.x, W / 2), y: num(s.y, H / 2),
      angle: angNorm(num(s.angle, 0)),
      hp: num(s.hp, 3), cooldown: num(s.cooldown, 1)
    };

    var enemies = [];
    if (Object.prototype.toString.call(observation.enemies) === "[object Array]") {
      for (var i = 0; i < observation.enemies.length && enemies.length < 8; i++) {
        var e = observation.enemies[i];
        if (!e) continue;
        var en = {
          id: (typeof e.id === "string") ? e.id : ("e" + i),
          x: num(e.x, 0), y: num(e.y, 0),
          angle: angNorm(num(e.angle, 0)), hp: num(e.hp, 3)
        };
        var gap = tick - S.lastTick;
        var prev = S.prevEnemies[en.id];
        var nvx = 0, nvy = 0;
        if (prev && gap > 0 && gap <= 10) {
          var dt = gap * DT;
          nvx = (en.x - prev.x) / dt;
          nvy = (en.y - prev.y) / dt;
          var vm = hypot(nvx, nvy);
          if (vm > 110) { nvx *= 110 / vm; nvy *= 110 / vm; }
        }
        var old = S.enemyVel[en.id] || { vx: 0, vy: 0 };
        S.enemyVel[en.id] = { vx: old.vx * 0.4 + nvx * 0.6, vy: old.vy * 0.4 + nvy * 0.6 };
        S.prevEnemies[en.id] = { x: en.x, y: en.y };
        en.vx = S.enemyVel[en.id].vx;
        en.vy = S.enemyVel[en.id].vy;
        en.dist = hypot(en.x - me.x, en.y - me.y);
        enemies.push(en);
      }
    }

    var bullets = [];
    if (Object.prototype.toString.call(observation.bullets) === "[object Array]") {
      var sum = 0, cnt = 0;
      for (var i = 0; i < observation.bullets.length && bullets.length < 16; i++) {
        var b = observation.bullets[i];
        if (!b) continue;
        var bn = { x: num(b.x, 0), y: num(b.y, 0), vx: num(b.vx, 0), vy: num(b.vy, 0) };
        var bm = hypot(bn.vx, bn.vy);
        if (bm > 30 && bm < 2000) { sum += bm; cnt++; }
        bullets.push(bn);
      }
      if (cnt > 0) S.bulletSpeed = S.bulletSpeed * 0.8 + (sum / cnt) * 0.2;
    }

    if (hypot(me.x - S.lastX, me.y - S.lastY) < 1.5) S.still++;
    else S.still = 0;
    S.lastX = me.x; S.lastY = me.y;
    if (S.still > 20) {
      S.reposUntil = tick + 35;
      S.wander = angNorm(S.wander + 2.4);
      S.still = 0;
    }
    S.lastTick = tick;

    var paths = buildPaths(bullets, W, H, obs);
    var threat = findThreat(paths, me);

    var target = null, bestScore = 1e9;
    for (var i = 0; i < enemies.length; i++) {
      var e = enemies[i];
      var toE = Math.atan2(e.y - me.y, e.x - me.x);
      var score = e.dist + e.hp * 160 + Math.abs(angDiff(toE, me.angle)) * 50;
      if (!clearPath(me.x, me.y, e.x, e.y, obs, 2)) score += 130;
      var toMe = Math.atan2(me.y - e.y, me.x - e.x);
      if (Math.abs(angDiff(toMe, e.angle)) < 0.3) score -= 70;
      if (score < bestScore) { bestScore = score; target = e; }
    }

    var aimAngle = me.angle, losClear = false, bank = null;
    var px = me.x, py = me.y;
    if (target) {
      var t = target.dist / S.bulletSpeed;
      px = target.x; py = target.y;
      for (var k = 0; k < 3; k++) {
        px = clamp(target.x + target.vx * t, 0, W);
        py = clamp(target.y + target.vy * t, 0, H);
        t = hypot(px - me.x, py - me.y) / S.bulletSpeed;
      }
      aimAngle = Math.atan2(py - me.y, px - me.x);
      losClear = clearPath(me.x, me.y, px, py, obs, 2);
      if (!losClear && me.cooldown <= 0 && target.dist < 430 && target.dist > 90) {
        bank = bankAngle(me, px, py, W, H, obs, S.bulletSpeed);
      }
    }

    var fireTol = target ? clamp(22 / Math.max(target.dist, 1), 0.06, 0.28) : 0.1;
    var canFireNow = false;
    var heading = me.angle;
    var moveMode = "stop";
    var goalAngle = me.angle;

    var wantShoot = target && me.cooldown <= 0 && target.dist < 480 &&
                    (losClear || bank !== null || target.dist < 90);

    if (threat && threat.t < 1.0) {
      if (target) {
        goalAngle = Math.atan2(me.y - target.y, me.x - target.x);
      } else {
        goalAngle = angNorm(S.wander + tick * 0.003);
      }
      var ev = evadeAction(me, paths, goalAngle, W, H, obs);
      action.move = ev.move;
      action.turn = ev.turn;
      if (wantShoot && threat.t > 0.3 &&
          Math.abs(angDiff(aimAngle, me.angle)) < fireTol &&
          ownShotSafe(me, me.angle, W, H, obs, S.bulletSpeed)) {
        action.fire = true;
      }
      return action;
    }

    if (wantShoot) {
      heading = (bank !== null && !losClear) ? bank : aimAngle;
      var diffA = angDiff(heading, me.angle);
      if (Math.abs(diffA) < 0.3) {
        var range = 230;
        if (me.hp <= 1) range = 330;
        if (target.hp <= 1) range = 170;
        if (target.dist > range + 40 && lookaheadClear(me.x, me.y, me.angle, W, H, obs)) {
          moveMode = "forward";
        } else if (target.dist < range - 40) {
          moveMode = "backward";
        } else {
          moveMode = "stop";
        }
      } else {
        moveMode = "stop";
      }
      if (Math.abs(diffA) < fireTol &&
          ownShotSafe(me, me.angle, W, H, obs, S.bulletSpeed)) {
        canFireNow = true;
      }
    } else if (target) {
      var range2 = 230;
      if (me.hp <= 1) range2 = 330;
      if (target.hp <= 1) range2 = 170;
      var closeCount = 0, cx = 0, cy = 0;
      for (var i = 0; i < enemies.length; i++) {
        if (enemies[i].dist < 270) { closeCount++; cx += enemies[i].x; cy += enemies[i].y; }
      }
      var wp = null;
      if (me.hp <= 1) wp = coverPoint(me, enemies, W, H, obs);
      if (!wp && closeCount >= 2) {
        var awayC = Math.atan2(me.y - cy / closeCount, me.x - cx / closeCount);
        wp = { x: me.x + Math.cos(awayC) * 150, y: me.y + Math.sin(awayC) * 150 };
        if (pointBlocked(wp.x, wp.y, W, H, obs, TANK_R + 4, 22)) wp = null;
      }
      if (!wp) {
        if (target.dist > range2 + 70) {
          wp = { x: target.x, y: target.y };
        } else if (target.dist < range2 - 70 || tick < S.reposUntil) {
          var away = Math.atan2(me.y - target.y, me.x - target.x);
          if (tick < S.reposUntil && Math.abs(target.dist - range2) <= 70) {
            away = angNorm(away + 1.2);
          }
          wp = { x: me.x + Math.cos(away) * 130, y: me.y + Math.sin(away) * 130 };
        } else {
          var toT = Math.atan2(target.y - me.y, target.x - me.x);
          var side = (Math.floor(tick / 70) % 2 === 0) ? 1 : -1;
          var sa = toT + side * Math.PI / 2;
          wp = { x: me.x + Math.cos(sa) * 110, y: me.y + Math.sin(sa) * 110 };
          if (pointBlocked(wp.x, wp.y, W, H, obs, TANK_R + 4, 22)) {
            sa = toT - side * Math.PI / 2;
            wp = { x: me.x + Math.cos(sa) * 110, y: me.y + Math.sin(sa) * 110 };
          }
        }
      }
      heading = navAngle(me, wp.x, wp.y, W, H, obs);
      moveMode = "nav";
      if (me.cooldown <= 0 && losClear &&
          Math.abs(angDiff(aimAngle, me.angle)) < fireTol &&
          ownShotSafe(me, me.angle, W, H, obs, S.bulletSpeed)) {
        canFireNow = true;
      }
    } else {
      var wa = angNorm(S.wander + tick * 0.003);
      var wx = me.x + Math.cos(wa) * 150;
      var wy = me.y + Math.sin(wa) * 150;
      if (pointBlocked(wx, wy, W, H, obs, TANK_R + 4, 24)) {
        S.wander = angNorm(S.wander + 1.3);
        wa = S.wander;
        wx = me.x + Math.cos(wa) * 150;
        wy = me.y + Math.sin(wa) * 150;
      }
      if (me.x < 90 || me.x > W - 90 || me.y < 90 || me.y > H - 90) {
        wx = W / 2 + Math.cos(wa) * 120;
        wy = H / 2 + Math.sin(wa) * 120;
      }
      heading = navAngle(me, wx, wy, W, H, obs);
      moveMode = "nav";
    }

    var diff = angDiff(heading, me.angle);
    if (diff > 0.05) action.turn = "right";
    else if (diff < -0.05) action.turn = "left";

    if (moveMode === "nav") {
      if (Math.abs(diff) < 1.0) action.move = "forward";
      else if (Math.abs(diff) > 2.4) action.move = "backward";
      else action.move = "stop";
    } else {
      action.move = moveMode;
    }

    action.fire = canFireNow;
    return action;
  } catch (err) {
    return { move: "stop", turn: "none", fire: false };
  }
}
