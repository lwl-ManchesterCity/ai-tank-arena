// Autonomous tank bot: predictive aiming, ricochet shots, bullet evasion,
// target selection and cover use. Pure deterministic JavaScript.

// Fixed physics of the final rule set (30 ticks per second).
var _STEP0 = Math.PI * 1.6 / 30; // turn per tick, constant
var _RADIUS = 17;                // tank body radius
var _MOVE_PER_TICK = 3;          // forward/backward distance per tick (90 px/s)
var _MAX_TANK_SPEED = _MOVE_PER_TICK * 30;
var _BULLET_SPEED = 300;         // fixed bullet speed (px/s)
var _BULLET_HIT = 3;             // bullet collision radius; damage distance is 17 + 3 = 20
var _SELF_HIT = _RADIUS + _BULLET_HIT; // centre distance that damages a tank
var _AIM_RADIUS = 16;            // lateral aim tolerance at target range
var _FIRE_READY = 1 / 30 + 1e-6; // engine decrements cooldown, then fires while <= 0

var _MEM = {
  init: false,
  tick: -1,
  x: 0,
  y: 0,
  angle: 0,
  lastMove: 'stop',
  step: _STEP0,
  turnSign: 1,
  stuck: 0,
  escape: 0,
  still: 0,
  aimWait: 0,
  anchorTick: -1,
  anchorX: 0,
  anchorY: 0,
  lastFireTick: -1,
  targetId: '',
  seenX: 0,
  seenY: 0,
  seenTick: -1e9,
  enemies: {}
};

function _num(v, d) {
  return (typeof v === 'number' && isFinite(v)) ? v : d;
}

function _clamp(v, a, b) {
  if (!isFinite(v)) return a;
  if (v < a) return a;
  if (v > b) return b;
  return v;
}

function _norm(a) {
  if (!isFinite(a)) return 0;
  a = a % (Math.PI * 2);
  if (a > Math.PI) a -= Math.PI * 2;
  if (a < -Math.PI) a += Math.PI * 2;
  return a;
}

// Turn toward target by the exact residual angle, capped at one full step.
// A full step is used only when the error is large; small errors are corrected
// with turnAmount so the hull lands on the desired heading in one tick instead
// of oscillating around it. Returns the heading after this tick's turn.
function _turnPlan(angle, target, step, sign) {
  var err = _norm(target - angle);
  var absErr = Math.abs(err);
  if (absErr < 1e-4) return { turn: 'none', amount: 0, postAngle: angle, err: 0 };
  var amount = absErr / step;
  if (amount > 1) amount = 1;
  var turn = err > 0 ? 'right' : 'left';
  var dir = turn === 'right' ? 1 : -1;
  return {
    turn: turn,
    amount: amount,
    postAngle: _norm(angle + dir * step * amount * sign)
  };
}

function _pointInRect(x, y, o, pad) {
  return x >= o.x - pad && x <= o.x + o.w + pad && y >= o.y - pad && y <= o.y + o.h + pad;
}

// Ray vs axis-aligned box. Direction need not be normalized (t is in units of the direction).
function _rayBox(px, py, vx, vy, o, pad) {
  if (pad === undefined || !isFinite(pad)) pad = 0;
  var rx = o.x - pad;
  var ry = o.y - pad;
  var rw = o.w + pad * 2;
  var rh = o.h + pad * 2;
  if (rw <= 0 || rh <= 0) return null;
  var tx1, tx2, ty1, ty2;
  if (Math.abs(vx) < 1e-9) {
    if (px < rx || px > rx + rw) return null;
    tx1 = -1e15;
    tx2 = 1e15;
  } else {
    var ax = (rx - px) / vx;
    var bx = (rx + rw - px) / vx;
    if (ax < bx) { tx1 = ax; tx2 = bx; } else { tx1 = bx; tx2 = ax; }
  }
  if (Math.abs(vy) < 1e-9) {
    if (py < ry || py > ry + rh) return null;
    ty1 = -1e15;
    ty2 = 1e15;
  } else {
    var ay = (ry - py) / vy;
    var by = (ry + rh - py) / vy;
    if (ay < by) { ty1 = ay; ty2 = by; } else { ty1 = by; ty2 = ay; }
  }
  var enter = tx1 > ty1 ? tx1 : ty1;
  var exit = tx2 < ty2 ? tx2 : ty2;
  if (enter > exit) return null;
  if (exit < 1e-6) return null;
  if (enter < 1e-6) return null;
  var axis;
  if (Math.abs(tx1 - ty1) < 1e-9) axis = 2;
  else axis = tx1 > ty1 ? 0 : 1;
  return { t: enter, axis: axis };
}

function _rayWalls(px, py, vx, vy, W, H, br) {
  if (br === undefined || !isFinite(br)) br = 0;
  var lo = br;
  var hiX = W - br;
  var hiY = H - br;
  var best = null;
  var t;
  if (vx > 1e-9) {
    t = (hiX - px) / vx;
    if (t > 1e-6) best = { t: t, axis: 0 };
  } else if (vx < -1e-9) {
    t = (lo - px) / vx;
    if (t > 1e-6) best = { t: t, axis: 0 };
  }
  if (vy > 1e-9) {
    t = (hiY - py) / vy;
    if (t > 1e-6 && (!best || t < best.t)) best = { t: t, axis: 1 };
  } else if (vy < -1e-9) {
    t = (lo - py) / vy;
    if (t > 1e-6 && (!best || t < best.t)) best = { t: t, axis: 1 };
  }
  return best;
}

