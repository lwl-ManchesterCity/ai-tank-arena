var S = {
  lastTick: -1,
  prevEnemies: {},
  enemyVel: {},
  still: 0,
  blocked: 0,
  lastMove: "stop",
  lastX: 0,
  lastY: 0,
  wander: 0.7,
  reposUntil: -1,
  evade: null,
  evadeUntil: -1,
  targetId: null,
  paths: {},
  rejectUntil: -1,
  fineTurn: true,
  lastAngle: 0,
  lastTurnDir: 0,
  lastTurnAmt: 1
};

var AVOID = [];

var TANK_R = 17;
var BR = 3;
var DT = 1 / 30;
var TURN_STEP = Math.PI * 1.6 / 30;
var MOVE_STEP = 3;
var BULLET_SPEED = 300;
var HIT_DIST = TANK_R + BR;
var MUZZLE = TANK_R + BR + 0.01;

function num(v, d) {
  return (typeof v === "number" && isFinite(v)) ? v : d;
}

function clamp(v, lo, hi) {
  return v < lo ? lo : (v > hi ? hi : v);
}

function angNorm(a) {
  return Math.atan2(Math.sin(a), Math.cos(a));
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
  var pad2 = pad * pad;
  for (var i = 0; i < obs.length; i++) {
    var r = obs[i];
    // Circle-rect test with rounded corners, exactly like the engine; an AABB
    // pad would create phantom pockets at wall corners where the tank can move.
    var cx = x < r.x ? r.x : (x > r.x + r.width ? r.x + r.width : x);
    var cy = y < r.y ? r.y : (y > r.y + r.height ? r.y + r.height : y);
    var dx = x - cx, dy = y - cy;
    if (dx * dx + dy * dy < pad2) return true;
  }
  return false;
}

function nearEnemy(x, y, pad) {
  for (var i = 0; i < AVOID.length; i++) {
    if (hypot(x - AVOID[i].x, y - AVOID[i].y) < pad) return true;
  }
  return false;
}

function lookaheadClear(x, y, ang, W, H, obs) {
  var c = Math.cos(ang), s = Math.sin(ang);
  for (var d = 3; d <= 60; d += 3) {
    var px = x + c * d, py = y + s * d;
    if (pointBlocked(px, py, W, H, obs, TANK_R, 18)) return false;
    if (nearEnemy(px, py, TANK_R * 2 + 2)) return false;
  }
  return true;
}

