(function () {
'use strict';

  // GLM-4 tank algorithm for the tank algorithm arena.
  // Pure deterministic JavaScript: no randomness, no clock, no external APIs.
  //
  // Core ideas
  //  1. Exact physics. Bullet motion (walls inflated by the bullet radius, square corners, map bounds, several
  //     bounces per tick) and tank occupancy (walls, bounds, other tanks) are replicated from the engine rules,
  //     so predicted bullet positions match the engine tick by tick.
  //  2. Trajectory search. Each tick a family of manoeuvres is rolled out for a 24 tick horizon: arcs and
  //     straight runs in either gear, wide half-rate arcs, the remainder of last tick's plan, and (when every
  //     plain manoeuvre is grazed) braking, standing starts, mid-course reversals and a beam search over fine
  //     action sequences. A predicted hit is always expensive wherever it falls in the horizon; near misses
  //     less so. Loaded enemy barrels count as potential bullets, weighted by how far away the enemy is.
  //  3. Sweep map. Bullets never expire and ricochets settle into loops, so every bullet is also traced 72 ticks
  //     beyond the horizon and the traffic of those ticks is accumulated on a 20 pixel grid around the tank.
  //     A manoeuvre whose end position is about to be swept costs extra: the tank does not park on a line.
  //  4. Purpose among the safe manoeuvres, in a fixed order of priority. Nothing ordinary outweighs a
  //     predicted hit: the aim, navigation, zone and drift terms are bounded as a whole. Inside the ring of a
  //     loaded enemy that can reach us within about two seconds the push outward grows separately and crowds
  //     out aiming, because a shot from there cannot be dodged. Match statistics show that whatever the
  //     firing logic roughly one shot in nine hits somewhere in the end, so the gun fires as often as it is
  //     loaded and pointed at a firing solution.
  //  5. Firing uses several target-motion hypotheses (continue, reverse, stop, turn left, turn right) weighted by
  //     how the target answered earlier shots; ricochet solutions are used without line of sight. A shot is
  //     skipped when its bullet would come back at the tank. The threshold is low and sinks while the loaded
  //     gun stays idle.
  //  6. Both rulesets. In the strategy ruleset the control zone is held while no enemy can dispute it soon,
  //     otherwise it is covered from a standoff; a damaged tank fetches a repair pack it can reach first,
  //     because health ranks above damage. Control points rank after health and damage, so they are pursued
  //     mainly late in an even match. Without the strategy block in the observation none of this is active.
  //  7. The file keeps per-match memory but rebuilds it lazily, so Worker restarts, missed ticks and match resets
  //     are handled. Decision latency (0 tick in batch runs, 1 tick on the live page) is measured from the
  //     observed state and folded into both dodging and aiming. Hot loops use preallocated buffers.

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
    H: 24,             // planning horizon in ticks
    R_HIT: 14,         // risk of a predicted hit; it falls only slowly with the time left to avoid it
    GRAZE: 10,         // clearance below which a passing bullet counts as a near miss
    W_GRAZE: 0.06,     // weight of a near miss
    W_AIM: 6.0,        // value of pointing the barrel at a firing solution while the gun is ready
    AIM_EXP_OFF: 2,    // aiming weighs least while a bullet could reach us within this many ticks
    AIM_EXP_SPAN: 8,   // ... and recovers over this many ticks
    AIM_EXP_MIN: 0.7,  // ... up from this fraction
    AIM_NOW: 0.8,      // extra value when the barrel is on the solution exactly as the gun is ready
    NAV_APPROACH: 1.7, // set out toward the target when farther than this many standoffs
    W_PROG: 0.02,      // progress toward a navigation goal, per unit
    W_MOVE: 0.006,     // distance travelled over the horizon (capped)
    W_BLOCK: 0.08,     // per blocked move tick
    SO_DUEL: 150,      // preferred distance to the target with a single enemy
    SO_FFA: 185,       // preferred distance to the target with several enemies
    SO_OPEN: 140,      // preferred distance while the target is reloading or facing away
    SO_SAFE: 225,      // preferred distance when fragile or under fire from the side
    PURPOSE_CAP: 4.5,  // bound of the ordinary purpose terms: no predicted hit is ever traded for them
    RING_CAP: 12,      // bound of the push out of the rings of loaded enemies that have us in reach
    OUT_CAP: 2,        // bound of the drift back toward enemies standing beyond their rings
    EXPOSE_T: 20,      // an enemy is "exposed" when it can put a bullet into us within this many ticks
    RING_HP1: 1.15,    // wider rings while on the last health point
    R_EXP: 175,        // ring radius around an exposed enemy
    R_LOS: 150,        // ring radius around a loaded enemy in sight that first has to turn toward us
    R_HIDDEN: 95,      // ring radius around any other enemy
    W_DIST_EXP: 12,    // strength of the ring of an exposed enemy
    W_DIST_LOS: 4,     // strength of the ring of any other enemy
    OUT_EXP: 1,        // drift back from beyond a ring, relative to its radius
    OUT_LOS: 0.5,      // ... around enemies that cannot fire at us soon
    TAIL: 72,          // bullets are traced this many ticks beyond the planning horizon (loop periods are 64 to 96)
    TAIL_MAX: 6,       // bound of the cost of ending on a line that bullets will sweep after the horizon
    P_TH: 0.3,         // weighted hit probability needed to fire as soon as the gun is loaded
    P_TH_BANK: 0.3,    // same for ricochet shots
    P_TH_IDLE: 0.08,   // fraction of the threshold dropped per tick the loaded gun stays idle
    P_TH_MIN: 0.25,    // lowest fraction of the threshold reached that way
    W_REVERSAL: 0.1,   // cost of reversing the turn direction against last tick
    HIT_MARGIN: 2,     // slack inside the hit radius when matching hypotheses
    SELF_R: 8,         // extra clearance for bullets that come back at the tank
    AIMED: 0.6,        // a barrel within this angle of our bearing counts as aimed (it may be leading us)
    ZONE_HOLD: 0.6,    // value of ending a trajectory inside the control zone
    EMERG_C: 4,        // below this clearance of the best manoeuvre an escape search runs
    EMERG_B: 14,       // nodes kept per depth of the escape search
    EMERG_SPREAD: 6    // nodes with less clearance than the best node minus this are dropped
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


  function resetMemory(tick, x, y, a, hp) {
    MEM = {
      tick: tick, x: x, y: y, angle: a, hp: hp, prevHp: hp, px: x, py: y, mvx: 0, mvy: 0,
      lat: 0, latKnown: false, pending: null, prevPending: null,
      foes: {}, live: [], maxBullet: 0, sawBullets: false,
      target: null, path: null, pathTick: -1000, goalKey: '', wps: new Float64Array(128), nw: 0,
      stuck: 0, unstickUntil: -1,
      lastAct: null, plan: null, lastFire: -1000, lastFoeFire: -1000,
      aimedId: null, shot: null, zx: null, zy: 0
    };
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
      if (MEM.zx !== null && SQ((f.x - MEM.zx) * (f.x - MEM.zx) + (f.y - MEM.zy) * (f.y - MEM.zy)) < 150 * 150) sc -= 5000;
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
  var URG = new Float64Array(HMAX + 4);                // weight of an event by the ticks left to avoid it
  var TR = { moved: 0, blocked: 0 };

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

  var SX = 0, SY = 0, SA = 0;                          // start pose of the current search

  // Rolls a trajectory forward and stores the pose of every tick in RX/RY/RA. It turns toward `face` at `rate`
  // (a fraction of the maximum turn) while moving with `gear` (+1 forward, -1 backward, 0 stop); from its tick
  // `ch` on it turns toward `exit` at full rate and moves with `next`. An optional pending action (decision
  // latency) runs first as step 1.
  function simulate(spec, pre, total) {
    var x = SX, y = SY, a = SA, error = wrap(spec.face - a), k, gear, rate, nx, ny, ai;
    var kc = (pre ? 2 : 1) + spec.ch, blocked = 0, acts = spec.acts && spec.acts.length ? spec.acts : null;
    RX[0] = x; RY[0] = y; RA[0] = a;
    for (k = 1; k <= total; k++) {
      if (pre && k === 1) { a = wrap(a + pre.td * STEP * pre.ta); gear = pre.mv; }
      else if (acts) {                                   // explicit action list (an escape found by search)
        ai = acts[MN(k - kc, acts.length - 1)];                  // the last action continues
        a = wrap(a + ai[1] * STEP * ai[2]); gear = ai[0];
      } else {
        if (spec.ch && k === kc) error = wrap(spec.exit - a);
        rate = spec.ch && k >= kc ? 1 : spec.rate;
        gear = spec.ch && k >= kc ? spec.next : spec.gear;
        var corr = clamp(error, -STEP * rate, STEP * rate);
        error = wrap(error - corr); a = wrap(a + corr);
      }
      if (gear) {
        nx = x + COS(a) * SPEED * gear; ny = y + SIN(a) * SPEED * gear;
        if (freeAt(nx, ny, k)) { x = nx; y = ny; } else blocked++;
      }
      RX[k] = x; RY[k] = y; RA[k] = a;
    }
    TR.moved = SQ((x - SX) * (x - SX) + (y - SY) * (y - SY)); TR.blocked = blocked;
  }

  var EACTS = [];                                     // fine action set of the escape search: gear, turn, turn amount
  (function () { for (var g = -1; g <= 1; g++) for (var td = -1; td <= 1; td++) for (var ta = 0; ta <= 1.001; ta += 0.5) { if (td === 0 && ta > 0) continue; EACTS.push([g, td, ta]); } })();
  var TAILW = new Float64Array(96), RB = new Int32Array(MAXT), RBN = 0;
  var EB_X = new Float64Array(4096), EB_Y = new Float64Array(4096), EB_A = new Float64Array(4096), EB_MC = new Float64Array(4096);
  var EB_ACT = new Int32Array(4096), EB_PAR = new Int32Array(4096);
  var EH_X = new Float64Array(32), EH_Y = new Float64Array(32), EH_A = new Float64Array(32), EH_MC = new Float64Array(32);
  var EH_ACT = new Int32Array(32), EH_PAR = new Int32Array(32);
  (function () { for (var k = 0; k < 96; k++) TAILW[k] = 1 / (1 + k / 12); })();
  // Sweep map. Bullets outlive the planning horizon by far and ricochets settle into loops that come round
  // every 64 to 96 ticks, so for every 20-pixel cell around the tank the bullet traffic of the ticks after the
  // horizon is accumulated (the sooner, the heavier). A manoeuvre is then also judged by what its end
  // position is about to be swept by if the tank stays there.
  var SW = 20, SWCOLS = 48, SWROWS = 32, SWEEP = new Float32Array(SWCOLS * SWROWS);
  function buildSweep(total) {
    SWEEP.fill(0);
    var i, idx, n, k, o, x, y, cx, cy, gx, gy, dx, dy, d2, w, g;
    for (i = 0; i < RBN; i++) {
      idx = RB[i]; n = TINFO[idx * 8 + 4]; if (n > 96) n = 96;
      for (k = total + 1; k <= n; k++) {
        o = idx * HMAX * 9 + k * 9;
        x = (TBUF[o] + TBUF[o + 2]) * 0.5; y = (TBUF[o + 1] + TBUF[o + 3]) * 0.5;
        dx = x - SX; dy = y - SY;
        if (dx * dx + dy * dy > 190 * 190) continue;            // out of reach of every manoeuvre
        w = TAILW[k - total - 1];
        gx = FL(x / SW); gy = FL(y / SW);
        for (cy = gy - 2; cy <= gy + 2; cy++) {
          if (cy < 0 || cy >= SWROWS) continue;
          for (cx = gx - 2; cx <= gx + 2; cx++) {
            if (cx < 0 || cx >= SWCOLS) continue;
            dx = (cx + 0.5) * SW - x; dy = (cy + 0.5) * SW - y; d2 = dx * dx + dy * dy;
            if (d2 < 22 * 22) g = 1; else if (d2 < 40 * 40) g = 0.35; else continue;
            SWEEP[cy * SWCOLS + cx] += g * w;
          }
        }
      }
    }
  }
  function tailAt(x, y) {
    var cx = FL(x / SW), cy = FL(y / SW);
    if (cx < 0) cx = 0; else if (cx >= SWCOLS) cx = SWCOLS - 1;
    if (cy < 0) cy = 0; else if (cy >= SWROWS) cy = SWROWS - 1;
    var s = SWEEP[cy * SWCOLS + cx];
    return CFG.TAIL_MAX * s / (s + 3);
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

  // True when a bullet fired now is not likely to hit its own tank: it must not come back toward the
  // firing spot within a few ticks (a wall right in front of the muzzle sends it straight back), and it must
  // not cross the tank's planned path while that path lasts. Later returns are dodged like any other bullet.
  function shotSelfSafe(mx, my, ang, lat, total, ox, oy) {
    var n = trace(mx, my, COS(ang) * BULLET_SPEED, SIN(ang) * BULLET_SPEED, 90, SLOT2, -1e9, -1e9);
    var lim = HIT + CFG.SELF_R, k, j, px, py, d, dPrev = 0;
    for (k = 1; k <= n; k++) {
      d = traceDist(SLOT2, k, ox, oy);
      if (k >= 2 && k <= 16 && d < 46 && d < dPrev - 1e-6) return false;
      dPrev = d;
      j = lat + k;
      if (j > total + 12) break;
      px = j <= total ? RX[j] : RX[total]; py = j <= total ? RY[j] : RY[total];
      if (k >= 2 && traceDist(SLOT2, k, px, py) < lim) return false;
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
    for (k = 0; k <= H + CFG.TAIL + 1; k++) NEARC[k] = 0;
    RBN = 0;
    var bullets = Array.isArray(obs.bullets) ? obs.bullets : [];
    for (i = 0; i < bullets.length && TN < SLOT2; i++) {
      var b = bullets[i];
      if (!b) continue;
      var bx = num(b.x, 0), by = num(b.y, 0), vx = num(b.vx, 0), vy = num(b.vy, 0);
      var ddx = bx - sx, ddy = by - sy;
      if (ddx * ddx + ddy * ddy > (13 * H + 45 + CFG.TAIL * BSPD) * (13 * H + 45 + CFG.TAIL * BSPD)) continue;
      if (vx * vx + vy * vy < 1) continue;
      // traced beyond the planning horizon: the end positions of the manoeuvres are checked against what follows
      addThreat(0, 1, bx, by, vx, vy, H + CFG.TAIL, sx, sy);
      RB[RBN++] = TN - 1;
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
        addThreat(1, sharp, pmx, pmy, COS(fa) * BULLET_SPEED, SIN(fa) * BULLET_SPEED, H, sx, sy);
        // the closer the enemy, the less time there is to leave its line: that sets the weight of its barrel
        TINFO[(TN - 1) * 8 + 5] = fd < 100 * 100 ? 1.2 : fd < 160 * 160 ? 0.7 : fd < 250 * 250 ? 0.35 : 0.15;
        if (sharp >= 0.9 && fd < aimedDist) { aimedId = f.id; aimedDist = fd; }
      }
    }
    MEM.aimedId = aimedId;
    // ---- strategy ruleset: control zone and repair packs (absent in the standard ruleset) ----
    var strat = obs.strategy, selfId = obs.selfId === undefined || obs.selfId === null ? null : String(obs.selfId);
    var zone = strat && strat.controlZone ? strat.controlZone : null;
    var zr = num(zone && zone.radius, 0), hasZone = !!(zone && zr > 0);
    var zx = hasZone ? num(zone.x, 0) : 0, zy = hasZone ? num(zone.y, 0) : 0;
    var myScore = 0, topScore = 0;
    if (hasZone && strat.controlScores) {
      for (var sid in strat.controlScores) {
        var sv = num(strat.controlScores[sid], 0);
        if (sid === selfId) myScore = sv; else if (sv > topScore) topScore = sv;
      }
    }
    MEM.zx = hasZone ? zx : null; MEM.zy = zy;          // target selection prefers foes that dispute the zone

    var tgt = pickTarget();

    // ---- gun state and firing threshold ----
    var pTh = CFG.P_TH, maxFoeHp = 0, timeLeft = MAX_TICKS - tick;
    for (i = 0; i < live.length; i++) if (live[i].hp > maxFoeHp) maxFoeHp = live[i].hp;
    // the gun is idle most of the time, so a mediocre shot costs little: the longer it has stayed idle, the
    // lower the probability we insist on (stray bullets live forever, so the threshold never drops far)
    var idleReady = MX(0, tick - MEM.lastFire - 18);             // ticks the loaded gun has stayed idle
    pTh *= MX(CFG.P_TH_MIN, 1 - CFG.P_TH_IDLE * idleReady);
    if (timeLeft < 450 && hp <= maxFoeHp) pTh = MX(0.2, pTh - 0.12);    // behind near the end: take chances
    var dTx = tgt.x - sx, dTy = tgt.y - sy, dNow = SQ(dTx * dTx + dTy * dTy), dNow0 = dNow || 1;

    // ---- firing solution for the target ----
    var exp = minExposure(tick, lat);                    // ticks until the earliest enemy bullet could reach us
    var cdTicks = MX(0, cd - (1 + lat) * DT - 1e-6) / DT;
    var readyNow = cd <= (1 + lat) * DT + 1e-6;
    var hitAng = AT2(HIT - CFG.HIT_MARGIN, MX(40, dNow));   // barrel offset that still hits
    // A returned action may already be waiting to run (one tick of decision latency on the live page).
    var pre = p1 && (lat === 1 || !MEM.latKnown) ? p1 : null;
    var aStart = pre ? wrap(sa + pre.td * STEP * pre.ta) : sa;
    solveFire(tgt, sx + COS(aStart) * MUZZLE, sy + SIN(aStart) * MUZZLE, lat, dNow);
    var hasSol = SOL.P > 0;
    var aimAng = hasSol ? SOL.ang : AT2(dTy, dTx);
    var solQ = SOL.P * reliability(SOL.t);
    var aimQ = readyNow ? (solQ >= 0.25 ? 1 : 0.5) : cdTicks <= 6 ? 0.7 : 0.25;
    var aimW = CFG.W_AIM * aimQ * clamp((exp - CFG.AIM_EXP_OFF) / CFG.AIM_EXP_SPAN, CFG.AIM_EXP_MIN, 1) * MN(1.5, solQ * 2 + 0.3);

    // ---- standoff and the enemies that constrain it ----
    var flanked = 0;
    for (i = 0; i < live.length; i++) {
      var fe = live[i], los = segClear(sx, sy, fe.x, fe.y, BR), facing = ABS(wrap(AT2(sy - fe.y, sx - fe.x) - fe.angle));
      var rel = MX(0, fe.readyTick - (tick + lat)), fdE = SQ((fe.x - sx) * (fe.x - sx) + (fe.y - sy) * (fe.y - sy));
      // Ring around every enemy: keeping roughly this distance leaves the tank in open space, out of
      // point-blank reach and sideways to the enemy's line. "Exposed" means the enemy can put a bullet
      // into us within the next few ticks (turn, reload, flight); a shot from inside that ring cannot be
      // dodged once it is fired, so the only defence is not to be there, whatever else is on offer.
      fe.exposed = los && rel < 9 && facing / STEP + fdE / BSPD < CFG.EXPOSE_T;
      fe.loaded = los && rel < 9;
      var rh = hp === 1 ? CFG.RING_HP1 : 1;
      fe.r0 = (fe.exposed ? CFG.R_EXP : fe.loaded ? CFG.R_LOS : CFG.R_HIDDEN) * rh;
      fe.pw = fe.exposed ? CFG.W_DIST_EXP : CFG.W_DIST_LOS;
      fe.ow = fe.exposed ? CFG.OUT_EXP : CFG.OUT_LOS;
      if (fe !== tgt && los && SQ((fe.x - sx) * (fe.x - sx) + (fe.y - sy) * (fe.y - sy)) < 300 * 300) flanked++;
    }
    var tgtRel = MX(0, tgt.readyTick - (tick + lat));
    var SO = live.length > 1 ? CFG.SO_FFA : CFG.SO_DUEL;
    if (hp === 1 || flanked) SO = CFG.SO_SAFE;
    else if (!flanked && hp > 1 && (tgtRel > 9 || ABS(wrap(AT2(sy - tgt.y, sx - tgt.x) - tgt.angle)) > 2.1)) SO = CFG.SO_OPEN;
    if (timeLeft < 450 && hp >= maxFoeHp) SO = MX(SO, 200);           // ahead near the end: stay out of trouble

    // ---- control zone: hold it while nobody can dispute it soon, otherwise shoot into it from a standoff ----
    var holdZone = false, pad = null;
    if (hasZone) {
      var nearZ = 1e9, closing = 1e9;
      for (i = 0; i < live.length; i++) {
        var fz = live[i], dxf = fz.x - zx, dyf = fz.y - zy, dz = SQ(dxf * dxf + dyf * dyf) || 1;
        if (dz < nearZ) nearZ = dz;
        var vt = -(fz.avx * dxf + fz.avy * dyf) / dz;                 // speed toward the zone centre
        if (vt > 0.6) { var eta = (dz - zr) / vt; if (eta < closing) closing = eta; }
      }
      var iAmIn = SQ((sx - zx) * (sx - zx) + (sy - zy) * (sy - zy)) < zr * zr;
      // control points only rank after survival, health and damage: chase them late in an even match
      var mustScore = timeLeft < 750 && myScore <= topScore;
      var dispute = MN(nearZ, closing < 1e8 ? zr + closing * SPEED : 1e9);
      holdZone = dispute > (mustScore ? 150 : 260) || (iAmIn && dispute > 170 && hp > 1);
    }
    // ---- repair pack: health ranks above damage, so a damaged tank fetches one it can reach first ----
    if (hp < 3 && strat && Array.isArray(strat.repairPacks)) {
      var bestCost = 1e18;
      for (i = 0; i < strat.repairPacks.length; i++) {
        var pk = strat.repairPacks[i];
        if (!pk) continue;
        var pxk = num(pk.x, 0), pyk = num(pk.y, 0), dp = SQ((pxk - sx) * (pxk - sx) + (pyk - sy) * (pyk - sy));
        var waitT = pk.available === true ? 0 : pk.nextSpawnTick === null || pk.nextSpawnTick === undefined ? 1e9 : MX(0, num(pk.nextSpawnTick, 1e9) - tick);
        var travel = dp / SPEED + 8;
        if (waitT > travel + 30) continue;                            // too early to set out
        var contested = 0;
        for (var q4 = 0; q4 < live.length; q4++) {
          var cf = live[q4];
          if (cf.hp < 3 && SQ((cf.x - pxk) * (cf.x - pxk) + (cf.y - pyk) * (cf.y - pyk)) + 150 < dp) contested = 1;
        }
        var cost = travel + (waitT > travel ? (waitT - travel) * 0.5 : 0) + (contested && !pk.available && dp > 90 * 90 ? 300 : 0);
        if (cost < bestCost) { bestCost = cost; pad = { x: pxk, y: pyk }; }
      }
    }

    // ---- navigation goal ----
    var losT = segClear(sx, sy, tgt.x, tgt.y, BR), goal = null, navW = 1;
    if (pad) { goal = pad; navW = 2; }
    else if (holdZone && SQ((sx - zx) * (sx - zx) + (sy - zy) * (sy - zy)) > (zr + 50) * (zr + 50)) goal = { x: zx, y: zy };
    else if (dNow > SO * CFG.NAV_APPROACH || !losT) goal = computeGoal(tgt, SO);
    var wp = goal ? waypoint(goal, tick, sx, sy) : null;

    // ---- trajectory search: safety first, purpose among the safe trajectories ----
    var total = H + (pre ? 1 : 0), s0 = pre ? 2 : 1, kMid = MN(total, s0 + 7);
    for (k = 0; k <= H + 1; k++) URG[k] = 1 / (1 + 0.02 * k);
    SX = sx; SY = sy; SA = sa;
    var last = MEM.lastAct, lastGear = last ? last.mv : 0, lastDir = last ? last.td : 0;
    var zrInR = zr - 10, zrIn = zrInR * zrInR;
    var plans = [], seen = {};
    function add(face, rate, gear, ch, next, exit, keep) {
      face = wrap(face); exit = wrap(exit);
      var key = FL(face * 12) + ',' + rate + ',' + gear + ',' + ch + ',' + next + ',' + FL(exit * 12);
      if (seen[key]) return;
      seen[key] = 1;
      plans.push({ face: face, rate: rate, gear: gear, ch: ch, next: next, exit: exit, keep: !!keep });
    }
    var route = wp ? AT2(wp.y - sy, wp.x - sx) : null;
    for (var g = -1; g <= 1; g++) { add(aimAng, 1, g, 0, 0, 0); add(sa, 1, g, 0, 0, 0); }
    for (g = -1; g <= 1; g += 2) {
      if (route !== null) { add(route, 1, g, 0, 0, 0); add(route + PI, 1, -g, 0, 0, 0); }
      for (var o = -2; o <= 2; o++) if (o) add(sa + o * 0.8, 1, g, 0, 0, 0);
      for (o = -1; o <= 1; o += 2) { add(sa + o * 0.8, 0.5, g, 0, 0, 0); add(sa + o * 1.6, 0.5, g, 0, 0, 0); }
    }
    // the remainder of last tick's plan keeps an escape route that was already found
    var pv = MEM.plan;
    if (pv) {
      if (pre || !MEM.latKnown) add(pv.face, pv.rate, pv.gear, pv.ch, pv.next, pv.exit, 1);
      else if (pv.ch > 1) add(pv.face, pv.rate, pv.gear, pv.ch - 1, pv.next, pv.exit, 1);
      else if (pv.ch === 1) add(pv.exit, 1, pv.next, 0, 0, 0, 1);
      else add(pv.face, pv.rate, pv.gear, 0, 0, 0, 1);
    }
    buildSweep(total);
    var bestScore = -1e18, bestPlan = plans[0];
    function value(p) {
      simulate(p, pre, total);
      var risk = 0, minC = 1e9, kk, j, cnt, idx, c, u, px, py;
      for (kk = 1; kk <= total; kk++) {
        u = URG[kk - 1]; px = RX[kk]; py = RY[kk]; cnt = NEARC[kk];
        for (j = 0; j < cnt; j++) {
          idx = NEARI[kk * 64 + j];
          c = traceDist(idx, kk, px, py) - HIT;
          if (TINFO[idx * 8] === 0) {                                 // a real bullet
            if (c < minC) minC = c;
            if (c < 0) { risk += (CFG.R_HIT - 0.3 * c) * u; if (risk > 600) { p.minC = minC; return -1e9; } }
            else if (c < CFG.GRAZE) risk += (CFG.GRAZE - c) * (CFG.GRAZE - c) * CFG.W_GRAZE * u;
          } else if (c < 8) risk += (8 - c) * 0.15 * TINFO[idx * 8 + 5] * u;   // a loaded enemy barrel
        }
      }
      p.minC = minC; p.full = 0;
      if (CFG.PURPOSE_CAP + 0.7 - risk < bestScore) return -risk;               // cannot win any more
      var xE = RX[total], yE = RY[total], xM = RX[kMid], yM = RY[kMid];
      // ordinary purposes are bounded as a whole: a predicted hit is always worth more than any of them
      var sc = -risk, purpose = 0, ringIn = 0, ringOut = 0;
      if (hasSol) {
        purpose += aimW * (0.4 * aimVal(ABS(wrap(aimAng - RA[s0])), hitAng) + 0.6 * aimVal(ABS(wrap(aimAng - RA[kMid])), hitAng));
        if (readyNow && ABS(wrap(aimAng - RA[s0])) < hitAng * 0.6) purpose += CFG.AIM_NOW;
      }
      if (wp) {
        var ux = wp.x - sx, uy = wp.y - sy, ul = SQ(ux * ux + uy * uy) || 1; ux /= ul; uy /= ul;
        purpose += navW * CFG.W_PROG * (0.5 * ((xM - sx) * ux + (yM - sy) * uy) + 0.5 * ((xE - sx) * ux + (yE - sy) * uy));
      } else if (holdZone) {
        var dzE = SQ((xE - zx) * (xE - zx) + (yE - zy) * (yE - zy));
        purpose += dzE < zrIn ? CFG.ZONE_HOLD : -(SQ(dzE) - zrInR) * 0.01;
      }
      for (var q3 = 0; q3 < live.length; q3++) {
        var e2 = live[q3], ex = e2.px[H * 2], ey = e2.px[H * 2 + 1];
        var dE = SQ((xE - ex) * (xE - ex) + (yE - ey) * (yE - ey));
        if (dE < e2.r0) ringIn += e2.pw * (dE * dE - e2.r0 * e2.r0) / (e2.r0 * e2.r0);   // inside: push out, hard
        else ringOut -= e2.ow * (dE - e2.r0) / e2.r0;                                   // outside: drift back, gently
        if (e2.exposed && e2 === tgt && dNow < 260) {
          // under a loaded barrel: put some lateral offset between us and its line
          purpose += MN(0.6, MN(36, ABS((xM - sx) * (tgt.y - sy) - (yM - sy) * (tgt.x - sx)) / dNow0) * 0.012);
        }
      }
      purpose += MX(-CFG.OUT_CAP, ringOut);
      var cl = 45 * (1 - MAP.cost[cellAt(xE, yE)]);
      if (cl < 36) purpose -= (36 - cl) * 0.03;
      purpose += MN(TR.moved, 45) * CFG.W_MOVE - TR.blocked * CFG.W_BLOCK;
      if (last) {
        if (p.gear === lastGear) purpose += 0.05;
        var dir = p.acts && p.acts.length ? p.acts[0][1] : wrap(p.face - aStart);
        if (dir * lastDir < 0) purpose -= CFG.W_REVERSAL;
      }
      if (p.keep) purpose += 0.06;
      p.full = 1; p.x = xE; p.y = yE;
      p.score = MX(-CFG.PURPOSE_CAP, MN(CFG.PURPOSE_CAP, purpose)) + MX(-CFG.RING_CAP, ringIn) - risk - tailAt(xE, yE);
      return p.score;
    }
    for (i = 0; i < plans.length; i++) { var v = value(plans[i]); if (v > bestScore) { bestScore = v; bestPlan = plans[i]; } }
    if (bestScore < -0.4) {
      // every plain trajectory is grazed: add braking, standing starts and mid-course reversals
      var n0 = plans.length, fh, g2, ch2;
      for (o = -1; o <= 1; o++) for (g2 = -1; g2 <= 1; g2 += 2) {
        fh = sa + o * 1.9;
        add(fh, 1, 0, 3, g2, fh); add(fh, 1, g2, 5, 0, fh);
        for (ch2 = 2; ch2 <= 11; ch2 += 3) add(fh, 1, g2, ch2, -g2, fh);
      }
      for (i = n0; i < plans.length; i++) { v = value(plans[i]); if (v > bestScore) { bestScore = v; bestPlan = plans[i]; } }
    }
    // ---- escape search: a hit is predicted for every planned manoeuvre, so search a finer action set ----
    if (bestPlan.minC < CFG.EMERG_C) {
      // The search keeps the B best nodes per depth in preallocated arrays (no object per node): one slow
      // decision costs a tick, and garbage collection pauses are the only source of slow decisions here.
      var D = MN(12, total - s0 + 1), x0 = sx, y0 = sy, a0 = sa, base = 0, nCur = 1, d, nI, aI, ax, ex2, ey2, mc2, kk2, cnt2, c2;
      var topN = 0, bestD = 0, B = CFG.EMERG_B | 0, pi, ea, j2, idx2, hI, hp, hl, hr, hc, mi, src, vx, vy, va, vmc, vac, vpar;
      if (pre) {
        a0 = aStart;
        if (pre.mv) { var qx0 = x0 + COS(a0) * SPEED * pre.mv, qy0 = y0 + SIN(a0) * SPEED * pre.mv; if (freeAt(qx0, qy0, 1)) { x0 = qx0; y0 = qy0; } }
      }
      EB_X[0] = x0; EB_Y[0] = y0; EB_A[0] = a0; EB_MC[0] = 1e9; EB_ACT[0] = -1; EB_PAR[0] = -1;
      for (d = 1; d <= D; d++) {
        kk2 = s0 + d - 1; cnt2 = NEARC[kk2];
        var cut = EB_MC[base] - CFG.EMERG_SPREAD;
        topN = 0;
        for (nI = 0; nI < nCur; nI++) {
          pi = base + nI;
          if (EB_MC[pi] < cut) continue;
          for (aI = 0; aI < EACTS.length; aI++) {
            ea = EACTS[aI];
            ax = wrap(EB_A[pi] + ea[1] * STEP * ea[2]); ex2 = EB_X[pi]; ey2 = EB_Y[pi];
            if (ea[0]) { var mx2 = ex2 + COS(ax) * SPEED * ea[0], my2 = ey2 + SIN(ax) * SPEED * ea[0]; if (freeAt(mx2, my2, kk2)) { ex2 = mx2; ey2 = my2; } }
            mc2 = EB_MC[pi];
            for (j2 = 0; j2 < cnt2; j2++) {
              idx2 = NEARI[kk2 * 64 + j2];
              if (TINFO[idx2 * 8] !== 0) continue;
              c2 = traceDist(idx2, kk2, ex2, ey2) - HIT;
              if (c2 < mc2) { mc2 = c2; if (mc2 < cut) break; }
            }
            if (mc2 < cut) continue;
            if (topN < B) {                                      // heap not full: sift up
              hI = topN++;
              while (hI > 0) {
                hp = (hI - 1) >> 1; if (EH_MC[hp] <= mc2) break;
                EH_MC[hI] = EH_MC[hp]; EH_X[hI] = EH_X[hp]; EH_Y[hI] = EH_Y[hp]; EH_A[hI] = EH_A[hp]; EH_ACT[hI] = EH_ACT[hp]; EH_PAR[hI] = EH_PAR[hp];
                hI = hp;
              }
            } else if (mc2 > EH_MC[0]) {                         // replace the weakest of the B best: sift down
              hI = 0;
              while (1) {
                hl = 2 * hI + 1; if (hl >= topN) break;
                hr = hl + 1; hc = hr < topN && EH_MC[hr] < EH_MC[hl] ? hr : hl;
                if (EH_MC[hc] >= mc2) break;
                EH_MC[hI] = EH_MC[hc]; EH_X[hI] = EH_X[hc]; EH_Y[hI] = EH_Y[hc]; EH_A[hI] = EH_A[hc]; EH_ACT[hI] = EH_ACT[hc]; EH_PAR[hI] = EH_PAR[hc];
                hI = hc;
              }
            } else continue;
            EH_MC[hI] = mc2; EH_X[hI] = ex2; EH_Y[hI] = ey2; EH_A[hI] = ax; EH_ACT[hI] = aI; EH_PAR[hI] = pi;
          }
        }
        if (!topN) break;
        mi = 0;                                                 // the best child first: it sets the bar of the next depth
        for (i = 0; i < topN; i++) if (EH_MC[i] > EH_MC[mi]) mi = i;
        for (i = 0; i < topN; i++) {
          src = i === 0 ? mi : i === mi ? 0 : i;
          EB_X[base + 256 + i] = EH_X[src]; EB_Y[base + 256 + i] = EH_Y[src]; EB_A[base + 256 + i] = EH_A[src];
          EB_MC[base + 256 + i] = EH_MC[src]; EB_ACT[base + 256 + i] = EH_ACT[src]; EB_PAR[base + 256 + i] = EH_PAR[src];
        }
        base += 256; nCur = topN; bestD = d;
      }
      // the escape is only another candidate: it must win the same evaluation as every planned manoeuvre
      if (bestD && EB_MC[base] > bestPlan.minC) {
        var eact = [], ni = base;
        while (EB_PAR[ni] >= 0) { eact.push(EACTS[EB_ACT[ni]]); ni = EB_PAR[ni]; }
        eact.reverse();
        var ePlan = { acts: eact, face: wrap(a0 + eact[0][1] * STEP * eact[0][2]), rate: 1, gear: eact[0][0], ch: 0, next: 0, exit: 0, keep: false, minC: EB_MC[base] };
        v = value(ePlan);
        if (v > bestScore) { bestScore = v; bestPlan = ePlan; }
      }
    }
    simulate(bestPlan, pre, total);

    // ---- fire decision for the chosen first step ----
    var fk = s0, fire = false, bestP = 0, fireFoe = tgt;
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
        for (var hh = 0; hh < 6; hh++) for (var jj = 0; jj <= jE; jj++) { rec.hyp[(hh * 24 + jj) * 2] = HYP[hh * HOFF + jj * 2]; rec.hyp[(hh * 24 + jj) * 2 + 1] = HYP[hh * HOFF + jj * 2 + 1]; }
        MEM.shot = rec;
      }
    }

    var turnD = wrap(RA[fk] - RA[fk - 1]);
    var mv = bestPlan.gear, td = turnD > 1e-9 ? 1 : turnD < -1e-9 ? -1 : 0, ta = td ? clamp(ABS(turnD) / STEP, 0, 1) : 0;
    // what remains of the plan for the next decision
    var nx = bestPlan;
    if (bestPlan.acts) nx = { acts: bestPlan.acts.slice(1), face: bestPlan.face, rate: 1, gear: (bestPlan.acts[1] || bestPlan.acts[0])[0], ch: 0, next: 0, exit: bestPlan.face };
    else if (!pre && MEM.latKnown) {
      if (bestPlan.ch > 1) nx = { face: bestPlan.face, rate: bestPlan.rate, gear: bestPlan.gear, ch: bestPlan.ch - 1, next: bestPlan.next, exit: bestPlan.exit };
      else if (bestPlan.ch === 1) nx = { face: bestPlan.exit, rate: 1, gear: bestPlan.next, ch: 0, next: 0, exit: bestPlan.exit };
      else nx = { face: bestPlan.face, rate: bestPlan.rate, gear: bestPlan.gear, ch: 0, next: 0, exit: bestPlan.exit };
    } else nx = { face: bestPlan.face, rate: bestPlan.rate, gear: bestPlan.gear, ch: bestPlan.ch, next: bestPlan.next, exit: bestPlan.exit };
    MEM.plan = nx;
    MEM.lastAct = { mv: mv, td: td, ta: ta };
    MEM.prevPending = p1;
    MEM.pending = { mv: mv, td: td, ta: ta, fire: fire };
    return { mv: mv, td: td, ta: ta, fire: fire };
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