// Bullet trajectory with unlimited reflections within the simulated horizon.
// Walls and the arena border are expanded by the bullet radius, as the engine does.
function _tracePath(x, y, vx, vy, W, H, obstacles, maxTime) {
  var br = _BULLET_HIT;
  var segs = [];
  var px = x;
  var py = y;
  var time = 0;
  var i, oh, wall, best;
  for (var iter = 0; iter < 64; iter++) {
    var remain = maxTime - time;
    if (remain <= 1e-5) break;
    best = null;
    wall = _rayWalls(px, py, vx, vy, W, H, br);
    if (wall && wall.t <= remain) best = wall;
    for (i = 0; i < obstacles.length; i++) {
      oh = _rayBox(px, py, vx, vy, obstacles[i], br);
      if (oh && oh.t <= remain && (!best || oh.t < best.t)) {
        best = oh;
      }
    }
    if (!best) {
      segs.push({ x1: px, y1: py, x2: px + vx * remain, y2: py + vy * remain, t0: time, t1: time + remain });
      break;
    }
    var cx = px + vx * best.t;
    var cy = py + vy * best.t;
    segs.push({ x1: px, y1: py, x2: cx, y2: cy, t0: time, t1: time + best.t });
    time += best.t;
    if (best.axis === 0) vx = -vx;
    else if (best.axis === 1) vy = -vy;
    else { vx = -vx; vy = -vy; }
    px = cx + (vx > 0 ? 0.06 : (vx < 0 ? -0.06 : 0));
    py = cy + (vy > 0 ? 0.06 : (vy < 0 ? -0.06 : 0));
  }
  return segs;
}

function _segHitsBox(x1, y1, x2, y2, o, pad) {
  if (pad === undefined || !isFinite(pad)) pad = 0;
  var rx = o.x - pad;
  var ry = o.y - pad;
  var rw = o.w + pad * 2;
  var rh = o.h + pad * 2;
  if (rw <= 0 || rh <= 0) return false;
  var dx = x2 - x1;
  var dy = y2 - y1;
  var t0 = 0;
  var t1 = 1;
  var lo, hi;
  if (Math.abs(dx) < 1e-9) {
    if (x1 < rx || x1 > rx + rw) return false;
  } else {
    var ax = (rx - x1) / dx;
    var bx = (rx + rw - x1) / dx;
    lo = ax < bx ? ax : bx;
    hi = ax < bx ? bx : ax;
    if (lo > t0) t0 = lo;
    if (hi < t1) t1 = hi;
    if (t0 > t1) return false;
  }
  if (Math.abs(dy) < 1e-9) {
    if (y1 < ry || y1 > ry + rh) return false;
  } else {
    var ay = (ry - y1) / dy;
    var by = (ry + rh - y1) / dy;
    lo = ay < by ? ay : by;
    hi = ay < by ? by : ay;
    if (lo > t0) t0 = lo;
    if (hi < t1) t1 = hi;
    if (t0 > t1) return false;
  }
  return true;
}

function _segBlocked(x1, y1, x2, y2, obstacles, pad) {
  for (var i = 0; i < obstacles.length; i++) {
    if (_segHitsBox(x1, y1, x2, y2, obstacles[i], pad)) return true;
  }
  return false;
}

// Free travel distance along a direction, for body centre.
function _clearance(x, y, ang, obstacles, W, H) {
  var cx = Math.cos(ang);
  var cy = Math.sin(ang);
  var d = 150;
  var m = _RADIUS + 2;
  if (cx > 1e-6) d = Math.min(d, (W - m - x) / cx);
  else if (cx < -1e-6) d = Math.min(d, (m - x) / cx);
  if (cy > 1e-6) d = Math.min(d, (H - m - y) / cy);
  else if (cy < -1e-6) d = Math.min(d, (m - y) / cy);
  for (var i = 0; i < obstacles.length; i++) {
    var hit = _rayBox(x, y, cx, cy, obstacles[i], m);
    if (hit && hit.t < d) d = hit.t;
  }
  return d > 0 ? d : 0;
}

// Rotate a desired force away from walls and obstacles when it would run into them.
function _adjustForWalls(x, y, fx, fy, obstacles, W, H, margin) {
  var mag = Math.sqrt(fx * fx + fy * fy);
  if (mag < 1e-6) return { x: 0, y: 0 };
  var base = Math.atan2(fy, fx);
  if (_clearance(x, y, base, obstacles, W, H) >= margin) return { x: fx, y: fy };
  var bestA = base;
  var bestScore = -1e18;
  for (var k = 0; k <= 15; k++) {
    var off = Math.ceil(k / 2) * (Math.PI / 8);
    var a = k % 2 === 1 ? base - off : base + off;
    var cl = _clearance(x, y, a, obstacles, W, H);
    // Directions that clear the margin win outright; alignment only breaks ties.
    var score = (cl >= margin ? 1000 : 0) + Math.min(cl, 120) + Math.cos(_norm(a - base)) * 18;
    if (score > bestScore) { bestScore = score; bestA = a; }
  }
  return { x: Math.cos(bestA) * mag, y: Math.sin(bestA) * mag };
}

function _frontClear(self, angle, obstacles, W, H, dist) {
  var cx = Math.cos(angle);
  var cy = Math.sin(angle);
  var ex = self.x + cx * dist;
  var ey = self.y + cy * dist;
  var wm = _RADIUS;
  if (ex < wm || ex > W - wm || ey < wm || ey > H - wm) return false;
  for (var i = 0; i < obstacles.length; i++) {
    var pad = _RADIUS + 1;
    if (_pointInRect(self.x, self.y, obstacles[i], pad)) pad = 0;
    if (_segHitsBox(self.x, self.y, ex, ey, obstacles[i], pad)) return false;
  }
  return true;
}