function simBullet(x, y, vx, vy, W, H, obsE, steps, cb) {
  for (var i = 0; i < steps; i++) {
    var time = DT;
    for (var b = 0; time > 1e-8 && b < 8; b++) {
      var dx = vx * time, dy = vy * time;
      var first = 1, fx = false, fy = false, t;
      if (dx > 1e-12) {
        t = (W - BR - x) / dx;
        if (t >= -1e-9 && t <= first + 1e-9) {
          if (t < first - 1e-9) { first = Math.max(0, t); fx = false; fy = false; }
          fx = true;
        }
      } else if (dx < -1e-12) {
        t = (BR - x) / dx;
        if (t >= -1e-9 && t <= first + 1e-9) {
          if (t < first - 1e-9) { first = Math.max(0, t); fx = false; fy = false; }
          fx = true;
        }
      }
      if (dy > 1e-12) {
        t = (H - BR - y) / dy;
        if (t >= -1e-9 && t <= first + 1e-9) {
          if (t < first - 1e-9) { first = Math.max(0, t); fx = false; fy = false; }
          fy = true;
        }
      } else if (dy < -1e-12) {
        t = (BR - y) / dy;
        if (t >= -1e-9 && t <= first + 1e-9) {
          if (t < first - 1e-9) { first = Math.max(0, t); fx = false; fy = false; }
          fy = true;
        }
      }
      var ex = x + dx, ey = y + dy;
      var minX = x < ex ? x : ex, maxX = x < ex ? ex : x;
      var minY = y < ey ? y : ey, maxY = y < ey ? ey : y;
      for (var j = 0; j < obsE.length; j++) {
        var r = obsE[j];
        if (maxX < r.x || minX > r.x + r.width || maxY < r.y || minY > r.y + r.height) continue;
        var tx1, tx2, ty1, ty2;
        if (dx === 0) {
          tx1 = -Infinity; tx2 = Infinity;
        } else {
          tx1 = (r.x - x) / dx; tx2 = (r.x + r.width - x) / dx;
        }
        if (dy === 0) {
          ty1 = -Infinity; ty2 = Infinity;
        } else {
          ty1 = (r.y - y) / dy; ty2 = (r.y + r.height - y) / dy;
        }
        var tx = Math.min(tx1, tx2), ty = Math.min(ty1, ty2);
        var entry = Math.max(tx, ty);
        var exit = Math.min(Math.max(tx1, tx2), Math.max(ty1, ty2));
        if (entry < -1e-9 || entry > exit || entry > first + 1e-9 || exit < 0) continue;
        var ofx = tx >= ty - 1e-9, ofy = ty >= tx - 1e-9;
        if (entry < first - 1e-9) {
          first = Math.max(0, entry); fx = ofx; fy = ofy;
        } else {
          fx = fx || ofx; fy = fy || ofy;
        }
      }
      x += dx * first;
      y += dy * first;
      if (!fx && !fy) break;
      if (fx) vx = -vx;
      if (fy) vy = -vy;
      time *= 1 - first;
      x += (vx > 0 ? 1 : -1) * 1e-7;
      y += (vy > 0 ? 1 : -1) * 1e-7;
    }
    if (cb && cb(x, y, i, vx, vy)) return;
  }
}

function buildPaths(bullets, W, H, obsE, tick, gap) {
  var paths = [];
  var cache = {};
  for (var i = 0; i < bullets.length; i++) {
    var b = bullets[i];
    var pts = [];
    var old = S.paths[b.id];
    var reuse = false;
    if (old && gap > 0 && gap <= 3 && old.tick === tick - gap && old.pts.length > gap) {
      var anchor = old.pts[gap - 1];
      if (hypot(anchor.x - b.x, anchor.y - b.y) < 2) {
        pts = old.pts.slice(gap);
        var tail = pts[pts.length - 1];
        simBullet(tail.x, tail.y, tail.vx, tail.vy, W, H, obsE, gap, function (x, y, idx, vx, vy) {
          pts.push({ x: x, y: y, vx: vx, vy: vy });
          return false;
        });
        reuse = true;
      }
    }
    if (!reuse) {
      simBullet(b.x, b.y, b.vx, b.vy, W, H, obsE, 30, function (x, y, idx, vx, vy) {
        pts.push({ x: x, y: y, vx: vx, vy: vy });
        return false;
      });
    }
    cache[b.id] = { tick: tick, pts: pts };
    paths.push(pts);
  }
  S.paths = cache;
  return paths;
}

