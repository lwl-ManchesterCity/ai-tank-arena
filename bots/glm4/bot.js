(function () {
'use strict';

  // GLM-4 tank algorithm for the tank algorithm arena.
  // Pure deterministic JavaScript: no randomness, no clock, no external APIs.
  //
  // Core ideas
  //  1. Exact physics. Bullet motion (walls inflated by the bullet radius, square corners, map bounds, several
  //     bounces per tick) and tank occupancy (walls, bounds, other tanks) are replicated from the engine rules,
  //     so predicted bullet positions match the engine tick by tick.
  //  2. Receding horizon. Every tick all bullets that can reach the tank within the horizon are traced, the
  //     barrels of loaded enemies are traced as phantom bullets (as hard threats at close range), and about two
  //     dozen candidate manoeuvres are rolled out. Bullet clearance is a hard constraint; among safe manoeuvres
  //     the one with the best purpose score wins: distance from bullet lines first, then pointing the barrel at a
  //     firing solution, progress toward the preferred range, smooth heading.
  //  3. Preferred range about 105 units (about ten ticks of bullet flight: long enough to dodge, close enough to
  //     hit), widened while the target is charging. Closer than 120 units a loaded enemy barrel is treated like a
  //     bullet already in the air.
  //  4. Firing uses several target-motion hypotheses (continue, reverse, stop, turn left, turn right) weighted by
  //     how the target answered earlier shots, and fires when the hit probability of the actual barrel direction
  //     exceeds a threshold that relaxes while the gun stays idle. Ricochet solutions are used when there is no
  //     line of sight; a shot is skipped when its bullet would return onto the tank's own planned path.
  //  5. Navigation runs A* on a clearance grid with string-pulled waypoints to hold the preferred range, regain
  //     line of sight or leave a corner.
  //  6. The file keeps per-match memory but rebuilds it lazily, so Worker restarts, missed ticks and match resets
  //     are handled. Decision latency (0 tick in batch runs, 1 tick on the live page) is measured from the
  //     observed state and folded into both dodging and aiming.

  var PI = Math.PI, TAU = PI * 2;
  var STEP = PI * 1.6 / 30;          // maximum turn per tick
  var SPEED = 3;                     // tank units per tick (90 / 30)
  var BSPD = 10;                     // bullet units per tick (300 / 30)
  var HIT = 20;                      // bullet-centre to tank-centre hit distance
  var RAD = 17;                      // tank radius
  var MUZZLE = 20.01;                // muzzle distance from the tank centre
  var BR = 3;                        // bullet radius, used to inflate walls
  var BULLET_SPEED = 300;
  var DT = 1 / 30;
  var RELOAD = 16;                   // ticks (observation units) after a shot before an enemy can fire again
  var MAX_TICKS = 2700;

  var CFG = {
    H: 28,             // threat and rollout horizon in ticks
    SAFE: 6,           // clearance beyond the hit radius required from real bullets
    W_HARD: 60,        // penalty per unit below SAFE
    W_SAFE: 0.03,      // reward per unit of clearance
    W_PH: 2.5,         // phantom-bullet penalty weight
    PH_R: 30,          // phantom clearance beyond the hit radius that still counts
    W_AIM: 14,        // value of pointing the barrel at a firing solution while the gun is ready     // barrel alignment weight while attacking
  // barrel alignment weight while evading
    W_GOAL: 6,         // progress toward the navigation goal
    W_LAT: 3,          // lateral motion while evading
    W_JIT: 2.5,        // lateral direction jinking when an enemy barrel is on us
    W_RANGE: 0.06,     // penalty per unit outside the preferred range band
    W_BLOCK: 0.6,      // penalty per blocked move tick in a rollout
    W_WALL: 0.5,       // penalty for hugging walls
    W_HYST: 1.0,       // bonus for repeating the previous manoeuvre
    W_HYST_TH: 4,       // same while a bullet passes close by
    W_SAFE_TH: 0.6,    // clearance reward while a bullet passes close by
    W_FAR: 8,          // penalty weight for safety violations more than NEAR ticks away (planning can still remove them)
    NEAR: 10,          // ticks that count as the near term for bullet safety
    ST_MIN: 0.42,      // sine of the narrowest evasive stance angle (about 25 degrees)
    ST_MAX: 0.87,      // sine of the widest evasive stance angle (about 60 degrees)
      THREAT_R: 31,       // a real bullet passing this close (beyond the hit radius) counts as a threat
    R_PREF: 105,       // preferred fighting distance: about 10 ticks of bullet flight, enough to dodge, close enough to hit
    R_PRESS: 90,       // preferred distance when ahead on health
    R_KITE: 150,       // preferred distance while the target is closing in on us
    KITE_V: 0.8,      // closing speed (units per tick) that counts as an approach
    CLOSE_R: 120,      // inside this range a loaded enemy barrel is treated like a real bullet
    P_TH: 0.5,         // weighted hit probability needed to fire
    P_TH_BANK: 0.55,   // same for ricochet shots
    P_TH_IDLE: 0.4,    // fraction of the base threshold once the gun has stayed idle this long (in ticks / 100)
    HIT_MARGIN: 2,     // slack inside the hit radius when matching hypotheses
    SELF_R: 8,         // extra clearance for bullets that come back at the tank
    LEAVE_EXP: 21,     // exposure below which the attack stance is left (turning off the line needs ~11 ticks, plus margin)
    ENTER_RELOAD: 10.7, // turn in only while the target needs at least this many ticks before it can fire again
    LEAVE_RELOAD: 3.5, // leave the attack stance once the target can fire this soon
    FORCE_EXP: 14,     // minimum exposure to attack when breaking a standoff
    PATIENCE: 50,      // ticks without enemy fire before we take the initiative
    JIT_PERIOD: 5,     // period of the lateral jink, in ticks
    AIMED: 0.6,        // a barrel within this angle of our bearing counts as aimed (it may be leading us)
    COMMIT: 20,        // bonus for following the navigation path once oscillating in place was detected
    W_STANCE: 3        // hull alignment with the angled evasive stance
  };

  var ABS = Math.abs, SQ = Math.sqrt, COS = Math.cos, SIN = Math.sin, AT2 = Math.atan2;
  var MN = Math.min, MX = Math.max, FL = Math.floor;

  function wrap(a) { a = a % TAU; if (a > PI) a -= TAU; else if (a <= -PI) a += TAU; return a; }
  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
  function num(v, d) { return typeof v === 'number' && isFinite(v) ? v : d; }

  // ------------------------------------------------------------------------------------------------
  // Map: walls, per-cell wall lists, clearance grid for A*, geometry queries
  // ------------------------------------------------------------------------------------------------
  var MAP = null;
  var CELL = 10, INFL = 25, MAXCW = 6;

  function buildMap(w, h, obs) {
    var n = obs.length, i, o;
    var m = {
      w: w, h: h, n: n,
      ox: new Float64Array(n), oy: new Float64Array(n), ow: new Float64Array(n), oh: new Float64Array(n),
      ex: new Float64Array(n), ey: new Float64Array(n), ew: new Float64Array(n), eh: new Float64Array(n)
    };
    for (i = 0; i < n; i++) {
      o = obs[i];
      var x = num(o && o.x, -1000), y = num(o && o.y, -1000);
      var ww = MX(0, num(o && o.width, 0)), hh = MX(0, num(o && o.height, 0));
      m.ox[i] = x; m.oy[i] = y; m.ow[i] = ww; m.oh[i] = hh;
      m.ex[i] = x - BR; m.ey[i] = y - BR; m.ew[i] = ww + 2 * BR; m.eh[i] = hh + 2 * BR;
    }
    var cols = Math.ceil(w / CELL), rows = Math.ceil(h / CELL), nc = cols * rows;
    var blk = new Uint8Array(nc), cost = new Float32Array(nc);
    var cw = new Uint8Array(nc), cwi = new Uint16Array(nc * MAXCW);
    // Candidate walls per cell: a wall registers itself on every cell whose centre can be within 50 units of
    // it. Walls farther away never decide the clearance (only values below 45 are used), so each cell only
    // inspects its candidates instead of all walls.
    var CAP = 24, cn = new Uint8Array(nc), cnd = new Uint16Array(nc * CAP);
    for (i = 0; i < n; i++) {
      var c0 = MX(0, FL((m.ox[i] - 50) / CELL)), c1 = MN(cols - 1, FL((m.ox[i] + m.ow[i] + 50) / CELL));
      var r0 = MX(0, FL((m.oy[i] - 50) / CELL)), r1 = MN(rows - 1, FL((m.oy[i] + m.oh[i] + 50) / CELL));
      for (var rr = r0; rr <= r1; rr++) for (var cc = c0; cc <= c1; cc++) { var q = rr * cols + cc; if (cn[q] < CAP) cnd[q * CAP + cn[q]] = i; cn[q]++; }
    }
    for (var r = 0; r < rows; r++) {
      for (var c = 0; c < cols; c++) {
        var px = (c + 0.5) * CELL, py = (r + 0.5) * CELL, idx = r * cols + c;
        var cl = MN(px, py, w - px, h - py), cnt = 0;
        // the 3x3 block around the cell: every wall that can matter for a point of the cell moving up to 10 units
        var bx0 = (c - 1) * CELL, bx1 = (c + 2) * CELL, by0 = (r - 1) * CELL, by1 = (r + 2) * CELL;
        var full = cn[idx] > CAP, lim = full ? n : cn[idx], base = idx * CAP, j;
        for (j = 0; j < lim; j++) {
          i = full ? j : cnd[base + j];
          var cx = px < m.ox[i] ? m.ox[i] : px > m.ox[i] + m.ow[i] ? m.ox[i] + m.ow[i] : px;
          var cy = py < m.oy[i] ? m.oy[i] : py > m.oy[i] + m.oh[i] ? m.oy[i] + m.oh[i] : py;
          var ddx = cx - px, ddy = cy - py, dd = SQ(ddx * ddx + ddy * ddy);
          if (dd < cl) cl = dd;
          if (m.ox[i] + m.ow[i] + 20 > bx0 && m.ox[i] - 20 < bx1 && m.oy[i] + m.oh[i] + 20 > by0 && m.oy[i] - 20 < by1) {
            if (cnt < MAXCW) cwi[idx * MAXCW + cnt] = i;
            cnt++;
          }
        }
        if (cl < INFL) blk[idx] = 1;
        cost[idx] = cl < 45 ? (45 - cl) / 45 : 0;
        cw[idx] = cnt > MAXCW ? 255 : cnt;
      }
    }
    var hs = nc * 8 + 16;
    m.cols = cols; m.rows = rows; m.blk = blk; m.cost = cost; m.cw = cw; m.cwi = cwi;
    m.g = new Float32Array(nc); m.came = new Int32Array(nc); m.st = new Uint8Array(nc);
    m.heap = new Int32Array(hs); m.hf = new Float64Array(hs);
    MAP = m;
  }

  function setMap(map) {
    var w = num(map && map.width, 0), h = num(map && map.height, 0);
    var obs = map && Array.isArray(map.obstacles) ? map.obstacles : [];
    if (!(w > 2 * RAD && h > 2 * RAD)) { w = 960; h = 640; obs = []; }
    if (MAP && MAP.w === w && MAP.h === h && MAP.n === obs.length) {
      var same = true;
      for (var i = 0; i < obs.length; i++) {
        var o = obs[i];
        if (!o || MAP.ox[i] !== num(o.x, -1000) || MAP.oy[i] !== num(o.y, -1000) ||
            MAP.ow[i] !== num(o.width, 0) || MAP.oh[i] !== num(o.height, 0)) { same = false; break; }
      }
      if (same) return;
    }
    buildMap(w, h, obs);
  }

  function cellAt(x, y) {
    var c = FL(x / CELL), r = FL(y / CELL);
    if (c < 0) c = 0; else if (c >= MAP.cols) c = MAP.cols - 1;
    if (r < 0) r = 0; else if (r >= MAP.rows) r = MAP.rows - 1;
    return r * MAP.cols + c;
  }

  // True when a circle of radius r <= 20 fits at (x, y): inside the arena and clear of walls.
  function circleFree(x, y, r) {
    var m = MAP;
    if (x < r || y < r || x > m.w - r || y > m.h - r) return false;
    var ci = cellAt(x, y), cnt = m.cw[ci], j, i, all = cnt === 255;
    if (all) cnt = m.n;
    for (j = 0; j < cnt; j++) {
      i = all ? j : m.cwi[ci * MAXCW + j];
      var qx = x < m.ox[i] ? m.ox[i] : x > m.ox[i] + m.ow[i] ? m.ox[i] + m.ow[i] : x;
      var qy = y < m.oy[i] ? m.oy[i] : y > m.oy[i] + m.oh[i] ? m.oy[i] + m.oh[i] : y;
      var ex = qx - x, ey = qy - y;
      if (ex * ex + ey * ey < r * r) return false;
    }
    return true;
  }

  // Liang-Barsky segment versus axis-aligned rectangle, same arithmetic as the engine.
  function segRect(x1, y1, x2, y2, rx, ry, rw, rh) {
    var dx = x2 - x1, dy = y2 - y1, t0 = 0, t1 = 1, p, q, t;
    p = -dx; q = x1 - rx;
    if (p === 0) { if (q < 0) return false; } else { t = q / p; if (p < 0) { if (t > t1) return false; if (t > t0) t0 = t; } else { if (t < t0) return false; if (t < t1) t1 = t; } }
    p = dx; q = rx + rw - x1;
    if (p === 0) { if (q < 0) return false; } else { t = q / p; if (p < 0) { if (t > t1) return false; if (t > t0) t0 = t; } else { if (t < t0) return false; if (t < t1) t1 = t; } }
    p = -dy; q = y1 - ry;
    if (p === 0) { if (q < 0) return false; } else { t = q / p; if (p < 0) { if (t > t1) return false; if (t > t0) t0 = t; } else { if (t < t0) return false; if (t < t1) t1 = t; } }
    p = dy; q = ry + rh - y1;
    if (p === 0) { if (q < 0) return false; } else { t = q / p; if (p < 0) { if (t > t1) return false; if (t > t0) t0 = t; } else { if (t < t0) return false; if (t < t1) t1 = t; } }
    return true;
  }

  // True when the segment stays at least pad away from every wall.
  function segClear(x1, y1, x2, y2, pad) {
    var m = MAP;
    var lox = MN(x1, x2) - pad, hix = MX(x1, x2) + pad, loy = MN(y1, y2) - pad, hiy = MX(y1, y2) + pad;
    for (var i = 0; i < m.n; i++) {
      if (m.ox[i] + m.ow[i] < lox || m.ox[i] > hix || m.oy[i] + m.oh[i] < loy || m.oy[i] > hiy) continue;
      if (segRect(x1, y1, x2, y2, m.ox[i] - pad, m.oy[i] - pad, m.ow[i] + 2 * pad, m.oh[i] + 2 * pad)) return false;
    }
    return true;
  }

  var DX8 = [1, -1, 0, 0, 1, 1, -1, -1], DY8 = [0, 0, 1, -1, 1, -1, 1, -1];

  function nearestFree(c) {
    var m = MAP, cols = m.cols, r0 = FL(c / cols), c0 = c % cols;
    if (!m.blk[c]) return c;
    var best = -1, bd = 1e9;
    for (var r = MX(0, r0 - 10); r < MN(m.rows, r0 + 11); r++) {
      for (var cc = MX(0, c0 - 10); cc < MN(cols, c0 + 11); cc++) {
        var i = r * cols + cc;
        if (m.blk[i]) continue;
        var d = (r - r0) * (r - r0) + (cc - c0) * (cc - c0);
        if (d < bd) { bd = d; best = i; }
      }
    }
    return best;
  }

  // A* on the clearance grid. Returns the cell path (start included) or null.
  function astar(sc, gc) {
    var m = MAP, cols = m.cols, rows = m.rows, blk = m.blk, cost = m.cost;
    sc = nearestFree(sc); gc = nearestFree(gc);
    if (sc < 0 || gc < 0) return null;
    if (sc === gc) return [sc];
    var g = m.g, came = m.came, st = m.st, heap = m.heap, hf = m.hf, hs = m.hs, hn = 0;
    g.fill(1e9); came.fill(-1); st.fill(0);
    var gr = FL(gc / cols), gcc = gc % cols;
    var push = function (i, f) {
      if (hn >= hs) return;
      var c = hn++;
      heap[c] = i; hf[c] = f;
      while (c > 0) {
        var p = (c - 1) >> 1;
        if (hf[p] <= hf[c]) break;
        var ti = heap[p]; heap[p] = heap[c]; heap[c] = ti;
        var tf = hf[p]; hf[p] = hf[c]; hf[c] = tf;
        c = p;
      }
    };
    var pop = function () {
      var top = heap[0], last = --hn;
      heap[0] = heap[last]; hf[0] = hf[last];
      var c = 0;
      for (;;) {
        var l = 2 * c + 1, r = l + 1, s = c;
        if (l < hn && hf[l] < hf[s]) s = l;
        if (r < hn && hf[r] < hf[s]) s = r;
        if (s === c) break;
        var ti = heap[s]; heap[s] = heap[c]; heap[c] = ti;
        var tf = hf[s]; hf[s] = hf[c]; hf[c] = tf;
        c = s;
      }
      return top;
    };
    g[sc] = 0; push(sc, 0);
    var expansions = 0, found = false;
    while (hn > 0) {
      var cur = pop();
      if (st[cur] === 2) continue;
      st[cur] = 2;
      if (cur === gc) { found = true; break; }
      if (++expansions > 12000) break;
      var r = FL(cur / cols), c = cur % cols;
      for (var d = 0; d < 8; d++) {
        var nc = c + DX8[d], nr = r + DY8[d];
        if (nc < 0 || nr < 0 || nc >= cols || nr >= rows) continue;
        var ni = nr * cols + nc;
        if (blk[ni] || st[ni] === 2) continue;
        if (d >= 4 && (blk[r * cols + nc] || blk[nr * cols + c])) continue;
        var ng = g[cur] + (d < 4 ? 1 : 1.41421356) + cost[ni];
        if (ng < g[ni]) {
          var dr = nr - gr, dc = nc - gcc;
          g[ni] = ng; came[ni] = cur;
          push(ni, ng + SQ(dr * dr + dc * dc));
        }
      }
    }
    if (!found) return null;
    var path = [], i = gc;
    while (i !== -1) { path.push(i); if (i === sc) break; i = came[i]; }
    path.reverse();
    return path;
  }

  // ------------------------------------------------------------------------------------------------
  // Bullet tracing: replica of the engine's per-tick bullet update.
  // Per tick k (1..n) nine numbers are written at base + k * 9:
  //   x0 y0 x1 y1  b1x b1y  b2x b2y  bounceCount
  // ------------------------------------------------------------------------------------------------
  var HMAX = 100, MAXT = 384, SLOT = MAXT - 1, SLOT2 = MAXT - 2;
  var TBUF = new Float64Array(MAXT * HMAX * 9);
  var TINFO = new Float64Array(MAXT * 8);      // kind, weight, vx, vy, ticks
  var NEARC = new Int32Array(HMAX + 2);
  var NEARI = new Int32Array((HMAX + 2) * 64);
  var DISC = new Float64Array(HMAX + 2);
  (function () { for (var k = 0; k <= HMAX; k++) DISC[k] = k <= 4 ? 1 : k <= 9 ? 0.8 : k <= 16 ? 0.45 : k <= 28 ? 0.15 : 0; })();

  function trace(x, y, vx, vy, maxTicks, slot, mx, my) {
    var m = MAP, n = m.n, ex = m.ex, ey = m.ey, ew = m.ew, eh = m.eh, cols = m.cols;
    var bw = m.w - BR, bh = m.h - BR, base = slot * HMAX * 9, k = 0, t;
    while (k < maxTicks) {
      var x0 = x, y0 = y, b1x = 0, b1y = 0, b2x = 0, b2y = 0, nb = 0, time = DT;
      for (var bounce = 0; time > 1e-8 && bounce < 16; bounce++) {
        var dx = vx * time, dy = vy * time, first = 1, flipX = 0, flipY = 0;
        if (dx > 0) { t = (bw - x) / dx; if (t >= -1e-9 && t <= first + 1e-9) { if (t < first - 1e-9) { first = t < 0 ? 0 : t; flipX = flipY = 0; } flipX = 1; } }
        else if (dx < 0) { t = (BR - x) / dx; if (t >= -1e-9 && t <= first + 1e-9) { if (t < first - 1e-9) { first = t < 0 ? 0 : t; flipX = flipY = 0; } flipX = 1; } }
        if (dy > 0) { t = (bh - y) / dy; if (t >= -1e-9 && t <= first + 1e-9) { if (t < first - 1e-9) { first = t < 0 ? 0 : t; flipX = flipY = 0; } flipY = 1; } }
        else if (dy < 0) { t = (BR - y) / dy; if (t >= -1e-9 && t <= first + 1e-9) { if (t < first - 1e-9) { first = t < 0 ? 0 : t; flipX = flipY = 0; } flipY = 1; } }
        var gx = FL(x / CELL), gy = FL(y / CELL), ci = 0, cnt, j, i, all;
        if (gx < 0 || gy < 0 || gx >= cols || gy >= m.rows) { all = true; cnt = n; }
        else { ci = gy * cols + gx; cnt = m.cw[ci]; all = cnt === 255; if (all) cnt = n; }
        for (j = 0; j < cnt; j++) {
          i = all ? j : m.cwi[ci * MAXCW + j];
          var ox = ex[i], oy = ey[i], ow = ew[i], oh = eh[i];
          var tx1 = dx === 0 ? -Infinity : (ox - x) / dx, tx2 = dx === 0 ? Infinity : (ox + ow - x) / dx;
          var ty1 = dy === 0 ? -Infinity : (oy - y) / dy, ty2 = dy === 0 ? Infinity : (oy + oh - y) / dy;
          if ((dx === 0 && (x < ox || x > ox + ow)) || (dy === 0 && (y < oy || y > oy + oh))) continue;
          var tx = tx1 < tx2 ? tx1 : tx2, ty = ty1 < ty2 ? ty1 : ty2;
          var entry = tx > ty ? tx : ty;
          var exit = tx1 > tx2 ? tx1 : tx2, e2 = ty1 > ty2 ? ty1 : ty2;
          if (e2 < exit) exit = e2;
          if (entry < -1e-9 || entry > exit || entry > first || exit < 0) continue;
          first = entry < 0 ? 0 : entry; flipX = 0; flipY = 0;
          flipX = tx >= ty - 1e-9 ? 1 : 0; flipY = ty >= tx - 1e-9 ? 1 : 0;
        }
        x += dx * first; y += dy * first;
        if (!flipX && !flipY) break;
        if (nb === 0) { b1x = x; b1y = y; } else if (nb === 1) { b2x = x; b2y = y; }
        nb++;
        if (flipX) vx = -vx;
        if (flipY) vy = -vy;
        time *= 1 - first;
        x += vx > 0 ? 1e-7 : vx < 0 ? -1e-7 : 0;
        y += vy > 0 ? 1e-7 : vy < 0 ? -1e-7 : 0;
      }
      k++;
      var o = base + k * 9;
      TBUF[o] = x0; TBUF[o + 1] = y0; TBUF[o + 2] = x; TBUF[o + 3] = y;
      TBUF[o + 4] = b1x; TBUF[o + 5] = b1y; TBUF[o + 6] = b2x; TBUF[o + 7] = b2y; TBUF[o + 8] = nb;
      if (mx > -1e8) {
        var rx = x - mx, ry = y - my, rr = 13 * (maxTicks - k) + 45;
        if (rx * rx + ry * ry > rr * rr) break;
      }
    }
    return k;
  }

  function segDist(px, py, x1, y1, x2, y2) {
    var dx = x2 - x1, dy = y2 - y1, l2 = dx * dx + dy * dy;
    var t = l2 > 0 ? ((px - x1) * dx + (py - y1) * dy) / l2 : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    var qx = x1 + dx * t - px, qy = y1 + dy * t - py;
    return SQ(qx * qx + qy * qy);
  }

  // Distance from a point to the path a traced bullet covered during tick k.
  function traceDist(slot, k, px, py) {
    var o = slot * HMAX * 9 + k * 9;
    var x0 = TBUF[o], y0 = TBUF[o + 1], x1 = TBUF[o + 2], y1 = TBUF[o + 3], nb = TBUF[o + 8];
    if (nb === 0) return segDist(px, py, x0, y0, x1, y1);
    var d = segDist(px, py, x0, y0, TBUF[o + 4], TBUF[o + 5]);
    if (nb === 1) return MN(d, segDist(px, py, TBUF[o + 4], TBUF[o + 5], x1, y1));
    d = MN(d, segDist(px, py, TBUF[o + 4], TBUF[o + 5], TBUF[o + 6], TBUF[o + 7]));
    return MN(d, segDist(px, py, TBUF[o + 6], TBUF[o + 7], x1, y1));
  }

  // ------------------------------------------------------------------------------------------------
  // Memory and tracking
  // ------------------------------------------------------------------------------------------------
  var MEM = null;

  var PWPS = new Float64Array(128), PNW = 0;

  function resetMemory(tick, x, y, a, hp) {
    MEM = {
      tick: tick, x: x, y: y, angle: a, hp: hp, prevHp: hp, px: x, py: y, mvx: 0, mvy: 0,
      lat: 0, latKnown: false, pending: null, prevPending: null,
      foes: {}, live: [], maxBullet: 0, sawBullets: false,
      target: null, path: null, pathTick: -1000, goalKey: '', wps: new Float64Array(128), nw: 0,
      stuck: 0, unstickUntil: -1,
      lastAct: null, lastFire: -1000, lastFoeFire: -1000,
      stance: 0, stanceTick: -100, aimedId: null, shot: null,
    ring: new Float64Array(32), commitUntil: -1, lastCommit: -100, tick0: tick
    };
    for (var i = 0; i < 16; i++) { MEM.ring[i * 2] = x; MEM.ring[i * 2 + 1] = y; }
  }

  function foeFire(id, tick) {
    var f = MEM.foes[id];
    if (f) { f.readyTick = tick + RELOAD; f.shots++; }
    MEM.lastFoeFire = tick;
  }

  // New bullet ids reveal who fired during the previous step.
  function updateBullets(tick, bullets) {
    var seen = MEM.sawBullets, maxId = MEM.maxBullet, live = MEM.live, ids = {}, newFoe = false, i;
    for (var q = 0; q < live.length; q++) ids[live[q].id] = true;
    if (Array.isArray(bullets)) {
      for (i = 0; i < bullets.length; i++) {
        var b = bullets[i];
        if (!b) continue;
        var id = Number(b.id);
        if (!(id > maxId)) continue;
        maxId = id;
        if (!seen) continue;
        var ownerId = b.ownerId === undefined || b.ownerId === null ? '' : String(b.ownerId);
        if (ids[ownerId]) { foeFire(ownerId, tick); newFoe = true; } else MEM.lastFire = tick - 1;
      }
    }
    MEM.maxBullet = maxId;
    MEM.sawBullets = true;
    // Damaged without seeing a new bullet: a point-blank shot. The closest enemy must have fired.
    if (!newFoe && live.length && MEM.prevHp > MEM.hp) {
      var best = null, bd = 1e9;
      for (i = 0; i < live.length; i++) {
        var d = (live[i].x - MEM.x) * (live[i].x - MEM.x) + (live[i].y - MEM.y) * (live[i].y - MEM.y);
        if (d < bd) { bd = d; best = live[i]; }
      }
      if (best && bd < 70 * 70) foeFire(best.id, tick);
    }
  }

  function updateFoes(tick, enemies, consecutive) {
    var live = [], seen = {};
    if (Array.isArray(enemies)) {
      for (var i = 0; i < enemies.length; i++) {
        var e = enemies[i];
        if (!e) continue;
        var id = String(e.id);
        var f = MEM.foes[id];
        if (!f) {
          f = MEM.foes[id] = { id: id, hist: [], s: 0, w: 0, readyTick: -1e9, shots: 0, resolved: 0, wt: null, px: new Float64Array(2 * (HMAX + 4)) };   // px: predicted x at [2k], y at [2k+1] for step k
        }
        seen[id] = true;
        var x = num(e.x, 0), y = num(e.y, 0), a = num(e.angle, 0);
        f.hp = num(e.hp, 3); f.x = x; f.y = y; f.angle = a;
        var h = f.hist, last = h.length ? h[h.length - 1] : null;
        if (last && last[0] === tick) {
          last[1] = x; last[2] = y; last[3] = a;
        } else if (last && consecutive) {
          // The engine turns first and then moves along the new angle, so a displacement lies on the current angle.
          var pa = last[3], dx = x - last[1], dy = y - last[2], sp = SQ(dx * dx + dy * dy);
          if (sp > 2) f.s = dx * COS(a) + dy * SIN(a) >= 0 ? 1 : -1;
          else if (sp < 0.01) f.s = 0;
          var w = wrap(a - pa);
          f.w = f.seen ? 0.6 * w + 0.4 * f.w : w;
          if (f.seen) { f.avx = 0.7 * f.avx + 0.3 * dx; f.avy = 0.7 * f.avy + 0.3 * dy; }
          else { f.avx = dx; f.avy = dy; }
          h.push([tick, x, y, a]);
          if (h.length > 7) h.shift();
          // steadiness: net displacement over the remembered ticks relative to full-speed travel
          var h0 = h[0], span = tick - h0[0];
          f.j = span > 0 ? SQ((x - h0[1]) * (x - h0[1]) + (y - h0[2]) * (y - h0[2])) / (SPEED * span) : 1;
        } else {
          h.length = 0; h.push([tick, x, y, a]); f.s = 0; f.w = 0; f.avx = 0; f.avy = 0; f.j = 1; f.seen = false;
        }
        f.seen = true;
        live.push(f);
      }
    }
    for (var key in MEM.foes) if (!seen[key]) delete MEM.foes[key];
    MEM.live = live;
  }

  // Constant-turn-rate-and-speed prediction of a foe. mode: 0 continue, 1 reverse, 2 stop, 3 turn left, 4 turn right.
  function predictFoe(f, mode, T, out, off) {
    var h = f.hist, last = h[h.length - 1];
    var x = last[1], y = last[2], a = last[3], s = f.s, w = f.w, k, nx, ny;
    if (mode === 0) {
      // straight line at the exponentially averaged velocity: a jinking tank averages out to "stays about here"
      var vx = f.avx, vy = f.avy;
      for (k = 0; k <= T; k++) {
        out[off + k * 2] = x; out[off + k * 2 + 1] = y;
        if (k === T) break;
        nx = x + vx; ny = y + vy;
        if (circleFree(nx, ny, RAD)) { x = nx; y = ny; }
      }
      return;
    }
    if (mode === 2) s = -s || 1;
    else if (mode === 3) s = 0;
    else if (mode === 4) { w = -STEP; if (!s) s = 1; }
    else if (mode === 5) { w = STEP; if (!s) s = 1; }
    else { w = clamp(w, -STEP, STEP); }
    if (mode === 2 || mode === 3) w = 0;
    for (k = 0; k <= T; k++) {
      out[off + k * 2] = x; out[off + k * 2 + 1] = y;
      if (k === T) break;
      if (w) a = wrap(a + w);
      if (s) {
        nx = x + COS(a) * SPEED * s; ny = y + SIN(a) * SPEED * s;
        if (circleFree(nx, ny, RAD)) { x = nx; y = ny; }
      }
    }
  }

  function pickTarget() {
    var live = MEM.live, best = null, bs = 1e9;
    for (var i = 0; i < live.length; i++) {
      var f = live[i];
      var dx = f.x - MEM.x, dy = f.y - MEM.y;
      var sc = dx * dx + dy * dy + 3600 * (num(f.hp, 3) - 1);
      if (!segClear(MEM.x, MEM.y, f.x, f.y, BR)) sc += 9000;
      if (MEM.target === f) sc -= 2500;
      if (MEM.aimedId === f.id) sc -= 6000;
      if (sc < bs) { bs = sc; best = f; }
    }
    MEM.target = best;
    return best;
  }

  // ------------------------------------------------------------------------------------------------
  // Rollouts
  // ------------------------------------------------------------------------------------------------
  var RX = new Float64Array(HMAX + 4), RY = new Float64Array(HMAX + 4), RA = new Float64Array(HMAX + 4);
  var RM = { minC: 0, farPen: 0, ph: 0, blocked: 0, wall: 0, a1: 0, aK: 0, xK: 0, yK: 0, xE: 0, yE: 0 };

  function freeAt(x, y, k) {
    if (!circleFree(x, y, RAD)) return false;
    var live = MEM.live, r2 = 4 * RAD * RAD;
    for (var i = 0; i < live.length; i++) {
      var f = live[i], j = k < HMAX ? k : HMAX;
      var dx = f.px[j * 2] - x, dy = f.px[j * 2 + 1] - y;
      if (dx * dx + dy * dy < r2) return false;
    }
    return true;
  }

  // Rolls the tank out for `total` ticks: an optional pending action first, then the candidate's first action,
  // then a continuation that turns toward c.h (or keeps repeating the first action when c.h === null).
  function rollout(x, y, a, pre, c, total) {
    var minC = 1e9, farPen = 0, ph = 0, blocked = 0, wall = 0, k, i, wi = 0;
    var cost = MAP.cost, cols = MAP.cols, near = CFG.NEAR, safe = CFG.SAFE;
    RX[0] = x; RY[0] = y; RA[0] = a;
    var firstK = pre ? 2 : 1;
    for (k = 1; k <= total; k++) {
      var mv, td, ta;
      if (k < firstK) { mv = pre.mv; td = pre.td; ta = pre.ta; }
      else if (k === firstK || c.h === null) { mv = c.mv; td = c.td; ta = c.ta; }
      else {
        var hd = c.h;
        if (c.path && wi < PNW) {
          // navigation: head for the current waypoint and move on to the next one once it is reached
          var wx = PWPS[wi * 2], wy = PWPS[wi * 2 + 1], ax = wx - x, ay = wy - y;
          if (ax * ax + ay * ay < 144) { wi++; if (wi < PNW) { wx = PWPS[wi * 2]; wy = PWPS[wi * 2 + 1]; } }
          hd = wi < PNW ? AT2(wy - y, wx - x) + (c.mv < 0 ? PI : 0) : c.h;
        }
        var d = wrap(hd - a);
        if (ABS(d) < 1e-9) { td = 0; ta = 0; } else { td = d > 0 ? 1 : -1; ta = MN(1, ABS(d) / STEP); }
        mv = c.mv;
      }
      if (td) a = wrap(a + td * STEP * ta);
      if (mv) {
        var nx = x + COS(a) * SPEED * mv, ny = y + SIN(a) * SPEED * mv;
        if (freeAt(nx, ny, k)) { x = nx; y = ny; } else blocked++;
      }
      RX[k] = x; RY[k] = y; RA[k] = a;
      var cnt = NEARC[k];
      for (i = 0; i < cnt; i++) {
        var idx = NEARI[k * 64 + i];
        var cl = traceDist(idx, k, x, y) - HIT;
        if (TINFO[idx * 8] === 0) {
          // a bullet that arrives soon is a hard constraint; a distant one is a cost that planning can remove
          if (k <= near) { if (cl < minC) minC = cl; }
          else if (cl < safe) { var w = (total - k) / (total - near); farPen += (safe - cl) * w * w; }
        } else if (cl < CFG.PH_R) ph += TINFO[idx * 8 + 1] * DISC[k] * (1 - cl / CFG.PH_R);
      }
      wall += cost[FL(y / CELL) * cols + FL(x / CELL)];
    }
    RM.minC = minC; RM.farPen = farPen; RM.ph = ph; RM.blocked = blocked; RM.wall = wall;
    RM.a1 = RA[firstK]; RM.aK = RA[MN(total, 7)]; RM.xK = RX[MN(total, 10)]; RM.yK = RY[MN(total, 10)]; RM.xE = RX[total]; RM.yE = RY[total];
  }

  function toward(from, to) {
    var d = wrap(to - from);
    if (ABS(d) < 1e-9) return { td: 0, ta: 0 };
    return { td: d > 0 ? 1 : -1, ta: MN(1, ABS(d) / STEP) };
  }

  // ------------------------------------------------------------------------------------------------
  // Firing solutions
  // ------------------------------------------------------------------------------------------------
  var TT = 44;                                         // ticks traced for a candidate shot
  var HYP = new Float64Array(6 * (TT + 4) * 2);
  var HOFF = (TT + 4) * 2;
  var SOL = { ang: 0, P: 0, t: 0, bank: 0 };
  var WBUF = new Float64Array(6), PR = { P: 0, t: 0 };

  // Prior weights of the five motion hypotheses. A moving tank best dodges by reversing; a tank that reverses
  // along the shooter's line stays on it, which the trajectory evaluation accounts for.
  // Prior weights of the six motion hypotheses for a shot that arrives after tArr ticks. R measures whether the
  // target can react at all; "juke" marks a tank that alternates direction (its averaged velocity is near zero, so
  // it is best engaged where it stands). A steadily moving tank best dodges by reversing, but a tank that reverses
  // along the shooter's line stays on it, which the trajectory evaluation accounts for.
  // Prior weights of the six motion hypotheses for a shot that arrives after tArr ticks. Short flights cannot be
  // answered, so the target simply continues; longer flights let it pick any escape, so the prior spreads out and
  // P(hit) becomes "the share of the reachable escapes covered by the shot". Weights then learn from how the
  // opponent actually answered our earlier shots (see trackShot).
  var PRIOR_N = [0.1, 0.8, 0.05, 0, 0.025, 0.025], PRIOR_U = [0.17, 0.17, 0.17, 0.17, 0.16, 0.16];
  function hypWeights(f, W, tArr) {
    var R = clamp((tArr - 1.5) / 2.5, 0, 1), i, sum = 0;
    if (f.hist.length < 2) { for (i = 0; i < 6; i++) W[i] = i === 0 ? 1 : 0; return; }
    if (f.s === 0) {
      // standing: continue and stop are the same point; the alternatives are starting to move
      W[0] = (1 - R) * 0.9 + R * 0.5; W[1] = 0; W[2] = R * 0.25; W[3] = 0; W[4] = R * 0.125; W[5] = R * 0.125;
      if (f.wt && f.resolved > 0) { var lam = f.resolved / (f.resolved + 1.5); for (i = 0; i < 6; i++) W[i] = (1 - lam) * W[i] + lam * (R * f.wt[i] + (1 - R) * PRIOR_N[i]); }
      return;
    }
    for (i = 0; i < 6; i++) W[i] = (1 - R) * PRIOR_N[i] + R * PRIOR_U[i];
    if (f.wt && f.resolved > 0) {
      var l2 = f.resolved / (f.resolved + 1.5);
      for (i = 0; i < 6; i++) W[i] = (1 - l2) * W[i] + l2 * (R * f.wt[i] + (1 - R) * PRIOR_N[i]);
    }
    if (f.w < -STEP + 1e-3 && R < 0.5) { W[1] += W[4]; W[4] = 0; }
    else if (f.w > STEP - 1e-3 && R < 0.5) { W[1] += W[5]; W[5] = 0; }
  }

  // Follows one of our shots: records where the target really went and, once the shot is resolved, shifts the
  // target's hypothesis weights toward the manoeuvre it used.
  function trackShot(tick, consecutive) {
    var sh = MEM.shot;
    if (!sh || sh.resolved) return;
    var f = MEM.foes[sh.foeId], j = tick - sh.t0, i, k, n = 0;
    if (!f || !consecutive || j > 23 || f.hp < sh.hp0) { learnDodge(sh, f, j); MEM.shot = null; return; }
    if (j >= 1 && j <= sh.jEnd) {
      var last = f.hist[f.hist.length - 1];
      sh.act[j * 2] = last[1]; sh.act[j * 2 + 1] = last[2];
      sh.got |= 1 << j;
    }
    if (j >= sh.jEnd) { learnDodge(sh, f, j); MEM.shot = null; }
  }

  function learnDodge(sh, f, j) {
    if (!f || !sh.foeAlive) return;
    var lo = MX(1, sh.jArr - 4), hi = MN(MN(j, sh.jEnd), 23), d = [0, 0, 0, 0, 0, 0], h, k, n = 0, best = 1e9;
    for (k = lo; k <= hi; k++) if (sh.got & (1 << k)) n++;
    if (n < 3) return;
    for (h = 0; h < 6; h++) {
      var sum = 0;
      for (k = lo; k <= hi; k++) {
        if (!(sh.got & (1 << k))) continue;
        var dx = sh.hyp[(h * 24 + k) * 2] - sh.act[k * 2], dy = sh.hyp[(h * 24 + k) * 2 + 1] - sh.act[k * 2 + 1];
        sum += SQ(dx * dx + dy * dy);
      }
      d[h] = sum / n;
      if (d[h] < best) best = d[h];
    }
    if (!f.wt) { f.wt = [1 / 6, 1 / 6, 1 / 6, 1 / 6, 1 / 6, 1 / 6]; }
    var tot = 0;
    for (h = 0; h < 6; h++) { f.wt[h] *= Math.exp(-(d[h] - best) / 8); tot += f.wt[h]; }
    for (h = 0; h < 6; h++) f.wt[h] /= tot;
    f.resolved = (f.resolved || 0) + 1;
  }

  function fillHyp(f, T) {
    for (var h = 0; h < 6; h++) predictFoe(f, h, T, HYP, h * HOFF);
  }

  // Weighted hit probability of the traced shot (in SLOT) against the hypotheses, and its first hit tick.
  function shotProb(n, lat, W, out) {
    var P = 0, tHit = 0, h, k, off, j;
    for (h = 0; h < 6; h++) {
      if (W[h] <= 0) continue;
      off = h * HOFF;
      for (k = 1; k <= n; k++) {
        j = lat + k - 1;
        if (traceDist(SLOT, k, HYP[off + j * 2], HYP[off + j * 2 + 1]) <= HIT - CFG.HIT_MARGIN) {
          P += W[h];
          if (!tHit || k < tHit) tHit = k;
          break;
        }
      }
    }
    out.P = P; out.t = tHit;
  }

  function reliability(t) { return MN(1, 14 / (t + 4)); }

  // Value of pointing the barrel: full inside the hit angle, fading to zero 25 degrees beyond it.
  function aimVal(off, hitAng) { return clamp(1 - (off - hitAng) / 0.436, 0, 1); }

  // Direct intercept direction for hypothesis h from (mx, my); null when a wall blocks the line.
  function interceptAngle(h, mx, my, lat) {
    var off = h * HOFF, j = 1;
    for (var it = 0; it < 6; it++) {
      var ax = HYP[off + j * 2], ay = HYP[off + j * 2 + 1];
      var d = SQ((ax - mx) * (ax - mx) + (ay - my) * (ay - my));
      var nj = MN(TT - lat, MX(1, FL(d / BSPD + 0.5)));
      if (nj === j) break;
      j = nj;
    }
    var px = HYP[off + j * 2], py = HYP[off + j * 2 + 1];
    if (!segClear(mx, my, px, py, BR)) return null;
    return AT2(py - my, px - mx);
  }

  // Evaluates one candidate direction: traces the shot and returns the weighted, reliability-discounted probability.
  function evalAngle(ang, mx, my, lat, W, out, ticks) {
    if (mx < BR || my < BR || mx > MAP.w - BR || my > MAP.h - BR) return 0;
    if (!segClear(mx - COS(ang) * MUZZLE, my - SIN(ang) * MUZZLE, mx, my, BR)) return 0;
    var n = trace(mx, my, COS(ang) * BULLET_SPEED, SIN(ang) * BULLET_SPEED, ticks, SLOT, -1e9, -1e9);
    shotProb(n, lat, W, out);
    return out.P * reliability(out.t);
  }

  // Ricochet solutions: mirror the intercept point across every wall face and keep geometrically valid paths.
  function bankAngles(mx, my, lat) {
    var m = MAP, res = [], seen = {};
    for (var h = 0; h < 6; h++) {
      if (WBUF[h] <= 0.03) continue;
      var off = h * HOFF, i, fc;
      for (i = 0; i < m.n; i++) {
        for (fc = 0; fc < 4; fc++) {
          var vert = fc < 2;
          var line = fc === 0 ? m.ox[i] - BR : fc === 1 ? m.ox[i] + m.ow[i] + BR : fc === 2 ? m.oy[i] - BR : m.oy[i] + m.oh[i] + BR;
          var j = MN(TT - lat, 20), ax = HYP[off + j * 2], ay = HYP[off + j * 2 + 1];
          if (vert ? (line - mx) * (line - ax) > 0 : (line - my) * (line - ay) > 0) continue;   // the wall is not between us
          var ok = false, bx = 0, by = 0, ang = 0, ux = 0, uy = 0, it;
          for (it = 0; it < 3; it++) {
            var den = vert ? 2 * line - ax - mx : 2 * line - ay - my;
            if (ABS(den) < 1e-9) break;
            var tt = (line - (vert ? mx : my)) / den;
            if (!(tt > 0 && tt < 1)) break;
            bx = vert ? line : mx + (ax - mx) * tt;
            by = vert ? my + (ay - my) * tt : line;
            if (vert ? (by < m.oy[i] - BR || by > m.oy[i] + m.oh[i] + BR) : (bx < m.ox[i] - BR || bx > m.ox[i] + m.ow[i] + BR)) break;
            ang = vert ? AT2(ay - my, 2 * line - ax - mx) : AT2(2 * line - ay - my, ax - mx);
            ux = COS(ang); uy = SIN(ang);
            var len = SQ((bx - mx) * (bx - mx) + (by - my) * (by - my)) + SQ((ax - bx) * (ax - bx) + (ay - by) * (ay - by));
            var jn = MN(TT - lat, MX(1, FL(len / BSPD + 0.5)));
            if (jn === j) { ok = true; break; }
            j = jn; ax = HYP[off + j * 2]; ay = HYP[off + j * 2 + 1];
          }
          if (!ok) continue;
          var d1 = SQ((bx - mx) * (bx - mx) + (by - my) * (by - my));
          var d2 = SQ((ax - bx) * (ax - bx) + (ay - by) * (ay - by));
          // both legs clear of other walls (stop just short of the bounce surface)
          if (d1 < MUZZLE + 1 || d2 < 1) continue;
          if (!segClear(mx, my, bx - ux, by - uy, BR)) continue;
          if (!segClear(bx + (ax - bx) / d2, by + (ay - by) / d2, ax, ay, BR)) continue;
          var key = FL(ang * 300);
          if (seen[key]) continue;
          seen[key] = 1;
          res.push(ang);
        }
      }
    }
    return res;
  }

  // Best firing direction for foe f from the muzzle (mx, my). Fills SOL.
  function solveFire(f, mx, my, lat, D) {
    fillHyp(f, TT + lat + 1);
    var tArr = FL(D / BSPD + 0.5);
    hypWeights(f, WBUF, tArr);
    SOL.P = 0; SOL.ang = AT2(f.y - my, f.x - mx); SOL.t = 0; SOL.bank = 0;
    var dirs = [], cands = [], ticks = MN(TT, tArr + 8), h, i, a;
    for (h = 0; h < 6; h++) {
      if (WBUF[h] <= 0.03) continue;
      a = interceptAngle(h, mx, my, lat);
      if (a === null) continue;
      dirs.push(a);
    }
    if (dirs.length) {
      dirs.sort(function (p, q) { return p - q; });
      cands.push(dirs[0]);
      for (i = 1; i < dirs.length; i++) {
        if (dirs[i] - dirs[i - 1] > 0.004) cands.push((dirs[i - 1] + dirs[i]) / 2);
        cands.push(dirs[i]);
      }
      var spread = 0.6 * AT2(HIT, MX(30, D));
      cands.push(dirs[0] - spread); cands.push(dirs[0] + spread);
      cands.push(dirs[dirs.length - 1] - spread); cands.push(dirs[dirs.length - 1] + spread);
      var best = 0, bestP = 0, bestT = 0, P;
      for (i = 0; i < cands.length; i++) {
        P = evalAngle(cands[i], mx, my, lat, WBUF, PR, ticks);
        if (P > bestP + 1e-9) { bestP = P; best = cands[i]; bestT = PR.t; }
      }
      for (i = -1; i <= 1; i += 2) {
        P = evalAngle(best + i * spread * 0.3, mx, my, lat, WBUF, PR, ticks);
        if (P > bestP + 1e-9) { bestP = P; best = best + i * spread * 0.3; bestT = PR.t; }
      }
      if (bestP > 0) { SOL.ang = best; SOL.P = bestP; SOL.t = bestT; return SOL; }
    }
    if (D < 420) {
      var list = bankAngles(mx, my, lat), bb = 0, bP = 0, bT = 0;
      for (i = 0; i < list.length; i++) {
        P = evalAngle(list[i], mx, my, lat, WBUF, PR, MN(TT, tArr + 14));
        if (P > bP + 1e-9) { bP = P; bb = list[i]; bT = PR.t; }
      }
      if (bP >= CFG.P_TH_BANK) { SOL.ang = bb; SOL.P = bP; SOL.t = bT; SOL.bank = 1; return SOL; }
    }
    SOL.P = 0;
    return SOL;
  }

  // True when the engine would refuse to fire: muzzle inside a wall or outside the arena.
  function muzzleBlocked(x, y, a) {
    var mx = x + COS(a) * MUZZLE, my = y + SIN(a) * MUZZLE;
    if (mx < BR || my < BR || mx > MAP.w - BR || my > MAP.h - BR) return true;
    return !segClear(x, y, mx, my, BR);
  }

  // True when a bullet fired now would not come back onto the tank's planned path (plus a short stay at its
  // end). Only the returning leg counts: a bullet starts 20 units from the tank and leaves from there.
  function shotSelfSafe(mx, my, ang, lat, total, ox, oy) {
    var n = trace(mx, my, COS(ang) * BULLET_SPEED, SIN(ang) * BULLET_SPEED, 90, SLOT2, mx, my);
    var lim = HIT + CFG.SELF_R, k, j, px, py, left = false;
    for (k = 1; k <= n; k++) {
      j = lat + k;
      if (j > total + 12) break;
      if (!left) { if (traceDist(SLOT2, k, ox, oy) > 34) left = true; continue; }
      px = j <= total ? RX[j] : RX[total]; py = j <= total ? RY[j] : RY[total];
      if (traceDist(SLOT2, k, px, py) < lim) return false;
    }
    return true;
  }

  // Threat bookkeeping. Every real or phantom bullet gets a slot in TBUF/TINFO and is listed for each tick at
  // which it passes within reach of the tank (3 units of travel per tick plus margin), so a rollout only
  // consults the threats that can actually touch it.
  var TN = 0;

  function addNear(idx, n, mx, my) {
    for (var k = 1; k <= n; k++) {
      var o = idx * HMAX * 9 + k * 9;
      var dx = (TBUF[o] + TBUF[o + 2]) * 0.5 - mx, dy = (TBUF[o + 1] + TBUF[o + 3]) * 0.5 - my;
      var r = SPEED * k + 50;
      if (dx * dx + dy * dy > r * r) continue;
      var c = NEARC[k];
      if (c < 64) { NEARI[k * 64 + c] = idx; NEARC[k] = c + 1; }
    }
  }

  function addThreat(kind, weight, x, y, vx, vy, maxTicks, sx, sy) {
    var idx = TN++, n = trace(x, y, vx, vy, maxTicks, idx, sx, sy), o = idx * 8;
    TINFO[o] = kind; TINFO[o + 1] = weight; TINFO[o + 2] = vx; TINFO[o + 3] = vy; TINFO[o + 4] = n;
    addNear(idx, n, sx, sy);
  }

  // How dangerous an enemy barrel is for us: 1 when its bullet would pass right through where we stay or where we
  // are heading, 0.55 when near, 0 otherwise.
  function phantomSharpness(mx, my, fa, H, sx, sy) {
    var idx = TN, n = trace(mx, my, COS(fa) * BULLET_SPEED, SIN(fa) * BULLET_SPEED, MN(H, 16), idx, sx, sy);
    var best = 1e9;
    for (var k = 1; k <= n; k++) {
      var d = traceDist(idx, k, sx + MEM.mvx * k, sy + MEM.mvy * k) - HIT;
      if (d < best) best = d;
      d = traceDist(idx, k, sx, sy) - HIT;
      if (d < best) best = d;
    }
    if (best <= -8) return 1;
    if (best <= 12) return 0.55;
    return 0;
  }

  // Direction of motion of the earliest real threat that would pass near the tank if it stayed still.
  var THREATENED = false;

  function urgentThreat(H, sx, sy) {
    THREATENED = false;
    for (var k = 1; k <= H; k++) {
      var c = NEARC[k];
      for (var i = 0; i < c; i++) {
        var idx = NEARI[k * 64 + i];
        if (TINFO[idx * 8] !== 0) continue;
        var cl = traceDist(idx, k, sx, sy) - HIT;
        if (cl < CFG.THREAT_R) THREATENED = true;
        if (cl < CFG.SAFE + 12) return AT2(TINFO[idx * 8 + 3], TINFO[idx * 8 + 2]);
      }
    }
    return null;
  }

  // Ticks until the earliest bullet of any enemy could reach us, counting its reload and the turn it still needs
  // to point its barrel at us. Large values mean it is safe to turn in and fire.
  function minExposure(tick, lat) {
    var best = 1e9, live = MEM.live;
    for (var i = 0; i < live.length; i++) {
      var f = live[i], dx = MEM.x - f.x, dy = MEM.y - f.y, D = SQ(dx * dx + dy * dy);
      if (D > 420) continue;
      var tReady = MX(0, f.readyTick - (tick + lat));
      var tAim = MX(0, ABS(wrap(AT2(dy, dx) - f.angle)) - CFG.AIMED) / STEP;
      var e = MX(tReady, tAim) + D / BSPD;
      if (!segClear(f.x, f.y, MEM.x, MEM.y, BR)) e += 8;
      if (e < best) best = e;
    }
    return best;
  }

  // ------------------------------------------------------------------------------------------------
  // Navigation
  // ------------------------------------------------------------------------------------------------
  function computeGoal(tgt, rp) {
    var tx = tgt.px[0], ty = tgt.px[1], sx = MEM.x, sy = MEM.y;
    var dx = tx - sx, dy = ty - sy, D = SQ(dx * dx + dy * dy) || 1;
    var los = segClear(sx, sy, tx, ty, BR);
    if (D >= rp * 0.75 && D <= rp * 1.2 && los) return null;
    var gx, gy;
    if (los) { gx = tx - dx / D * rp; gy = ty - dy / D * rp; }
    else {
      var best = 1e18, found = false;
      for (var i = 0; i < 24; i++) {
        var a = i * TAU / 24, cx = tx + COS(a) * rp, cy = ty + SIN(a) * rp;
        if (!circleFree(cx, cy, RAD + 6) || !segClear(cx, cy, tx, ty, BR)) continue;
        var dd = (cx - sx) * (cx - sx) + (cy - sy) * (cy - sy) + i;
        if (dd < best) { best = dd; gx = cx; gy = cy; found = true; }
      }
      if (!found) { gx = tx - dx / D * rp; gy = ty - dy / D * rp; }
    }
    gx = clamp(gx, RAD + 30, MAP.w - RAD - 30); gy = clamp(gy, RAD + 30, MAP.h - RAD - 30);
    if (!circleFree(gx, gy, RAD + 6)) {
      var c = nearestFree(cellAt(gx, gy));
      if (c >= 0) { gx = (c % MAP.cols + 0.5) * CELL; gy = (FL(c / MAP.cols) + 0.5) * CELL; }
    }
    return { x: gx, y: gy };
  }

  // Waypoint to steer toward for goal g: the goal itself when reachable in a straight line, else along an A* path.
  function waypoint(g, tick, sx, sy) {
    MEM.nw = 0;
    if (segClear(sx, sy, g.x, g.y, RAD + 6)) { MEM.path = null; return g; }
    var key = FL(g.x / 40) + ',' + FL(g.y / 40);
    if (!MEM.path || MEM.pathTick < tick - 12 || key !== MEM.goalKey) {
      MEM.path = astar(cellAt(sx, sy), cellAt(g.x, g.y));
      MEM.pathTick = tick; MEM.goalKey = key;
    }
    var p = MEM.path, cols = MAP.cols;
    if (!p || p.length < 2) return g;
    // string pulling: from the tank, jump to the farthest path cell reachable in a straight line, repeat
    var n = p.length, cx = sx, cy = sy, start = 0, guard = 0, first = null;
    while (start < n && guard++ < 10) {
      var far = -1, i, px, py;
      for (i = n - 1; i > start; i--) {
        px = i === n - 1 ? g.x : (p[i] % cols + 0.5) * CELL;
        py = i === n - 1 ? g.y : (FL(p[i] / cols) + 0.5) * CELL;
        if (segClear(cx, cy, px, py, RAD + 5)) { far = i; break; }
      }
      if (far < 0) far = start;
      var fx = far === n - 1 ? g.x : (p[far] % cols + 0.5) * CELL, fy = far === n - 1 ? g.y : (FL(p[far] / cols) + 0.5) * CELL;
      if (!first) first = { x: fx, y: fy };
      else if (MEM.nw < 60) { MEM.wps[MEM.nw * 2] = fx; MEM.wps[MEM.nw * 2 + 1] = fy; MEM.nw++; }
      if (far === n - 1) break;
      cx = fx; cy = fy; start = far + 1;
    }
    return first || g;
  }

  // ------------------------------------------------------------------------------------------------
  // Main decision
  // ------------------------------------------------------------------------------------------------

  function think(obs) {
    var tick = num(obs.tick, 0), self = obs.self || {};
    var sx = num(self.x, 0), sy = num(self.y, 0), sa = num(self.angle, 0), hp = num(self.hp, 3), cd = num(self.cooldown, 0);
    setMap(obs.map);
    if (!(sx > 0 && sy > 0)) return { mv: 0, td: 0, ta: 0, fire: false };
    var gap = MEM ? tick - MEM.tick : 1e9;
    var consecutive = gap === 1;
    if (!MEM || gap <= 0 || gap > 90 || hp > MEM.hp || (consecutive && SQ((sx - MEM.x) * (sx - MEM.x) + (sy - MEM.y) * (sy - MEM.y)) > SPEED * SPEED + 9)) {
      resetMemory(tick, sx, sy, sa, hp);
      consecutive = false;
    }

    // ---- decision latency: which of the last two returned actions did the engine apply? ----
    var p1 = MEM.pending, p0 = MEM.prevPending, i, k;
    if (consecutive) {
      if (p1) {
        var da = wrap(sa - MEM.angle);
        var e1 = p1.td * STEP * p1.ta, e0 = p0 ? p0.td * STEP * p0.ta : 0;
        if (ABS(e1) > 1e-3) {
          if (ABS(da - e1) < 1e-6) { MEM.lat = 0; MEM.latKnown = true; }
          else if (p0 && ABS(e0) > 1e-3 && ABS(da - e0) < 1e-6) { MEM.lat = 1; MEM.latKnown = true; }
          else MEM.latKnown = false;
        }
        if (p1.mv && SQ((sx - MEM.x) * (sx - MEM.x) + (sy - MEM.y) * (sy - MEM.y)) < 0.25) {
          if (++MEM.stuck >= 3) { MEM.unstickUntil = tick + 10; MEM.stuck = 0; }
        } else MEM.stuck = 0;
      }
      MEM.mvx = sx - MEM.px; MEM.mvy = sy - MEM.py;
    }
    MEM.px = sx; MEM.py = sy;
    MEM.prevHp = MEM.hp;
    MEM.tick = tick; MEM.x = sx; MEM.y = sy; MEM.angle = sa; MEM.hp = hp;
    var lat = MEM.lat;

    // ---- world update ----
    updateFoes(tick, obs.enemies, consecutive);
    updateBullets(tick, obs.bullets);
    trackShot(tick, consecutive);
    var live = MEM.live, H = CFG.H;
    if (!live.length) return { mv: 0, td: 0, ta: 0, fire: false };
    for (i = 0; i < live.length; i++) predictFoe(live[i], 1, H + 2, live[i].px, 0);

    // ---- threats: real bullets and phantom bullets along enemy barrels ----
    TN = 0;
    for (k = 0; k <= H + 1; k++) NEARC[k] = 0;
    var bullets = Array.isArray(obs.bullets) ? obs.bullets : [];
    for (i = 0; i < bullets.length && TN < SLOT2; i++) {
      var b = bullets[i];
      if (!b) continue;
      var bx = num(b.x, 0), by = num(b.y, 0), vx = num(b.vx, 0), vy = num(b.vy, 0);
      var ddx = bx - sx, ddy = by - sy;
      if (ddx * ddx + ddy * ddy > (13 * H + 45) * (13 * H + 45)) continue;
      if (vx * vx + vy * vy < 1) continue;
      addThreat(0, 1, bx, by, vx, vy, H, sx, sy);
    }
    var aimedId = null, aimedDist = 1e18;
    for (i = 0; i < live.length && TN < SLOT2; i++) {
      var f = live[i];
      if (tick + lat < f.readyTick) continue;
      var fx = f.x, fy = f.y, fa = f.angle;
      var fd = SQ((fx - sx) * (fx - sx) + (fy - sy) * (fy - sy));
      if (fd > 520 * 520 || muzzleBlocked(fx, fy, fa)) continue;
      var pmx = fx + COS(fa) * MUZZLE, pmy = fy + SIN(fa) * MUZZLE;
      var sharp = phantomSharpness(pmx, pmy, fa, H, sx, sy);
      if (sharp > 0) {
        // close by, a loaded gun pointed at us is as good as a bullet already in the air
        var hard = fd < CFG.CLOSE_R * CFG.CLOSE_R;
        addThreat(hard ? 0 : 1, sharp, pmx, pmy, COS(fa) * BULLET_SPEED, SIN(fa) * BULLET_SPEED, H, sx, sy);
        if (sharp >= 0.9 && fd < aimedDist) { aimedId = f.id; aimedDist = fd; }
      }
    }
    MEM.aimedId = aimedId;
    var tgt = pickTarget();

    // ---- preferred range and firing threshold ----
    var rp = CFG.R_PREF, pTh = CFG.P_TH, maxFoeHp = 0;
    for (i = 0; i < live.length; i++) if (live[i].hp > maxFoeHp) maxFoeHp = live[i].hp;
    var dTx = tgt.x - sx, dTy = tgt.y - sy, dNow = SQ(dTx * dTx + dTy * dTy);
    if (hp > maxFoeHp) rp = MN(rp, CFG.R_PRESS);                    // ahead on health: press
    if (hp <= 1 && hp < maxFoeHp) rp = MX(rp, 140);                 // fragile and behind: keep away
    // a target that is charging keeps the range it wants once it is close: back off early instead
    if (-(tgt.avx * dTx + tgt.avy * dTy) / MX(1, dNow) > CFG.KITE_V) rp = MX(rp, CFG.R_KITE);
    var timeLeft = MAX_TICKS - tick;
    if (timeLeft < 450 && hp > maxFoeHp) { rp = MX(rp, 150); pTh += 0.1; }
    else if (timeLeft < 450 && hp <= maxFoeHp) { pTh = MX(0.2, pTh - 0.12); }

    // ---- firing solution for the target ----
    var usePre = lat === 1 && !!p1;
    var aStart = usePre ? wrap(sa + p1.td * STEP * p1.ta) : sa;
    var mzX = sx + COS(aStart) * MUZZLE, mzY = sy + SIN(aStart) * MUZZLE;
    solveFire(tgt, mzX, mzY, lat, dNow);
    var aimAng = SOL.P > 0 ? SOL.ang : AT2(dTy, dTx);
    var solQ = SOL.P * reliability(SOL.t);
    // the gun is idle most of the time, so a mediocre shot costs almost nothing: the longer it has stayed idle,
    // the lower the probability we insist on
    pTh *= 1 - CFG.P_TH_IDLE * clamp((tick - MEM.lastFire) / 40, 0, 1);

    // ---- stance: turn in only while no enemy bullet can reach us in time and a shot is plausible ----
    var exp = minExposure(tick, lat);
    var reloadT = MX(0, tgt.readyTick - (tick + lat));            // ticks until the target can fire again
    var patience = tick - MEM.lastFoeFire > CFG.PATIENCE;
    var fired = MEM.lastFire >= tick - 1;
    if (MEM.stance === 1) {
      if (fired || reloadT <= CFG.LEAVE_RELOAD || exp < CFG.LEAVE_EXP) MEM.stance = 0;
    } else if ((reloadT >= CFG.ENTER_RELOAD && exp >= CFG.LEAVE_EXP) || (patience && exp >= CFG.FORCE_EXP)) {
      if (MEM.stanceTick < tick - 1 || reloadT >= 14) { MEM.stance = 1; MEM.stanceTick = tick; }
    }
    var attack = MEM.stance === 1;

    // ---- navigation ----
    var goal = computeGoal(tgt, rp), wp = null;
    if (goal) {
      wp = waypoint(goal, tick, sx, sy);
      PNW = MEM.nw;
      for (k = 0; k < PNW * 2; k++) PWPS[k] = MEM.wps[k];
    } else PNW = 0;
    // oscillating in place while a goal exists: commit to the navigation path for a while
    if (consecutive) { MEM.ring[(tick % 16) * 2] = sx; MEM.ring[(tick % 16) * 2 + 1] = sy; }
    var ri = (((tick - 12) % 16) + 16) % 16;
    var net12 = SQ((sx - MEM.ring[ri * 2]) * (sx - MEM.ring[ri * 2]) + (sy - MEM.ring[ri * 2 + 1]) * (sy - MEM.ring[ri * 2 + 1]));
    if (goal && consecutive && tick - MEM.tick0 > 16 && tick - MEM.lastCommit > 24 && net12 < 12) { MEM.commitUntil = tick + 16; MEM.lastCommit = tick; }
    var commit = tick < MEM.commitUntil;
    var goalAng = wp ? AT2(wp.y - sy, wp.x - sx) : null;
    var bearing = AT2(dTy, dTx);
    var threatAng = urgentThreat(H, sx, sy);

    // ---- weights for this tick ----
    var cdTicks = MX(0, cd - (1 + lat) * DT - 1e-6) / DT;
    var readyNow = cd <= (1 + lat) * DT + 1e-6;
    var far = dNow > rp * 1.6;
    // pointing at a firing solution is worth about as much as making progress, less so when an enemy could reach
    // us before we could turn off its line again
    var aimQ = readyNow ? (solQ >= 0.25 ? 1 : 0.5) : cdTicks <= 6 ? 0.7 : 0.3;
    var aimW = commit ? 0 : CFG.W_AIM * aimQ * clamp((exp - 10) / 8, 0.1, 1) * (attack ? 1.2 : 1);
    var latW = commit || attack ? 0 : far ? CFG.W_LAT * 0.35 : CFG.W_LAT;
    var jitW = (!attack && aimedId && !far) ? CFG.W_JIT : 0;
    var goalW = commit ? CFG.COMMIT : far ? CFG.W_GOAL * 1.6 : CFG.W_GOAL;
    var jitSign = FL(tick / CFG.JIT_PERIOD) % 2 === 0 ? 1 : -1;
    var unstick = tick < MEM.unstickUntil;
    var goalScale = unstick ? 0.3 : 1;
    var K = 10, last = MEM.lastAct;
    var safeW = THREATENED ? CFG.W_SAFE_TH : CFG.W_SAFE, hystW = THREATENED ? CFG.W_HYST_TH : CFG.W_HYST;
    var bothVar = !MEM.latKnown || THREATENED;      // unknown latency: evaluate both application orders

    // ---- candidate manoeuvres ----
    var cands = [];
    function mk(tag, fam, mv, td, ta, h) {
      for (var j = 0; j < cands.length; j++) { var c = cands[j]; if (c.mv === mv && c.td === td && c.h === h && ABS(c.ta - ta) < 1e-6) return; }
      cands.push({ tag: tag, fam: fam, mv: mv, td: td, ta: ta, h: h, path: false, sc: -1e9 });
    }
    // axial family: hull toward the firing direction, moving along the line
    var tA = toward(aStart, aimAng), err = dNow - rp, radial;
    if (ABS(err) > rp * 0.15) radial = err > 0 ? 1 : -1; else radial = jitSign;
    mk('aimR', 0, radial, tA.td, tA.ta, aimAng);
    mk('aimF', 0, 1, tA.td, tA.ta, aimAng); mk('aimB', 0, -1, tA.td, tA.ta, aimAng);
    if (goalAng !== null) {
      var tG = toward(aStart, goalAng), tH = toward(aStart, goalAng + PI);
      cands.push({ tag: 'goalF', fam: 3, mv: 1, td: tG.td, ta: tG.ta, h: goalAng, path: PNW > 0, sc: -1e9 });
      cands.push({ tag: 'goalB', fam: 3, mv: -1, td: tH.td, ta: tH.ta, h: goalAng + PI, path: PNW > 0, sc: -1e9 });
    }
    // lateral family: velocity perpendicular to the target bearing, tilted to hold the preferred range
    var rc = clamp(err / (rp * 0.35), -1, 1);
    for (var side = -1; side <= 1; side += 2) {
      // angled stance: the narrowest hull angle whose reversal still clears an incoming bullet in flight time,
      // so the barrel stays close to the target and a snap shot costs only a few ticks
      var stA = Math.asin(clamp(28 / (6 * MX(2, dNow / BSPD - 1)), CFG.ST_MIN, CFG.ST_MAX));
      var vA = bearing + side * (stA + rc * 0.35);
      var tP = toward(aStart, vA), tN = toward(aStart, vA + PI);
      mk('strF', side, 1, tP.td, tP.ta, vA);
      mk('strB', side, -1, tN.td, tN.ta, vA + PI);
    }
    // evasive family relative to the most urgent real threat
    if (threatAng !== null) {
      for (var sd = -1; sd <= 1; sd += 2) {
        var hS = threatAng + sd * PI / 2, tS = toward(aStart, hS);
        mk('dodgeF', 4, 1, tS.td, tS.ta, hS); mk('dodgeB', 4, -1, tS.td, tS.ta, hS);
      }
      var hF = threatAng + PI, tF = toward(aStart, hF);
      mk('flee', 4, 1, tF.td, tF.ta, hF);
    }
    mk('hold', 4, 0, 0, 0, null);
    mk('fwd', 4, 1, 0, 0, null); mk('back', 4, -1, 0, 0, null);
    for (var mvI = -1; mvI <= 1; mvI += 2) for (var tdI = -1; tdI <= 1; tdI += 2) mk('arc', 4, mvI, tdI, 1, null);
    if (last) mk(last.tag, last.fam, last.mv, last.td, last.ta, last.h);

    // ---- evaluation ----
    var best = cands[0], bestSc = -1e18;
    var txK = tgt.px[K * 2], tyK = tgt.px[K * 2 + 1];
    var gd0 = wp ? SQ((wp.x - sx) * (wp.x - sx) + (wp.y - sy) * (wp.y - sy)) : 0;
    var sb = SIN(bearing), cb = COS(bearing);
    var hitAng = AT2(HIT - CFG.HIT_MARGIN, MX(40, dNow));   // barrel offset that still hits
    for (i = 0; i < cands.length; i++) {
      var c = cands[i];
      var minC0 = 1e9, far0 = 0, ph0 = 0, bl0 = 0, wa0 = 0, a10 = 0, aK0 = 0, xK0 = 0, yK0 = 0, xE0 = 0, yE0 = 0;
      var minC1 = 1e9, far1 = 0, ph1 = 0, bl1 = 0, wa1 = 0, a11 = 0, aK1 = 0, xK1 = 0, yK1 = 0, xE1 = 0, yE1 = 0;
      if (bothVar || lat === 0) {
        rollout(sx, sy, sa, null, c, H);
        minC0 = RM.minC; far0 = RM.farPen; ph0 = RM.ph; aK0 = RM.aK; bl0 = RM.blocked; wa0 = RM.wall; a10 = RM.a1; xK0 = RM.xK; yK0 = RM.yK; xE0 = RM.xE; yE0 = RM.yE;
      }
      if (p1 && (bothVar || lat === 1)) {
        rollout(sx, sy, sa, p1, c, H + 1);
        minC1 = RM.minC; far1 = RM.farPen; ph1 = RM.ph; aK1 = RM.aK; bl1 = RM.blocked; wa1 = RM.wall; a11 = RM.a1; xK1 = RM.xK; yK1 = RM.yK; xE1 = RM.xE; yE1 = RM.yE;
      }
      var safe = MN(minC0, minC1);
      var use1 = usePre && p1;
      var farP = use1 ? far1 : far0;
      var ph = use1 ? ph1 : ph0, bl = use1 ? bl1 : bl0, wa = use1 ? wa1 : wa0, a1 = use1 ? a11 : a10, aK = use1 ? aK1 : aK0, xK = use1 ? xK1 : xK0, yK = use1 ? yK1 : yK0, xE = use1 ? xE1 : xE0, yE = use1 ? yE1 : yE0;
      var sc = 0;
      if (safe < CFG.SAFE) sc -= (CFG.SAFE - safe) * CFG.W_HARD;
      sc -= farP * CFG.W_FAR;
      sc += MN(safe, 60) * safeW;
      sc -= ph * CFG.W_PH;
      sc -= bl * CFG.W_BLOCK;
      sc -= wa * CFG.W_WALL / H;
      if (commit) {
        // oscillating in place: only the navigation family has a purpose; safety still decides
        if (c.fam === 3) sc += CFG.COMMIT;
        if (wp) sc += (gd0 - SQ((xE - wp.x) * (xE - wp.x) + (yE - wp.y) * (yE - wp.y))) / (SPEED * H) * CFG.W_GOAL;
      } else {
        sc += (0.35 * aimVal(ABS(wrap(aimAng - a1)), hitAng) + 0.65 * aimVal(ABS(wrap(aimAng - aK)), hitAng)) * aimW * (SOL.P > 0 ? MN(1.5, solQ * 2 + 0.3) : 0.35);
        if ((c.fam === 1 || c.fam === -1) && !attack) sc += (1 - ABS(wrap(c.h - a1)) / PI) * CFG.W_STANCE;
        if (wp) {
          var prog = 0.6 * (gd0 - SQ((xK - wp.x) * (xK - wp.x) + (yK - wp.y) * (yK - wp.y))) / (SPEED * K) + 0.4 * (gd0 - SQ((xE - wp.x) * (xE - wp.x) + (yE - wp.y) * (yE - wp.y))) / (SPEED * H);
          sc += prog * goalW * goalScale;
        } else {
          var dK = SQ((xK - txK) * (xK - txK) + (yK - tyK) * (yK - tyK));
          if (dK > rp * 1.25) sc -= (dK - rp * 1.25) * CFG.W_RANGE;
          else if (dK < rp * 0.7) sc -= (rp * 0.7 - dK) * CFG.W_RANGE * 2;
        }
        var latd = ABS(-(xK - sx) * sb + (yK - sy) * cb);
        sc += MN(latd, 27) / 27 * latW;
        if (c.fam === jitSign) sc += jitW;
        for (var q = 0; q < live.length; q++) {
          var o2 = live[q];
          if (o2 === tgt) continue;
          var od = SQ((xK - o2.px[K * 2]) * (xK - o2.px[K * 2]) + (yK - o2.px[K * 2 + 1]) * (yK - o2.px[K * 2 + 1]));
          if (od < 130 * 130) sc -= (130 - SQ(od)) * 0.04;
        }
        if (unstick && last && c.mv === -last.mv && c.mv) sc += 6;
        // keep the heading: a new hull direction costs ticks of turning in place
        var lastH = last ? (last.h === null ? sa : last.h) : 0;
        if (last && c.tag === last.tag) sc += hystW;
        else if (last) sc += hystW * MX(0, 1 - ABS(wrap((c.h === null ? a1 : c.h) - lastH)) / (PI / 3));
      }
      c.sc = sc;
      if (sc > bestSc) { bestSc = sc; best = c; }
    }

    // ---- fire decision for the chosen manoeuvre ----
    var total = usePre ? H + 1 : H;
    rollout(sx, sy, sa, usePre ? p1 : null, best, total);
    var fk = 1 + lat;                                   // rollout step in which the returned action executes
    var fire = false, bestP = 0, fireFoe = tgt;
    var xf = RX[fk], yf = RY[fk], af = RA[fk];
    if (readyNow && !muzzleBlocked(xf, yf, af)) {
      var fmx = xf + COS(af) * MUZZLE, fmy = yf + SIN(af) * MUZZLE;
      var n = trace(fmx, fmy, COS(af) * BULLET_SPEED, SIN(af) * BULLET_SPEED, TT, SLOT, -1e9, -1e9);
      shotProb(n, lat, WBUF, PR);
      bestP = PR.P * reliability(PR.t);
      if (bestP >= pTh && (!SOL.bank || bestP >= CFG.P_TH_BANK)) {
        if (!shotSelfSafe(fmx, fmy, af, lat, total, xf, yf)) bestP = 0;
        fire = bestP > 0;
      }
      if (!fire) {
        // opportunistic shot at a different foe that happens to be in the barrel line
        for (var q2 = 0; q2 < live.length && !fire; q2++) {
          var o3 = live[q2];
          if (o3 === tgt) continue;
          var od3 = SQ((o3.x - xf) * (o3.x - xf) + (o3.y - yf) * (o3.y - yf));
          if (od3 > 520 * 520) continue;
          var W = [0, 0, 0, 0, 0, 0];
          fillHyp(o3, TT + lat + 1); hypWeights(o3, W, FL(SQ(od3) / BSPD + 0.5));
          shotProb(n, lat, W, PR);
          if (PR.P * reliability(PR.t) >= pTh && shotSelfSafe(fmx, fmy, af, lat, total, xf, yf)) { fire = true; fireFoe = o3; }
        }
      }
      if (fire) {
        // remember the shot so that the target's answer can be learned
        var jA = PR.t ? lat + PR.t - 1 : lat + FL(SQ((fireFoe.x - xf) * (fireFoe.x - xf) + (fireFoe.y - yf) * (fireFoe.y - yf)) / BSPD + 0.5);
        var jE = MN(22, jA + 4), rec = { foeId: fireFoe.id, foeAlive: true, t0: tick, jArr: jA, jEnd: jE, hp0: num(fireFoe.hp, 3), got: 0, resolved: false, hyp: new Float64Array(6 * 24 * 2), act: new Float64Array(24 * 2) };
        var src = fireFoe === tgt ? HYP : HYP;
        if (fireFoe !== tgt) { /* hypotheses of the opportunistic target are in HYP right now */ }
        for (var hh = 0; hh < 6; hh++) for (var jj = 0; jj <= jE; jj++) { rec.hyp[(hh * 24 + jj) * 2] = HYP[hh * HOFF + jj * 2]; rec.hyp[(hh * 24 + jj) * 2 + 1] = HYP[hh * HOFF + jj * 2 + 1]; }
        MEM.shot = rec;
      }
    }

    MEM.lastAct = { tag: best.tag, fam: best.fam, mv: best.mv, td: best.td, ta: best.ta, h: best.h };
    MEM.prevPending = p1;
    MEM.pending = { mv: best.mv, td: best.td, ta: best.ta, fire: fire };
    return { mv: best.mv, td: best.td, ta: best.ta, fire: fire };
  }

  function sanitize(a) {
    var mv = a && a.mv, td = a && a.td;
    var act = { move: mv === 1 ? 'forward' : mv === -1 ? 'backward' : 'stop', turn: td === 1 ? 'right' : td === -1 ? 'left' : 'none', fire: !!(a && a.fire === true) };
    if (td === 1 || td === -1) {
      var v = num(a.ta, 1);
      if (v < 0) v = 0; else if (v > 1) v = 1;
      act.turnAmount = v;
    }
    return act;
  }

  function decide(observation) {
    var a;
    try { a = think(observation); } catch (err) { return { move: 'stop', turn: 'none', fire: false }; }
    try { return sanitize(a); } catch (err) { return { move: 'stop', turn: 'none', fire: false }; }
  }

  globalThis.decide = decide;

  // Warm-up at load time: a few synthetic decisions compile the code paths inside the sandbox's load budget,
  // so the first real decisions stay well inside the per-decision limit even while other sandboxes start up.
  // The memory is discarded afterwards; the first real observation starts a fresh match.
  try {
    var warmMap = { width: 960, height: 640, obstacles: [{ x: 300, y: 200, width: 60, height: 20 }, { x: 600, y: 420, width: 20, height: 80 }] };
    var warmBullets = [];
    for (var wi = 0; wi < 4; wi++) {
      var wa = wi * 1.3;
      warmBullets.push({ id: 'warmup-bullet-' + wi, x: 380 + 40 * wi, y: 300 + 30 * wi, vx: 300 * Math.cos(wa), vy: 300 * Math.sin(wa), ownerId: wi % 2 ? 'warmup' : 'glm4' });
    }
    for (var wt = 0; wt < 4; wt++) {
      var wr = 90 + 14 * wt, we = wt % 3 === 2 ? 2 : 3;
      decide({ tick: wt, map: warmMap, self: { x: 420, y: 320, angle: 0.4 - wt * 0.06, hp: we, cooldown: wt % 4 === 3 ? 0.5 : 0 },
        enemies: [{ id: 'warmup', x: 420 + wr, y: 330 + 6 * wt, angle: 1.2 + wt * 0.1, hp: 3 },
          { id: 'warmup-2', x: 400 - wr * 0.6, y: 250 - 5 * wt, angle: -1 + wt * 0.05, hp: wt % 2 ? 3 : 1 }],
        bullets: wt % 2 ? warmBullets.slice(0, 2) : warmBullets });
    }
  } catch (err) { /* the warm-up is optional */ }
  MEM = null;
})();