// One-bounce shot: mirror the target across each wall/edge and check the path.
function _findBounceShot(sx, sy, tx, ty, obstacles, W, H) {
  var best = null;

  function consider(bx, by, d1, d2) {
    if (d1 + d2 > 1500) return;
    if (_segBlocked(sx, sy, bx, by, obstacles, -2.5)) return;
    if (_segBlocked(bx, by, tx, ty, obstacles, -2.5)) return;
    if (!best || d1 + d2 < best.dist) best = { x: bx, y: by, dist: d1 + d2 };
  }

  function vert(c, y1, y2) {
    var den = 2 * c - tx - sx;
    if (Math.abs(den) < 1e-6) return;
    var u = (c - sx) / den;
    if (u < 0.04 || u > 0.96) return;
    var by = sy + (ty - sy) * u;
    if (by < y1 + 3 || by > y2 - 3) return;
    var d1 = Math.sqrt((c - sx) * (c - sx) + (by - sy) * (by - sy));
    var d2 = Math.sqrt((c - tx) * (c - tx) + (ty - by) * (ty - by));
    if (d1 < 40 || d2 < 30) return;
    if (Math.abs(c - sx) / d1 < 0.2) return;
    if (Math.abs(c - tx) / d2 < 0.2) return;
    consider(c, by, d1, d2);
  }

  function horz(c, x1, x2) {
    var den = 2 * c - ty - sy;
    if (Math.abs(den) < 1e-6) return;
    var u = (c - sy) / den;
    if (u < 0.04 || u > 0.96) return;
    var bx = sx + (tx - sx) * u;
    if (bx < x1 + 3 || bx > x2 - 3) return;
    var d1 = Math.sqrt((bx - sx) * (bx - sx) + (c - sy) * (c - sy));
    var d2 = Math.sqrt((tx - bx) * (tx - bx) + (c - ty) * (c - ty));
    if (d1 < 40 || d2 < 30) return;
    if (Math.abs(c - sy) / d1 < 0.2) return;
    if (Math.abs(c - ty) / d2 < 0.2) return;
    consider(bx, c, d1, d2);
  }

  vert(0, 0, H);
  vert(W, 0, H);
  horz(0, 0, W);
  horz(H, 0, W);
  for (var i = 0; i < obstacles.length; i++) {
    var o = obstacles[i];
    vert(o.x, o.y, o.y + o.h);
    vert(o.x + o.w, o.y, o.y + o.h);
    horz(o.y, o.x, o.x + o.w);
    horz(o.y + o.h, o.x, o.x + o.w);
  }
  return best;
}

// Solve a firing solution: direct lead shot first, then a single ricochet.
function _computeShot(self, target, speed, obstacles, W, H, needBounce) {
  var tx = target.x;
  var ty = target.y;
  var tvx = target.vx;
  var tvy = target.vy;
  var dx = tx - self.x;
  var dy = ty - self.y;
  var dist = Math.sqrt(dx * dx + dy * dy);
  if (dist < 3) return null;
  var t = dist / speed;
  if (t > 3) t = 3;
  var px, py, nd;
  for (var i = 0; i < 4; i++) {
    px = _clamp(tx + tvx * t, 18, W - 18);
    py = _clamp(ty + tvy * t, 18, H - 18);
    nd = Math.sqrt((px - self.x) * (px - self.x) + (py - self.y) * (py - self.y));
    t = nd / speed;
    if (t > 3) t = 3;
  }
  px = _clamp(tx + tvx * t, 18, W - 18);
  py = _clamp(ty + tvy * t, 18, H - 18);
  if (!_segBlocked(self.x, self.y, px, py, obstacles, _BULLET_HIT)) {
    var ddx = px - self.x;
    var ddy = py - self.y;
    var dd = Math.sqrt(ddx * ddx + ddy * ddy);
    if (dd < 2) return null;
    return { angle: Math.atan2(ddy, ddx), distTotal: dd, dist: dist, bounce: false };
  }
  if (!needBounce) return null;
  var bs = _findBounceShot(self.x, self.y, px, py, obstacles, W, H);
  if (!bs) return null;
  for (var k = 0; k < 2; k++) {
    var bt = bs.dist / speed;
    if (bt > 3) bt = 3;
    var bx = _clamp(tx + tvx * bt, 18, W - 18);
    var by = _clamp(ty + tvy * bt, 18, H - 18);
    var bs2 = _findBounceShot(self.x, self.y, bx, by, obstacles, W, H);
    if (!bs2) break;
    bs = bs2;
  }
  // Long bank shots only pay off against slow targets.
  if (bs.dist / speed > 1.45) {
    var tspeed = Math.sqrt(tvx * tvx + tvy * tvy);
    if (tspeed > 35) return null;
  }
  var bdx = bs.x - self.x;
  var bdy = bs.y - self.y;
  var bl = Math.sqrt(bdx * bdx + bdy * bdy);
  if (bl < 2) return null;
  return { angle: Math.atan2(bdy, bdx), distTotal: bs.dist, dist: dist, bounce: true };
}

// Threats: forces away from bullet paths plus an imminent-impact flag.
function _analyzeBullets(bullets, self, W, H, obstacles) {
  var fx = 0;
  var fy = 0;
  var imminent = null;
  for (var i = 0; i < bullets.length; i++) {
    var b = bullets[i];
    var bs0 = Math.sqrt(b.vx * b.vx + b.vy * b.vy);
    var reach = b.own ? bs0 * 2.0 + _RADIUS + 30 : bs0 * 1.55 + _RADIUS + 2;
    var rdx = b.x - self.x;
    var rdy = b.y - self.y;
    if (rdx * rdx + rdy * rdy > reach * reach) continue;
    var segs = _tracePath(b.x, b.y, b.vx, b.vy, W, H, obstacles, b.own ? 2.0 : 1.5);
    var bestD2 = 1e18;
    var bestT = 0;
    var bestX = 0;
    var bestY = 0;
    var bestSeg = -1;
    for (var s = 0; s < segs.length; s++) {
      var seg = segs[s];
      var dx = seg.x2 - seg.x1;
      var dy = seg.y2 - seg.y1;
      var len2 = dx * dx + dy * dy;
      var u = len2 > 1e-9 ? ((self.x - seg.x1) * dx + (self.y - seg.y1) * dy) / len2 : 0;
      if (u < 0) u = 0;
      else if (u > 1) u = 1;
      var cx = seg.x1 + dx * u;
      var cy = seg.y1 + dy * u;
      var ox = self.x - cx;
      var oy = self.y - cy;
      var d2 = ox * ox + oy * oy;
      var tt = seg.t0 + (seg.t1 - seg.t0) * u;
      if (s === 0 && tt < 0.035) continue;
      if (d2 < bestD2) {
        bestD2 = d2;
        bestT = tt;
        bestX = cx;
        bestY = cy;
        bestSeg = s;
      }
    }
    if (bestSeg < 0) continue;
    var d = Math.sqrt(bestD2);
    var range = b.own ? _RADIUS + 44 : _RADIUS + 30;
    if (d > range || bestT > (b.own ? 2.0 : 1.6)) continue;
    if (bestSeg === 0 && bestT < 0.12 && d < 30) {
      var awayDot = b.vx * (self.x - b.x) + b.vy * (self.y - b.y);
      if (awayDot < 0) continue;
    }
    var urg = 1 - bestT / (b.own ? 2.0 : 1.6);
    var prox = 1 - d / range;
    var w = (0.45 + 5 * prox * prox) * (0.2 + 0.8 * urg);
    if (d < _RADIUS + 7) w *= 2.5;
    var ex = self.x - bestX;
    var ey = self.y - bestY;
    var el = Math.sqrt(ex * ex + ey * ey);
    var dirX, dirY;
    if (el > 2) {
      dirX = ex / el;
      dirY = ey / el;
    } else {
      var bs = Math.sqrt(b.vx * b.vx + b.vy * b.vy);
      if (bs < 1e-6) bs = 1;
      dirX = -b.vy / bs;
      dirY = b.vx / bs;
      var side = b.vx * (self.y - b.y) - b.vy * (self.x - b.x);
      if (side < 0) { dirX = -dirX; dirY = -dirY; }
    }
    fx += dirX * w;
    fy += dirY * w;
    if (b.own) w *= 1.6;
    var immD = b.own ? _RADIUS + 30 : _RADIUS + 24;
    var immT = b.own ? 1.6 : 1.4;
    if (d < immD && bestT < immT) {
      if (!imminent || bestT < imminent.t) {
        imminent = { t: bestT, d: d, dirX: dirX, dirY: dirY, bx: b.x, by: b.y, vx: b.vx, vy: b.vy };
      }
    }
  }
  return { fx: fx, fy: fy, imminent: imminent };
}