function evadeAction(me, paths, goalAngle, W, H, obs, tick) {
  var moves = ["forward", "backward", "stop"];
  var turnOpts = [
    { turn: "none", amt: 1 },
    { turn: "left", amt: 1 },
    { turn: "right", amt: 1 },
    { turn: "left", amt: 0.5 },
    { turn: "right", amt: 0.5 }
  ];
  var best = null, bestScore = -1e9;
  var gc = Math.cos(goalAngle), gs = Math.sin(goalAngle);
  var committed = (S.evade && tick < S.evadeUntil) ? S.evade : null;
  var commitScore = -1e9;
  var nOpts = S.fineTurn ? turnOpts.length : 3;
  for (var mi = 0; mi < 3; mi++) {
    for (var ti = 0; ti < nOpts; ti++) {
      var a = me.angle, x = me.x, y = me.y;
      var da = turnOpts[ti].turn === "right" ? TURN_STEP * turnOpts[ti].amt
             : (turnOpts[ti].turn === "left" ? -TURN_STEP * turnOpts[ti].amt : 0);
      var sp = moves[mi] === "forward" ? MOVE_STEP : (moves[mi] === "backward" ? -MOVE_STEP : 0);
      var minD = 1e9;
      var movedAny = false;
      for (var step = 0; step < 24; step++) {
        a += da;
        var nx = x + Math.cos(a) * sp;
        var ny = y + Math.sin(a) * sp;
        if (!pointBlocked(nx, ny, W, H, obs, TANK_R, 18) && !nearEnemy(nx, ny, TANK_R * 2)) {
          x = nx; y = ny;
          if (step === 0) movedAny = true;
        }
        for (var pi = 0; pi < paths.length; pi++) {
          var p = paths[pi];
          if (step < p.length) {
            var d = hypot(p[step].x - x, p[step].y - y);
            if (d < minD) minD = d;
          }
        }
      }
      var mv = moves[mi];
      if (sp !== 0 && hypot(x - me.x, y - me.y) < 1) mv = "stop";
      var score = minD < 45 ? minD * 2 : 90 + Math.min(minD - 45, 25) * 0.4;
      // A move blocked on its very first step pins the tank against the wall
      // while the commitment keeps re-picking it; prefer turning in place.
      if (sp !== 0 && !movedAny) score -= 25;
      score += hypot(x - me.x, y - me.y) * 0.05;
      if (pointBlocked(x, y, W, H, obs, TANK_R, 17)) score -= 60;
      else if (pointBlocked(x, y, W, H, obs, TANK_R + 13, 17)) score -= 8;
      var bd = Math.min(x, y, W - x, H - y);
      if (bd < 30) score -= (30 - bd) * 0.5;
      if (nearEnemy(x, y, TANK_R * 2 + 2)) score -= 50;
      score += ((x - me.x) * gc + (y - me.y) * gs) * 0.1;
      if (committed && mv === committed.move && turnOpts[ti].turn === committed.turn &&
          (committed.turnAmount === undefined ? 1 : committed.turnAmount) === turnOpts[ti].amt) commitScore = score;
      if (score > bestScore) {
        bestScore = score;
        best = { move: mv, turn: turnOpts[ti].turn, turnAmount: turnOpts[ti].amt };
      }
    }
  }
  if (!best) best = { move: "stop", turn: "none", turnAmount: 1 };
  // Hysteresis: keep the committed dodge unless another candidate is clearly better,
  // otherwise mirror-image candidates flip every tick and the tank dodges in place.
  if (committed && commitScore >= bestScore - 10) best = committed;
  S.evade = best;
  S.evadeUntil = tick + 10;
  return best;
}

function muzzleBlocked(me, ang, W, H, obs) {
  var c = Math.cos(ang), s = Math.sin(ang);
  var mx = me.x + c * MUZZLE;
  var my = me.y + s * MUZZLE;
  if (mx < BR || mx > W - BR || my < BR || my > H - BR) return true;
  for (var i = 0; i < obs.length; i++) {
    if (segRect(me.x, me.y, mx, my, obs[i], BR)) return true;
  }
  return false;
}

function shotEval(me, ang, W, H, obsE, enemies) {
  var c = Math.cos(ang), s = Math.sin(ang);
  var mx = me.x + c * MUZZLE;
  var my = me.y + s * MUZZLE;
  var fx = me.x + c * 25, fy = me.y + s * 25;
  var bx = me.x - c * 25, by = me.y - s * 25;
  var safe = true, hit = false;
  simBullet(mx, my, c * BULLET_SPEED, s * BULLET_SPEED, W, H, obsE, 200, function (x, y, i) {
    if (i > 2 && (hypot(x - me.x, y - me.y) < 30 ||
        hypot(x - fx, y - fy) < HIT_DIST ||
        hypot(x - bx, y - by) < HIT_DIST)) {
      safe = false;
      return true;
    }
    // Bullets live forever: a miss is a future self-hit, so require predicted contact.
    if (!hit && i < 150) {
      var t = (i + 1) * DT;
      for (var k = 0; k < enemies.length; k++) {
        var e = enemies[k];
        var ex = clamp(e.x + e.vx * t, 0, W), ey = clamp(e.y + e.vy * t, 0, H);
        if (hypot(x - ex, y - ey) < HIT_DIST + 4) { hit = true; break; }
      }
    }
    return false;
  });
  return { safe: safe, hit: hit };
}