function _selectTarget(self, enemies, obstacles) {
  var best = null;
  var bestScore = -1e18;
  for (var i = 0; i < enemies.length; i++) {
    var e = enemies[i];
    var dx = e.x - self.x;
    var dy = e.y - self.y;
    var d = Math.sqrt(dx * dx + dy * dy);
    var hp = e.hp > 0 ? e.hp : 1;
    var score = 760 / (d + 120);
    score += (3 - Math.min(3, hp)) * 0.85;
    if (hp <= 1) score += 0.9;
    if (!_segBlocked(self.x, self.y, e.x, e.y, obstacles, 2.5)) score += 1.5;
    else score -= 0.8;
    var ax = Math.cos(e.angle);
    var ay = Math.sin(e.angle);
    var rx = self.x - e.x;
    var ry = self.y - e.y;
    var proj = rx * ax + ry * ay;
    if (proj > 20) {
      var perp = Math.abs(rx * ay - ry * ax);
      if (perp < 36) score += 0.55;
    }
    if (e.id === _MEM.targetId) score += 0.35;
    score -= d / 900;
    if (score > bestScore) { bestScore = score; best = e; }
  }
  return best;
}

// A spot on the far side of a wall relative to the threat.
function _findCoverDir(self, target, obstacles, W, H) {
  var bestScore = -1e18;
  var bx = 0;
  var by = 0;
  var found = false;
  for (var i = 0; i < obstacles.length; i++) {
    var o = obstacles[i];
    var ccx = o.x + o.w / 2;
    var ccy = o.y + o.h / 2;
    var vx = ccx - target.x;
    var vy = ccy - target.y;
    var vl = Math.sqrt(vx * vx + vy * vy);
    if (vl < 30) continue;
    var rad = Math.sqrt(o.w * o.w + o.h * o.h) / 2 + 46;
    var px = ccx + vx / vl * rad;
    var py = ccy + vy / vl * rad;
    var m = _RADIUS + 12;
    if (px < m || px > W - m || py < m || py > H - m) continue;
    var inside = false;
    for (var k = 0; k < obstacles.length; k++) {
      if (_pointInRect(px, py, obstacles[k], m)) { inside = true; break; }
    }
    if (inside) continue;
    if (!_segHitsBox(target.x, target.y, px, py, o, -3)) continue;
    var dx = px - self.x;
    var dy = py - self.y;
    var d = Math.sqrt(dx * dx + dy * dy);
    if (d < 30) continue;
    var score = 300 - d;
    if (score > bestScore) {
      bestScore = score;
      bx = dx / d;
      by = dy / d;
      found = true;
    }
  }
  return found ? { x: bx, y: by } : null;
}

// Firing safety: a bullet damages any tank, including the shooter, and never
// expires, so a miss is a delayed self-kill. Trace the whole reflected path:
// reject the shot if it can ever come back to our hull, even after passing a
// predicted enemy (the prediction may be wrong). Still require a predicted
// enemy contact so we do not waste a permanent round.
function _shotSelfSafe(self, dirAngle, obstacles, W, H, speed, enemies) {
  var cx = Math.cos(dirAngle);
  var cy = Math.sin(dirAngle);
  var br = _BULLET_HIT;
  // The engine spawns the round 20.01 ahead and cancels a blocked muzzle.
  var sx = self.x + cx * (_RADIUS + br + 0.01);
  var sy = self.y + cy * (_RADIUS + br + 0.01);
  if (sx < br || sx > W - br || sy < br || sy > H - br) return false;
  for (var i = 0; i < obstacles.length; i++) {
    var o0 = obstacles[i];
    if (_segHitsBox(self.x, self.y, sx, sy, {
      x: o0.x - br, y: o0.y - br, w: o0.w + 2 * br, h: o0.h + 2 * br,
    }, 0)) return false;
  }
  var segs = _tracePath(sx, sy, cx * speed, cy * speed, W, H, obstacles, 10);
  var enemyR = _RADIUS + br;  // engine bullet-vs-tank damage distance is 20
  var selfR = _SELF_HIT + 10; // capture distance plus a margin for our own motion
  var cleared = false;
  var enemyHit = false;
  for (var s = 0; s < segs.length; s++) {
    var seg = segs[s];
    var dx = seg.x2 - seg.x1;
    var dy = seg.y2 - seg.y1;
    var len = Math.sqrt(dx * dx + dy * dy);
    if (len < 1e-6) continue;
    var steps = Math.ceil(len / 3);
    for (var k = 0; k <= steps; k++) {
      var f = k / steps;
      var px = seg.x1 + dx * f;
      var py = seg.y1 + dy * f;
      var tm = seg.t0 + (seg.t1 - seg.t0) * f;
      var odx = px - self.x;
      var ody = py - self.y;
      var od = Math.sqrt(odx * odx + ody * ody);
      if (!cleared) {
        // Ignore the launch region while the bullet is still leaving the barrel.
        if (od > selfR + 2) cleared = true;
        continue;
      }
      if (od <= selfR) return false;
      if (enemyHit) continue;
      for (var e = 0; e < enemies.length; e++) {
        var en = enemies[e];
        var ex = en.x + en.vx * tm;
        var ey = en.y + en.vy * tm;
        var edx = px - ex;
        var edy = py - ey;
        if (edx * edx + edy * edy <= enemyR * enemyR) { enemyHit = true; break; }
      }
    }
  }
  return enemyHit;
}

function _bulletPosAt(segs, t) {
  for (var i = 0; i < segs.length; i++) {
    var s = segs[i];
    if (t <= s.t1 + 1e-9) {
      var span = s.t1 - s.t0;
      var f = span > 1e-9 ? (t - s.t0) / span : 0;
      if (f < 0) f = 0;
      else if (f > 1) f = 1;
      return { x: s.x1 + (s.x2 - s.x1) * f, y: s.y1 + (s.y2 - s.y1) * f };
    }
  }
  var last = segs[segs.length - 1];
  return last ? { x: last.x2, y: last.y2 } : null;
}

// Choose the escape heading that keeps us farthest from every bullet's future
// path, not just the single most urgent one: dodging into a second shot is a
// common way to die when bullets never expire.
function _pickEscapeDir(self, bullets, obstacles, W, H) {
  var i, j, k;
  var NT = 41;               // dense early samples: imminent hits happen inside 0.3 s
  var DT = 0.05;
  var gx = [], gy = [];      // grid[j][q]: bullet j position at sample q
  var count = bullets.length < 10 ? bullets.length : 10;
  for (i = 0; i < count; i++) {
    var b = bullets[i];
    var segs = _tracePath(b.x, b.y, b.vx, b.vy, W, H, obstacles, 1.25);
    if (!segs.length) continue;
    var rx = [], ry = [];
    for (k = 0; k < NT; k++) {
      var p = _bulletPosAt(segs, 0.05 + k * DT);
      rx.push(p ? p.x : 1e9);
      ry.push(p ? p.y : 1e9);
    }
    gx.push(rx);
    gy.push(ry);
  }
  if (!gx.length) return null;
  var bestA = self.angle;
  var bestScore = -1e18;
  for (k = 0; k < 16; k++) {
    var a = k * (Math.PI / 8);
    var ca = Math.cos(a);
    var sa = Math.sin(a);
    var err = Math.abs(_norm(a - self.angle));
    var reach = Math.min(err, Math.PI - err);
    var minD = 1e9;
    for (var q = 0; q < NT; q++) {
      var t = 0.05 + q * DT;
      var sx = self.x + ca * _MAX_TANK_SPEED * t;
      var sy = self.y + sa * _MAX_TANK_SPEED * t;
      for (j = 0; j < gx.length; j++) {
        var ddx = sx - gx[j][q];
        var ddy = sy - gy[j][q];
        var dd = ddx * ddx + ddy * ddy;
        if (dd < minD) minD = dd;
      }
    }
    minD = Math.sqrt(minD);
    var cl = _clearance(self.x, self.y, a, obstacles, W, H);
    // A direction the hull cannot actually enter is useless however "safe" its
    // geometry looks, so make blocked directions strictly worse than open ones.
    var blocked = cl < 18 ? -1000 : 0;
    // Any sampled contact inside the hull+bullet radius is fatal, so it must
    // dominate the turn cost. Turn cost only breaks ties between safe routes.
    var danger = minD < 28 ? (28 - minD) * 6 : 0;
    var score = blocked - danger + Math.min(minD, 90) + Math.min(cl, 90) * 0.12 - reach * 2;
    if (score > bestScore) { bestScore = score; bestA = a; }
  }
  return bestA;
}