function bankAngle(me, px, py, W, H, obs, obsE) {
  var mirrors = [
    { x: 2 * BR - px, y: py },
    { x: 2 * (W - BR) - px, y: py },
    { x: px, y: 2 * BR - py },
    { x: px, y: 2 * (H - BR) - py }
  ];
  for (var i = 0; i < mirrors.length; i++) {
    var ang = Math.atan2(mirrors[i].y - me.y, mirrors[i].x - me.x);
    if (muzzleBlocked(me, ang, W, H, obs)) continue;
    var c = Math.cos(ang), s = Math.sin(ang);
    var mx = me.x + c * MUZZLE;
    var my = me.y + s * MUZZLE;
    var hit = false;
    simBullet(mx, my, c * BULLET_SPEED, s * BULLET_SPEED, W, H, obsE, 60, function (x, y, idx) {
      if (idx > 3 && hypot(x - px, y - py) < HIT_DIST) { hit = true; return true; }
      return false;
    });
    if (hit && shotEval(me, ang, W, H, obsE, []).safe) return ang;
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
    if (pointBlocked(cx, cy, W, H, obs, TANK_R + 2, 20)) continue;
    if (nearEnemy(cx, cy, TANK_R * 2 + 4)) continue;
    var score = 0, minD = 1e9;
    for (var i = 0; i < enemies.length; i++) {
      var e = enemies[i];
      var d = hypot(cx - e.x, cy - e.y);
      if (d < minD) minD = d;
      if (!clearPath(cx, cy, e.x, e.y, obs, BR)) score += 160;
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
    var gap = tick - S.lastTick;
    if (gap <= 0 || gap > 30) {
      S.prevEnemies = {};
      S.enemyVel = {};
      S.still = 0;
      S.blocked = 0;
      S.reposUntil = -1;
      S.evade = null;
      S.evadeUntil = -1;
      S.targetId = null;
      S.paths = {};
      S.rejectUntil = -1;
      S.lastTurnDir = 0;
      S.lastTurnAmt = 1;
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
    var obsE = [];
    for (var i = 0; i < obs.length; i++) {
      obsE.push({ x: obs[i].x - BR, y: obs[i].y - BR, width: obs[i].width + 2 * BR, height: obs[i].height + 2 * BR });
    }

    var s = observation.self;
    if (!s) { S.lastTick = tick; return action; }
    var me = {
      x: num(s.x, W / 2), y: num(s.y, H / 2),
      angle: angNorm(num(s.angle, 0)),
      hp: num(s.hp, 3), cooldown: num(s.cooldown, 1)
    };

    // Old engines ignore turnAmount and always turn the full step; detect that
    // from one observed tick and fall back to full-amplitude behavior.
    if (gap === 1 && S.lastTurnDir !== 0 && S.lastTurnAmt < 0.9 &&
        Math.abs(angDiff(me.angle, S.lastAngle)) > TURN_STEP * S.lastTurnAmt + 0.02) S.fineTurn = false;
    S.lastAngle = me.angle;

    if (S.lastTick < 0) {
      S.lastTick = tick;
      S.lastX = me.x;
      S.lastY = me.y;
      simBullet(me.x, me.y, 0, 0, W, H, [], 1, null);
      evadeAction(me, [], me.angle, W, H, [], 0);
      shotEval(me, me.angle, W, H, [], []);
      bankAngle(me, me.x + 100, me.y, W, H, [], []);
      navAngle(me, me.x + 50, me.y, W, H, []);
      S.evade = null;
      S.evadeUntil = -1;
      return action;
    }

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
    AVOID = enemies;

    var bullets = [];
    if (Object.prototype.toString.call(observation.bullets) === "[object Array]") {
      for (var i = 0; i < observation.bullets.length; i++) {
        var b = observation.bullets[i];
        if (!b) continue;
        var bn = { id: (typeof b.id === "string" || typeof b.id === "number") ? String(b.id) : ("b" + i),
                   x: num(b.x, 0), y: num(b.y, 0), vx: num(b.vx, 0), vy: num(b.vy, 0) };
        bn.d = hypot(bn.x - me.x, bn.y - me.y);
        if (bn.d < 360) bullets.push(bn);
      }
      if (bullets.length > 16) {
        bullets.sort(function (a, b) { return a.d - b.d; });
        bullets = bullets.slice(0, 16);
      }
    }

    var moved = hypot(me.x - S.lastX, me.y - S.lastY);
    if (moved < 1.5) S.still++; else S.still = 0;
    if (S.lastMove !== "stop" && moved < 0.5) S.blocked++; else S.blocked = 0;
    S.lastX = me.x; S.lastY = me.y;
    if (S.still > 20 || S.blocked > 6) {
      S.reposUntil = tick + 35;
      S.wander = angNorm(S.wander + 2.4);
      S.still = 0;
      S.blocked = 0;
    }
    S.lastTick = tick;

    var paths = buildPaths(bullets, W, H, obsE, tick, gap);
    var threat = null;
    var evadePaths = [];
    for (var i = 0; i < paths.length; i++) {
      var p = paths[i], md = 1e9, firstHit = -1;
      for (var j = 0; j < p.length; j++) {
        var dj = hypot(p[j].x - me.x, p[j].y - me.y);
        if (dj < md) md = dj;
        if (firstHit < 0 && dj < 44) firstHit = j;
      }
      if (firstHit >= 0) {
        var tj = firstHit * DT;
        if (!threat || tj < threat.t) threat = { t: tj, vx: p[firstHit].vx, vy: p[firstHit].vy };
      }
      if (md < 160) evadePaths.push(p);
    }

    var nearObs = [];
    for (var i = 0; i < obs.length; i++) {
      var r = obs[i];
      if (r.x < me.x + 90 && r.x + r.width > me.x - 90 &&
          r.y < me.y + 90 && r.y + r.height > me.y - 90) nearObs.push(r);
    }

    var target = null, bestScore = 1e9;
    for (var i = 0; i < enemies.length; i++) {
      var e = enemies[i];
      var toE = Math.atan2(e.y - me.y, e.x - me.x);
      var score = e.dist + e.hp * 160 + Math.abs(angDiff(toE, me.angle)) * 50;
      if (!clearPath(me.x, me.y, e.x, e.y, obs, BR)) score += 130;
      var toMe = Math.atan2(me.y - e.y, me.x - e.x);
      if (Math.abs(angDiff(toMe, e.angle)) < 0.3) score -= 70;
      if (e.id === S.targetId) score -= 60;
      if (score < bestScore) { bestScore = score; target = e; }
    }
    if (target && target.id !== S.targetId) S.rejectUntil = -1;
    S.targetId = target ? target.id : null;

    var aimAngle = me.angle, losClear = false, bank = null;
    var px = me.x, py = me.y;
    if (target) {
      var t = target.dist / BULLET_SPEED;
      px = target.x; py = target.y;
      for (var k = 0; k < 3; k++) {
        px = clamp(target.x + target.vx * t, 0, W);
        py = clamp(target.y + target.vy * t, 0, H);
        t = hypot(px - me.x, py - me.y) / BULLET_SPEED;
      }
      aimAngle = Math.atan2(py - me.y, px - me.x);
      losClear = clearPath(me.x, me.y, px, py, obs, BR);
      if (!losClear && hypot(target.vx, target.vy) < 40 &&
          clearPath(me.x, me.y, target.x, target.y, obs, BR)) {
        px = target.x; py = target.y;
        aimAngle = Math.atan2(py - me.y, px - me.x);
        losClear = true;
      }
      if (!losClear && me.cooldown <= 0 && target.dist < 430 && target.dist > 90) {
        bank = bankAngle(me, px, py, W, H, obs, obsE);
      }
    }

    var fireTol = target ? clamp(HIT_DIST / Math.max(target.dist, 1), 0.05, 0.26) : 0.1;
    var heading = me.angle;
    var moveMode = "stop";
    var fireIntent = "none";

    var wantShoot = target && me.cooldown <= 0 && target.dist < 480 &&
                    (losClear || bank !== null || target.dist < 90);

    if (threat && threat.t < 1.5) {
      var goalAngle = target ? Math.atan2(me.y - target.y, me.x - target.x)
                             : angNorm(S.wander + tick * 0.003);
      if (tick < S.reposUntil) goalAngle = angNorm(goalAngle + 1.2);
      var ev = evadeAction(me, evadePaths, goalAngle, W, H, nearObs, tick);
      action.move = ev.move;
      action.turn = ev.turn;
      action.turnAmount = ev.turnAmount;
      S.lastMove = action.move;
      S.lastTurnDir = ev.turn === "right" ? 1 : (ev.turn === "left" ? -1 : 0);
      S.lastTurnAmt = ev.turnAmount;
      if (wantShoot && threat.t > 0.3 && tick >= S.rejectUntil) {
        var fa = angNorm(me.angle + (ev.turn === "right" ? TURN_STEP : ev.turn === "left" ? -TURN_STEP : 0) * ev.turnAmount);
        var wa2 = (bank !== null && !losClear) ? bank : aimAngle;
        if (Math.abs(angDiff(wa2, fa)) < fireTol && !muzzleBlocked(me, fa, W, H, obs)) {
          var se = shotEval(me, fa, W, H, obsE, enemies);
          if (se.safe && (se.hit || wa2 === bank || target.dist < 120)) action.fire = true;
          else S.rejectUntil = tick + 6;
        }
      }
      return action;
    }

    if (wantShoot) {
      heading = (bank !== null && !losClear) ? bank : aimAngle;
      fireIntent = (bank !== null && !losClear) ? "bank" : "aim";
      var diffA = angDiff(heading, me.angle);
      if (Math.abs(diffA) < fireTol) heading = me.angle;
      var range = 300;
      if (me.hp <= 1) range = 380;
      if (target.hp <= 1) range = 220;
      if (target.dist > range + 40 && lookaheadClear(me.x, me.y, me.angle, W, H, nearObs)) {
        moveMode = "forward";
      } else if (target.dist < range - 40 && lookaheadClear(me.x, me.y, me.angle + Math.PI, W, H, nearObs)) {
        moveMode = "backward";
      } else {
        moveMode = "stop";
      }
    } else if (target) {
      var range2 = 300;
      if (me.hp <= 1) range2 = 380;
      if (target.hp <= 1) range2 = 220;
      var closeCount = 0, cx = 0, cy = 0;
      for (var i = 0; i < enemies.length; i++) {
        if (enemies[i].dist < 270) { closeCount++; cx += enemies[i].x; cy += enemies[i].y; }
      }
      var wp = null;
      if (me.hp <= 1) wp = coverPoint(me, enemies, W, H, obs);
      if (!wp && closeCount >= 2) {
        var awayC = Math.atan2(me.y - cy / closeCount, me.x - cx / closeCount);
        wp = { x: me.x + Math.cos(awayC) * 150, y: me.y + Math.sin(awayC) * 150 };
        if (pointBlocked(wp.x, wp.y, W, H, obs, TANK_R + 2, 20)) wp = null;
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
          if (pointBlocked(wp.x, wp.y, W, H, obs, TANK_R + 2, 20)) {
            sa = toT - side * Math.PI / 2;
            wp = { x: me.x + Math.cos(sa) * 110, y: me.y + Math.sin(sa) * 110 };
          }
        }
      }
      // Sidestep out of any enemy's barrel line before it fires.
      for (var i = 0; i < enemies.length; i++) {
        var e2 = enemies[i];
        var ec = Math.cos(e2.angle), es = Math.sin(e2.angle);
        var rx = me.x - e2.x, ry = me.y - e2.y;
        var proj = rx * ec + ry * es;
        if (proj > 0 && proj < 640) {
          var perp = -rx * es + ry * ec;
          if (Math.abs(perp) < 48) {
            var side2 = perp >= 0 ? 1 : -1;
            wp.x += -es * side2 * 70;
            wp.y += ec * side2 * 70;
          }
        }
      }
      wp.x = clamp(wp.x, 70, W - 70);
      wp.y = clamp(wp.y, 70, H - 70);
      heading = navAngle(me, wp.x, wp.y, W, H, nearObs);
      moveMode = "nav";
      if (me.cooldown <= 0 && losClear) fireIntent = "aim";
    } else {
      var wa = angNorm(S.wander + tick * 0.003);
      var wx = me.x + Math.cos(wa) * 150;
      var wy = me.y + Math.sin(wa) * 150;
      if (pointBlocked(wx, wy, W, H, obs, TANK_R + 2, 22)) {
        S.wander = angNorm(S.wander + 1.3);
        wa = S.wander;
        wx = me.x + Math.cos(wa) * 150;
        wy = me.y + Math.sin(wa) * 150;
      }
      if (me.x < 90 || me.x > W - 90 || me.y < 90 || me.y > H - 90) {
        wx = W / 2 + Math.cos(wa) * 120;
        wy = H / 2 + Math.sin(wa) * 120;
      }
      heading = navAngle(me, clamp(wx, 70, W - 70), clamp(wy, 70, H - 70), W, H, nearObs);
      moveMode = "nav";
    }

    var diff = angDiff(heading, me.angle);
    var turnAmt = 0;
    var dead = S.fineTurn ? 0.002 : 0.05;
    if (diff > dead) {
      action.turn = "right";
      turnAmt = S.fineTurn ? clamp(diff / TURN_STEP, 0, 1) : 1;
    } else if (diff < -dead) {
      action.turn = "left";
      turnAmt = S.fineTurn ? clamp(-diff / TURN_STEP, 0, 1) : 1;
    }
    if (S.fineTurn && action.turn !== "none") action.turnAmount = turnAmt;
    var moveAng = angNorm(me.angle + (action.turn === "right" ? TURN_STEP : action.turn === "left" ? -TURN_STEP : 0) * turnAmt);

    if (moveMode === "nav") {
      if (Math.abs(diff) < 1.0) action.move = "forward";
      else if (Math.abs(diff) > 2.4) action.move = "backward";
      else action.move = "stop";
    } else {
      action.move = moveMode;
    }
    // Engine turns before moving: re-check the actual travel heading so a turn
    // into a wall corner never produces a blocked move.
    if (action.move === "forward" && !lookaheadClear(me.x, me.y, moveAng, W, H, nearObs)) action.move = "stop";
    else if (action.move === "backward" && !lookaheadClear(me.x, me.y, moveAng + Math.PI, W, H, nearObs)) action.move = "stop";
    S.lastMove = action.move;

    if (fireIntent !== "none" && target && me.cooldown <= 0 && tick >= S.rejectUntil) {
      var fireAngle = angNorm(me.angle + (action.turn === "right" ? TURN_STEP : action.turn === "left" ? -TURN_STEP : 0) * turnAmt);
      var wantAngle = fireIntent === "bank" ? bank : aimAngle;
      if (Math.abs(angDiff(wantAngle, fireAngle)) < fireTol && !muzzleBlocked(me, fireAngle, W, H, obs)) {
        var se2 = shotEval(me, fireAngle, W, H, obsE, enemies);
        if (se2.safe && (se2.hit || fireIntent === "bank" || target.dist < 120)) action.fire = true;
        else S.rejectUntil = tick + 6;
      }
    }

    S.lastTurnDir = action.turn === "right" ? 1 : (action.turn === "left" ? -1 : 0);
    S.lastTurnAmt = action.turnAmount === undefined ? 1 : action.turnAmount;
    return action;
  } catch (err) {
    return { move: "stop", turn: "none", fire: false };
  }
}