function _decide(obs) {
  var fail = { move: 'stop', turn: 'none', fire: false };
  if (!obs || typeof obs !== 'object') return fail;
  var map = (obs.map && typeof obs.map === 'object') ? obs.map : {};
  var W = _clamp(_num(map.width, 960), 160, 8000);
  var H = _clamp(_num(map.height, 640), 160, 8000);
  var rs = (obs.self && typeof obs.self === 'object') ? obs.self : null;
  if (!rs) return fail;
  var self = {
    x: _clamp(_num(rs.x, W / 2), 0, W),
    y: _clamp(_num(rs.y, H / 2), 0, H),
    angle: _norm(_num(rs.angle, 0)),
    hp: _clamp(_num(rs.hp, 3), 0, 99),
    cooldown: _num(rs.cooldown, 0)
  };
  var tick = _num(obs.tick, _MEM.tick + 1);
  var i;

  if (_MEM.init && tick < _MEM.tick) {
    _MEM.stuck = 0;
    _MEM.escape = 0;
    _MEM.still = 0;
    _MEM.aimWait = 0;
    _MEM.anchorTick = -1;
    _MEM.lastFireTick = -1;
    _MEM.targetId = '';
    _MEM.seenTick = -1e9;
    _MEM.enemies = {};
  }

  if (_MEM.init && tick > _MEM.tick) {
    var dT = tick - _MEM.tick;
    if (dT > 8) dT = 8;
    // Turn step never changes: it is a fixed rule, not something to infer.
    _MEM.step = _STEP0;
    _MEM.turnSign = 1;
    var mdx = self.x - _MEM.x;
    var mdy = self.y - _MEM.y;
    var moved = Math.sqrt(mdx * mdx + mdy * mdy);
    if (_MEM.lastMove !== 'stop') {
      // Fine turns no longer mean "no displacement", so a commanded move that
      // did not shift the hull is blocked regardless of how much we turned.
      if (moved < 0.55) _MEM.stuck += dT;
      else _MEM.stuck = Math.max(0, _MEM.stuck - dT * 2);
    } else {
      _MEM.stuck = Math.max(0, _MEM.stuck - 1);
    }
    if (_MEM.lastMove === 'stop' && moved < 0.55) _MEM.still += dT;
    else _MEM.still = 0;
  }
  _MEM.step = _STEP0;
  _MEM.turnSign = 1;

  var rawObs = Array.isArray(map.obstacles) ? map.obstacles : [];
  var obstacles = [];
  for (i = 0; i < rawObs.length; i++) {
    var ro = rawObs[i];
    if (!ro || typeof ro !== 'object') continue;
    var ox = _num(ro.x, NaN);
    var oy = _num(ro.y, NaN);
    var ow = _num(ro.width, NaN);
    var oh = _num(ro.height, NaN);
    if (!isFinite(ox) || !isFinite(oy) || !isFinite(ow) || !isFinite(oh)) continue;
    if (ow <= 0 || oh <= 0) continue;
    obstacles.push({ x: ox, y: oy, w: ow, h: oh });
    if (obstacles.length >= 48) break;
  }

  var rawB = Array.isArray(obs.bullets) ? obs.bullets : [];
  var bullets = [];
  for (i = 0; i < rawB.length; i++) {
    var rb = rawB[i];
    if (!rb || typeof rb !== 'object') continue;
    var bx = _num(rb.x, NaN);
    var by = _num(rb.y, NaN);
    var bvx = _num(rb.vx, NaN);
    var bvy = _num(rb.vy, NaN);
    if (!isFinite(bx) || !isFinite(by) || !isFinite(bvx) || !isFinite(bvy)) continue;
    var bsp = Math.sqrt(bvx * bvx + bvy * bvy);
    if (bsp < 5 || bsp > 5000) continue;
    bullets.push({ x: bx, y: by, vx: bvx, vy: bvy, own: rb.ownerId === 'deepseek' });
    if (bullets.length >= 512) break;
  }
  // Bullets never expire, so the field fills up. Sort by distance and keep a
  // bounded nearest set: far bullets can still ricochet back, but near ones
  // decide this tick and bound the per-decision cost.
  bullets.sort(function (p, q) {
    var pdx = p.x - self.x;
    var pdy = p.y - self.y;
    var qdx = q.x - self.x;
    var qdy = q.y - self.y;
    return (pdx * pdx + pdy * pdy) - (qdx * qdx + qdy * qdy);
  });
  if (bullets.length > 28) bullets.length = 28;
  var bulletSpeed = _BULLET_SPEED;

  var rawE = Array.isArray(obs.enemies) ? obs.enemies : [];
  var enemies = [];
  for (i = 0; i < rawE.length; i++) {
    var re = rawE[i];
    if (!re || typeof re !== 'object') continue;
    var ex = _num(re.x, NaN);
    var ey = _num(re.y, NaN);
    var ehp = _num(re.hp, 3);
    var eang = _num(re.angle, 0);
    if (!isFinite(ex) || !isFinite(ey)) continue;
    if (ehp <= 0) continue;
    var eid = typeof re.id === 'string' ? re.id : (typeof re.id === 'number' ? 'n' + re.id : 'e' + i);
    var ekey = '$' + eid;
    var hist = _MEM.enemies[ekey];
    var evx = hist ? hist.vx : 0;
    var evy = hist ? hist.vy : 0;
    if (hist && tick > hist.tick) {
      var edt = (tick - hist.tick) / 30;
      if (!isFinite(edt) || edt < 0.005) edt = 1 / 30;
      if (edt > 0.35) edt = 1 / 30;
      var rvx = (ex - hist.x) / edt;
      var rvy = (ey - hist.y) / edt;
      var rsp = Math.sqrt(rvx * rvx + rvy * rvy);
      // Spawn jitter can look faster than the tank can actually drive.
      if (rsp > _MAX_TANK_SPEED * 2.5) { rvx = 0; rvy = 0; }
      evx = evx * 0.4 + rvx * 0.6;
      evy = evy * 0.4 + rvy * 0.6;
      var evsp = Math.sqrt(evx * evx + evy * evy);
      if (evsp > _MAX_TANK_SPEED) { evx = evx * _MAX_TANK_SPEED / evsp; evy = evy * _MAX_TANK_SPEED / evsp; }
    }
    _MEM.enemies[ekey] = { x: ex, y: ey, vx: evx, vy: evy, tick: tick };
    enemies.push({ id: eid, x: ex, y: ey, angle: eang, hp: ehp, vx: evx, vy: evy });
  }

  var threat = _analyzeBullets(bullets, self, W, H, obstacles);
  var target = _selectTarget(self, enemies, obstacles);
  var aim = null;
  if (target) {
    aim = _computeShot(self, target, bulletSpeed, obstacles, W, H, self.cooldown <= 0.45);
    _MEM.targetId = target.id;
    _MEM.seenX = target.x;
    _MEM.seenY = target.y;
    _MEM.seenTick = tick;
  }

  if (_MEM.escape > 0) _MEM.escape--;
  if (_MEM.stuck > 9 && _MEM.escape <= 0) {
    _MEM.escape = 10;
    _MEM.stuck = 0;
    _MEM.still = 0;
  }
  // Break out of tight dither loops where the tank wiggles without progress.
  if (_MEM.anchorTick < 0) {
    _MEM.anchorTick = tick;
    _MEM.anchorX = self.x;
    _MEM.anchorY = self.y;
  }
  if (tick - _MEM.anchorTick >= 30) {
    var adx = self.x - _MEM.anchorX;
    var ady = self.y - _MEM.anchorY;
    if (adx * adx + ady * ady < 100 && tick - _MEM.lastFireTick > 40 && !threat.imminent) {
      _MEM.escape = 20;
      _MEM.stuck = 0;
      _MEM.still = 0;
    }
    _MEM.anchorTick = tick;
    _MEM.anchorX = self.x;
    _MEM.anchorY = self.y;
  }

  var fx = threat.fx;
  var fy = threat.fy;

  var wallM = 62;
  if (self.x < wallM) fx += ((wallM - self.x) / wallM) * 2.4;
  if (self.x > W - wallM) fx -= ((self.x - (W - wallM)) / wallM) * 2.4;
  if (self.y < wallM) fy += ((wallM - self.y) / wallM) * 2.4;
  if (self.y > H - wallM) fy -= ((self.y - (H - wallM)) / wallM) * 2.4;

  for (i = 0; i < obstacles.length; i++) {
    var ob = obstacles[i];
    var pad = _RADIUS + 20;
    var minx = ob.x - pad;
    var maxx = ob.x + ob.w + pad;
    var miny = ob.y - pad;
    var maxy = ob.y + ob.h + pad;
    if (self.x > minx && self.x < maxx && self.y > miny && self.y < maxy) {
      var dl = self.x - minx;
      var dr = maxx - self.x;
      var dtp = self.y - miny;
      var db = maxy - self.y;
      var side = 0;
      var mm = dl;
      if (dr < mm) { mm = dr; side = 1; }
      if (dtp < mm) { mm = dtp; side = 2; }
      if (db < mm) { mm = db; side = 3; }
      var pw = 1.1 + (1 - mm / pad) * 2.2;
      if (side === 0) fx -= pw;
      else if (side === 1) fx += pw;
      else if (side === 2) fy -= pw;
      else fy += pw;
    } else {
      var qx = _clamp(self.x, ob.x, ob.x + ob.w);
      var qy = _clamp(self.y, ob.y, ob.y + ob.h);
      var odx = self.x - qx;
      var ody = self.y - qy;
      var od = Math.sqrt(odx * odx + ody * ody);
      if (od < pad && od > 0.001) {
        var ow = ((pad - od) / pad) * 1.8;
        fx += (odx / od) * ow;
        fy += (ody / od) * ow;
      }
    }
  }

  var nearestD = 1e18;
  for (i = 0; i < enemies.length; i++) {
    var en = enemies[i];
    var edx = en.x - self.x;
    var edy = en.y - self.y;
    var edist = Math.sqrt(edx * edx + edy * edy);
    if (edist < nearestD) nearestD = edist;
    if (edist < 185 && edist > 0.5) {
      var sw = ((185 - edist) / 185) * 1.5;
      fx -= (edx / edist) * sw;
      fy -= (edy / edist) * sw;
    }
    var acx = Math.cos(en.angle);
    var acy = Math.sin(en.angle);
    var relx = self.x - en.x;
    var rely = self.y - en.y;
    var proj = relx * acx + rely * acy;
    if (proj > 24 && proj < 640) {
      var off = -relx * acy + rely * acx;
      var aoff = Math.abs(off);
      if (aoff < 48) {
        var aw = (1 - aoff / 48) * (1 - proj / 640) * 1.3;
        var sgn = off >= 0 ? 1 : -1;
        fx += -acy * sgn * aw;
        fy += acx * sgn * aw;
      }
    }
  }

  if (target) {
    var tdx = target.x - self.x;
    var tdy = target.y - self.y;
    var tdist = Math.sqrt(tdx * tdx + tdy * tdy);
    var tlen = tdist > 0.5 ? tdist : 1;
    var ux = tdx / tlen;
    var uy = tdy / tlen;
    var rangeErr = tdist - 255;
    var appW = 0;
    if (rangeErr > 110) appW = 1.15;
    else if (rangeErr > 25) appW = 0.45;
    else if (rangeErr < -85) appW = -1.3;
    else if (rangeErr < -25) appW = -0.6;
    fx += ux * appW;
    fy += uy * appW;
    var orbitW = self.cooldown > 0.4 ? 0.55 : 0.05;
    if (self.hp <= 1) orbitW *= 1.1;
    var orbSign = Math.floor(tick / 105) % 2 === 0 ? 1 : -1;
    fx += -uy * orbSign * orbitW;
    fy += ux * orbSign * orbitW;
    if (self.hp <= 1 && self.cooldown > 0.3 && tdist < 430) {
      var cov = _findCoverDir(self, target, obstacles, W, H);
      if (cov) {
        fx += cov.x * 1.1;
        fy += cov.y * 1.1;
      }
    }
  } else {
    var hx = W / 2 - self.x;
    var hy = H / 2 - self.y;
    if (tick - _MEM.seenTick >= 0 && tick - _MEM.seenTick < 420) {
      hx = _MEM.seenX - self.x;
      hy = _MEM.seenY - self.y;
    }
    var hl = Math.sqrt(hx * hx + hy * hy);
    if (hl > 1) {
      fx += (hx / hl) * 0.85;
      fy += (hy / hl) * 0.85;
    }
  }

  var moveOut = 'stop';
  var turnOut = 'none';
  var turnAmt = 1;
  var fireOut = false;
  var postAngle = self.angle;
  var aimingNow = false;
  var imm = threat.imminent;

  if (imm && imm.t < 1.4) {
    var escA = _pickEscapeDir(self, bullets, obstacles, W, H);
    if (escA === null) escA = Math.atan2(imm.dirY, imm.dirX);
    var desD = escA;
    var planD = _turnPlan(self.angle, desD, _MEM.step, _MEM.turnSign);
    turnOut = planD.turn;
    turnAmt = planD.amount;
    postAngle = planD.postAngle;
    var fwdErrD = Math.abs(_norm(desD - postAngle));
    var backErrD = Math.abs(_norm(desD - _norm(postAngle + Math.PI)));
    // Probe only a few ticks ahead: a short sidestep out of the lane is enough,
    // and insisting on 40px of open road here leaves the tank standing still.
    var fwdD = _frontClear(self, postAngle, obstacles, W, H, 16);
    var backD = _frontClear(self, _norm(postAngle + Math.PI), obstacles, W, H, 14);
    // Moving even somewhat off-axis beats sitting in the bullet lane.
    var avoidLim = imm.t < 0.45 ? 1.5 : 1.1;
    if (fwdErrD <= avoidLim && fwdD) moveOut = 'forward';
    else if (backErrD <= avoidLim && backD) moveOut = 'backward';
    else if (imm.t < 0.6) {
      // Emergency: the hull is not aligned with the escape heading yet, but
      // standing still in the lane is worse. Move along whichever direction
      // actually widens the perpendicular gap to the incoming bullet.
      var bs = Math.sqrt(imm.vx * imm.vx + imm.vy * imm.vy);
      if (bs < 1e-6) bs = 1;
      var nx = -imm.vy / bs;
      var ny = imm.vx / bs;
      if (nx * (self.x - imm.bx) + ny * (self.y - imm.by) < 0) { nx = -nx; ny = -ny; }
      var hx = Math.cos(postAngle);
      var hy = Math.sin(postAngle);
      var sep = hx * nx + hy * ny;
      if (sep > 0.2 && fwdD) moveOut = 'forward';
      else if (sep < -0.2 && backD) moveOut = 'backward';
      else moveOut = 'stop';
    }
    else moveOut = 'stop';
  } else {
    var useAim = false;
    if (aim && self.cooldown <= 0.28 && _MEM.escape <= 0) {
      useAim = true;
    }
    if (useAim) {
      aimingNow = true;
      var planA = _turnPlan(self.angle, aim.angle, _MEM.step, _MEM.turnSign);
      turnOut = planA.turn;
      turnAmt = planA.amount;
      postAngle = planA.postAngle;
      var errPost = Math.abs(_norm(aim.angle - postAngle));
      if (aim.bounce) {
        moveOut = 'stop';
      } else if (errPost < 0.7) {
        var fwdA = _frontClear(self, postAngle, obstacles, W, H, 42);
        var backA = _frontClear(self, _norm(postAngle + Math.PI), obstacles, W, H, 38);
        var adv = self.hp <= 1 ? 430 : 310;
        var ret = self.hp <= 1 ? 300 : 190;
        if (aim.dist > adv && fwdA) moveOut = 'forward';
        else if (aim.dist < ret && backA) moveOut = 'backward';
        else moveOut = 'stop';
      } else {
        moveOut = 'stop';
      }
    } else if (_MEM.escape > 0) {
      var escAdj = _adjustForWalls(self.x, self.y, fx, fy, obstacles, W, H, 92);
      if (Math.abs(escAdj.x) + Math.abs(escAdj.y) < 1e-6) {
        escAdj = { x: Math.cos(self.angle + Math.PI), y: Math.sin(self.angle + Math.PI) };
      }
      var escDes = Math.atan2(escAdj.y, escAdj.x);
      var planE = _turnPlan(self.angle, escDes, _MEM.step, _MEM.turnSign);
      turnOut = planE.turn;
      turnAmt = planE.amount;
      postAngle = planE.postAngle;
      var escErr = Math.abs(_norm(escDes - postAngle));
      var escBackErr = Math.abs(_norm(escDes - _norm(postAngle + Math.PI)));
      var escFwd = _frontClear(self, postAngle, obstacles, W, H, 38);
      var escBack = _frontClear(self, _norm(postAngle + Math.PI), obstacles, W, H, 34);
      if (escErr <= 1.0 && escFwd) moveOut = 'forward';
      else if (escBackErr <= 1.0 && escBack) moveOut = 'backward';
      else moveOut = 'stop';
    } else {
      var mag = Math.sqrt(fx * fx + fy * fy);
      if (mag < 0.15) {
        var px2 = W / 2 - self.x;
        var py2 = H / 2 - self.y;
        if (tick - _MEM.seenTick >= 0 && tick - _MEM.seenTick < 420) {
          px2 = _MEM.seenX - self.x;
          py2 = _MEM.seenY - self.y;
        }
        var pl = Math.sqrt(px2 * px2 + py2 * py2);
        if (pl < 14) {
          px2 = Math.cos(self.angle + 0.9);
          py2 = Math.sin(self.angle + 0.9);
          pl = 1;
        }
        fx += (px2 / pl) * 0.7;
        fy += (py2 / pl) * 0.7;
      }
      if (_MEM.still > 45) {
        // Boxed in: bolt toward the most open direction instead of idling.
        var bestEscapeA = self.angle;
        var bestEscapeCl = -1;
        for (var q = 0; q < 16; q++) {
          var qa = q * (Math.PI / 8);
          var qcl = _clearance(self.x, self.y, qa, obstacles, W, H);
          if (qcl > bestEscapeCl) {
            bestEscapeCl = qcl;
            bestEscapeA = qa;
          }
        }
        fx += Math.cos(bestEscapeA) * 3;
        fy += Math.sin(bestEscapeA) * 3;
      }
      var adjM = _adjustForWalls(self.x, self.y, fx, fy, obstacles, W, H, 58);
      var desM = Math.atan2(adjM.y, adjM.x);
      var planM = _turnPlan(self.angle, desM, _MEM.step, _MEM.turnSign);
      turnOut = planM.turn;
      turnAmt = planM.amount;
      postAngle = planM.postAngle;
      var fwdErrM = Math.abs(_norm(desM - postAngle));
      var backErrM = Math.abs(_norm(desM - _norm(postAngle + Math.PI)));
      var fwdM = _frontClear(self, postAngle, obstacles, W, H, 42);
      var backM = _frontClear(self, _norm(postAngle + Math.PI), obstacles, W, H, 38);
      if (fwdErrM <= 0.9 && fwdM) moveOut = 'forward';
      else if (backErrM <= 0.9 && backM) moveOut = 'backward';
      else moveOut = 'stop';
    }
  }

  if (aim && self.cooldown <= _FIRE_READY) {
    var errF = Math.abs(_norm(aim.angle - postAngle));
    var tol = Math.atan2(_AIM_RADIUS, Math.max(60, aim.distTotal));
    tol = _clamp(tol, 0.05, 0.35);
    if (aimingNow && _MEM.aimWait >= 9) {
      var tol2 = _clamp(_MEM.step * 0.56 + 0.02, 0.05, 0.42);
      if (tol2 > tol) tol = tol2;
    }
    if (errF <= tol && _shotSelfSafe(self, postAngle, obstacles, W, H, bulletSpeed, enemies)) {
      fireOut = true;
    }
  }

  if (aim && self.cooldown <= _FIRE_READY) {
    var errW = Math.abs(_norm(aim.angle - postAngle));
    var tolW = Math.atan2(_AIM_RADIUS, Math.max(60, aim.distTotal));
    tolW = _clamp(tolW, 0.05, 0.35);
    if (!fireOut && errW > tolW) _MEM.aimWait++;
    else _MEM.aimWait = 0;
  } else {
    _MEM.aimWait = 0;
  }

  if (fireOut) _MEM.lastFireTick = tick;

  _MEM.init = true;
  _MEM.tick = tick;
  _MEM.x = self.x;
  _MEM.y = self.y;
  _MEM.angle = self.angle;
  _MEM.lastMove = moveOut;

  var action = { move: moveOut, turn: turnOut, fire: fireOut };
  // Omit the field when the full step is used: identical to the old action
  // shape, and an old engine that ignores turnAmount still turns correctly.
  if (turnOut !== 'none' && turnAmt < 1 - 1e-9) action.turnAmount = turnAmt;
  return action;
}

function decide(observation) {
  try {
    return _decide(observation);
  } catch (error) {
    return { move: 'stop', turn: 'none', fire: false };
  }
}
