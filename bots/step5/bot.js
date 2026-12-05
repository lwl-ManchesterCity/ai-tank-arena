'use strict';

const TICK_DT = 1 / 30;
const TANK_RADIUS = 17;
const TANK_SPEED = 90;
const BULLET_RADIUS = 3;
const BULLET_SPEED = 300;
const MAX_TURN_STEP = Math.PI * 1.6 * TICK_DT;
const GRID_SIZE = 20;
const MAX_SHOT_TIME = 3.4;
const DODGE_TICKS = 10;

let memory = null;

function clamp(value, low, high) {
  return value < low ? low : value > high ? high : value;
}

function normalizeAngle(angle) {
  return Math.atan2(Math.sin(angle), Math.cos(angle));
}

function angleDifference(target, current) {
  return normalizeAngle(target - current);
}

function distanceSquared(ax, ay, bx, by) {
  const dx = ax - bx;
  const dy = ay - by;
  return dx * dx + dy * dy;
}

function pointSegmentDistanceSquared(px, py, segment) {
  const dx = segment.x2 - segment.x1;
  const dy = segment.y2 - segment.y1;
  const lengthSquared = dx * dx + dy * dy;
  const t = lengthSquared === 0 ? 0 : clamp(((px - segment.x1) * dx + (py - segment.y1) * dy) / lengthSquared, 0, 1);
  const x = segment.x1 + dx * t;
  const y = segment.y1 + dy * t;
  return distanceSquared(px, py, x, y);
}

function cross(ax, ay, bx, by) {
  return ax * by - ay * bx;
}

function segmentsIntersect(ax, ay, bx, by, cx, cy, dx, dy) {
  const abx = bx - ax;
  const aby = by - ay;
  const cdx = dx - cx;
  const cdy = dy - cy;
  const denominator = cross(abx, aby, cdx, cdy);
  if (Math.abs(denominator) < 1e-9) return false;
  const acx = cx - ax;
  const acy = cy - ay;
  const t = cross(acx, acy, cdx, cdy) / denominator;
  const u = cross(acx, acy, abx, aby) / denominator;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1;
}

function segmentsDistanceSquared(first, second) {
  const ax = first.x1;
  const ay = first.y1;
  const bx = first.x2;
  const by = first.y2;
  const cx = second.x1;
  const cy = second.y1;
  const dx = second.x2;
  const dy = second.y2;
  if (segmentsIntersect(ax, ay, bx, by, cx, cy, dx, dy)) return 0;
  return Math.min(
    pointSegmentDistanceSquared(ax, ay, second),
    pointSegmentDistanceSquared(bx, by, second),
    pointSegmentDistanceSquared(cx, cy, first),
    pointSegmentDistanceSquared(dx, dy, first)
  );
}

function circleIntersectsRect(x, y, radius, rect) {
  const closestX = clamp(x, rect.x, rect.x + rect.width);
  const closestY = clamp(y, rect.y, rect.y + rect.height);
  return distanceSquared(x, y, closestX, closestY) < radius * radius;
}

function segmentRectTime(x1, y1, x2, y2, rect, padding = 0) {
  const minX = rect.x - padding;
  const maxX = rect.x + rect.width + padding;
  const minY = rect.y - padding;
  const maxY = rect.y + rect.height + padding;
  const dx = x2 - x1;
  const dy = y2 - y1;
  let near = 0;
  let far = 1;
  const p = [-dx, dx, -dy, dy];
  const q = [x1 - minX, maxX - x1, y1 - minY, maxY - y1];
  for (let index = 0; index < 4; index++) {
    if (Math.abs(p[index]) < 1e-12) {
      if (q[index] < 0) return null;
    } else {
      const t = q[index] / p[index];
      if (p[index] < 0) near = Math.max(near, t);
      else far = Math.min(far, t);
      if (near > far) return null;
    }
  }
  return near;
}

function lineClear(x1, y1, x2, y2, obstacles, padding) {
  for (const obstacle of obstacles) {
    if (segmentRectTime(x1, y1, x2, y2, obstacle, padding) !== null) return false;
  }
  return true;
}

function canOccupy(observation, x, y) {
  const map = observation.map;
  if (x < TANK_RADIUS || y < TANK_RADIUS || x > map.width - TANK_RADIUS || y > map.height - TANK_RADIUS) return false;
  for (const obstacle of map.obstacles) {
    if (circleIntersectsRect(x, y, TANK_RADIUS, obstacle)) return false;
  }
  for (const enemy of observation.enemies) {
    if (distanceSquared(x, y, enemy.x, enemy.y) < (TANK_RADIUS * 2) ** 2) return false;
  }
  return true;
}

function muzzlePosition(self, angle) {
  const distance = TANK_RADIUS + BULLET_RADIUS + 0.01;
  return {
    x: self.x + Math.cos(angle) * distance,
    y: self.y + Math.sin(angle) * distance,
  };
}

function muzzleClear(observation, angle) {
  const map = observation.map;
  const muzzle = muzzlePosition(observation.self, angle);
  if (muzzle.x < BULLET_RADIUS || muzzle.y < BULLET_RADIUS ||
      muzzle.x > map.width - BULLET_RADIUS || muzzle.y > map.height - BULLET_RADIUS) return false;
  return lineClear(observation.self.x, observation.self.y, muzzle.x, muzzle.y, map.obstacles, BULLET_RADIUS);
}

function makeAction(angle, move) {
  const difference = angleDifference(angle, memory.selfAngle);
  const magnitude = Math.abs(difference);
  if (magnitude < 0.0015) return { move, turn: 'none', fire: false };
  return {
    move,
    turn: difference > 0 ? 'right' : 'left',
    turnAmount: clamp(magnitude / MAX_TURN_STEP, 0.025, 1),
    fire: false,
  };
}

function mapKey(map) {
  let key = `${map.width}x${map.height}`;
  for (const obstacle of map.obstacles) {
    key += `;${obstacle.x},${obstacle.y},${obstacle.width},${obstacle.height}`;
  }
  return key;
}

function buildGrid(map) {
  const cols = Math.ceil(map.width / GRID_SIZE);
  const rows = Math.ceil(map.height / GRID_SIZE);
  const walkable = new Uint8Array(cols * rows);
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const x = col * GRID_SIZE + GRID_SIZE / 2;
      const y = row * GRID_SIZE + GRID_SIZE / 2;
      let valid = x >= TANK_RADIUS + 1.5 && y >= TANK_RADIUS + 1.5 &&
        x <= map.width - TANK_RADIUS - 1.5 && y <= map.height - TANK_RADIUS - 1.5;
      if (valid) {
        for (const obstacle of map.obstacles) {
          if (circleIntersectsRect(x, y, TANK_RADIUS + 1.5, obstacle)) {
            valid = false;
            break;
          }
        }
      }
      walkable[row * cols + col] = valid ? 1 : 0;
    }
  }
  return { cols, rows, walkable };
}

function nearestCell(grid, x, y) {
  const centerCol = clamp(Math.floor(x / GRID_SIZE), 0, grid.cols - 1);
  const centerRow = clamp(Math.floor(y / GRID_SIZE), 0, grid.rows - 1);
  let best = -1;
  let bestDistance = Infinity;
  for (let radius = 0; radius <= 6; radius++) {
    for (let row = centerRow - radius; row <= centerRow + radius; row++) {
      for (let col = centerCol - radius; col <= centerCol + radius; col++) {
        if (row < 0 || col < 0 || row >= grid.rows || col >= grid.cols) continue;
        if (radius > 0 && Math.abs(row - centerRow) !== radius && Math.abs(col - centerCol) !== radius) continue;
        const index = row * grid.cols + col;
        if (!grid.walkable[index]) continue;
        const cx = col * GRID_SIZE + GRID_SIZE / 2;
        const cy = row * GRID_SIZE + GRID_SIZE / 2;
        const distance = distanceSquared(cx, cy, x, y);
        if (distance < bestDistance) {
          bestDistance = distance;
          best = index;
        }
      }
    }
    if (best !== -1) return best;
  }
  return best;
}

function heapPush(heap, index, score) {
  heap.push({ index, score });
  let position = heap.length - 1;
  while (position > 0) {
    const parent = (position - 1) >> 1;
    if (heap[parent].score <= heap[position].score) break;
    [heap[parent], heap[position]] = [heap[position], heap[parent]];
    position = parent;
  }
}

function heapPop(heap) {
  const first = heap[0];
  const last = heap.pop();
  if (heap.length > 0) {
    heap[0] = last;
    let position = 0;
    while (true) {
      const left = position * 2 + 1;
      const right = left + 1;
      let smallest = position;
      if (left < heap.length && heap[left].score < heap[smallest].score) smallest = left;
      if (right < heap.length && heap[right].score < heap[smallest].score) smallest = right;
      if (smallest === position) break;
      [heap[position], heap[smallest]] = [heap[smallest], heap[position]];
      position = smallest;
    }
  }
  return first.index;
}

function findPath(observation, targetX, targetY) {
  const grid = memory.grid;
  const start = nearestCell(grid, observation.self.x, observation.self.y);
  const goal = nearestCell(grid, targetX, targetY);
  if (start === -1 || goal === -1) return [];
  if (start === goal) return [{ x: targetX, y: targetY }];

  const total = grid.cols * grid.rows;
  const costs = new Float32Array(total);
  costs.fill(Infinity);
  const cameFrom = new Int32Array(total);
  cameFrom.fill(-1);
  const closed = new Uint8Array(total);
  const heap = [];
  const goalCol = goal % grid.cols;
  const goalRow = Math.floor(goal / grid.cols);
  const heuristic = (index) => {
    const col = index % grid.cols;
    const row = Math.floor(index / grid.cols);
    const dx = Math.abs(col - goalCol);
    const dy = Math.abs(row - goalRow);
    return Math.max(dx, dy) + (Math.SQRT2 - 1) * Math.min(dx, dy);
  };

  costs[start] = 0;
  heapPush(heap, start, heuristic(start));
  const directions = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
  let found = false;

  while (heap.length > 0) {
    const current = heapPop(heap);
    if (closed[current]) continue;
    if (current === goal) {
      found = true;
      break;
    }
    closed[current] = 1;
    const col = current % grid.cols;
    const row = Math.floor(current / grid.cols);
    for (const [dx, dy] of directions) {
      const nextCol = col + dx;
      const nextRow = row + dy;
      if (nextCol < 0 || nextRow < 0 || nextCol >= grid.cols || nextRow >= grid.rows) continue;
      const next = nextRow * grid.cols + nextCol;
      if (!grid.walkable[next] || closed[next]) continue;
      if (dx !== 0 && dy !== 0) {
        if (!grid.walkable[row * grid.cols + nextCol] || !grid.walkable[nextRow * grid.cols + col]) continue;
      }
      const nextCost = costs[current] + (dx !== 0 && dy !== 0 ? Math.SQRT2 : 1);
      if (nextCost >= costs[next]) continue;
      costs[next] = nextCost;
      cameFrom[next] = current;
      heapPush(heap, next, nextCost + heuristic(next));
    }
  }

  if (!found) return [];
  const indices = [];
  let cursor = goal;
  while (cursor !== -1) {
    indices.push(cursor);
    if (cursor === start) break;
    cursor = cameFrom[cursor];
  }
  indices.reverse();
  return indices.map((index) => ({
    x: (index % grid.cols) * GRID_SIZE + GRID_SIZE / 2,
    y: Math.floor(index / grid.cols) * GRID_SIZE + GRID_SIZE / 2,
  }));
}

function updatePath(observation, target) {
  const targetX = target.enemy.x;
  const targetY = target.enemy.y;
  const targetMoved = memory.pathTargetId !== target.enemy.id ||
    !memory.pathGoal || distanceSquared(memory.pathGoal.x, memory.pathGoal.y, targetX, targetY) > 55 * 55;
  if (!memory.path || targetMoved || observation.tick - memory.pathTick >= 8) {
    memory.path = findPath(observation, targetX, targetY);
    memory.pathGoal = { x: targetX, y: targetY };
    memory.pathTargetId = target.enemy.id;
    memory.pathTick = observation.tick;
  }

  while (memory.path.length > 1 && distanceSquared(observation.self.x, observation.self.y, memory.path[0].x, memory.path[0].y) < 26 * 26) {
    memory.path.shift();
  }
  if (memory.path.length === 0) return { x: targetX, y: targetY };

  let waypoint = memory.path[0];
  for (let index = memory.path.length - 1; index >= 0; index--) {
    const point = memory.path[index];
    if (lineClear(observation.self.x, observation.self.y, point.x, point.y, observation.map.obstacles, TANK_RADIUS + 1.2)) {
      waypoint = point;
      break;
    }
  }
  return waypoint;
}

function updateEnemyHistory(observation) {
  const next = {};
  for (const enemy of observation.enemies) {
    const previous = memory.enemies[enemy.id];
    let vx = 0;
    let vy = 0;
    if (previous) {
      const dt = (observation.tick - previous.tick) * TICK_DT;
      if (dt > 0 && dt <= 0.25) {
        vx = clamp((enemy.x - previous.x) / dt, -TANK_SPEED * 1.2, TANK_SPEED * 1.2);
        vy = clamp((enemy.y - previous.y) / dt, -TANK_SPEED * 1.2, TANK_SPEED * 1.2);
        vx = previous.vx * 0.35 + vx * 0.65;
        vy = previous.vy * 0.35 + vy * 0.65;
      } else if (dt <= 0) {
        vx = previous.vx;
        vy = previous.vy;
      }
    }
    next[enemy.id] = { x: enemy.x, y: enemy.y, vx, vy, tick: observation.tick };
  }
  memory.enemies = next;
}

function selectTarget(observation) {
  let best = null;
  for (const enemy of observation.enemies) {
    const history = memory.enemies[enemy.id];
    const visible = lineClear(observation.self.x, observation.self.y, enemy.x, enemy.y, observation.map.obstacles, BULLET_RADIUS);
    const distance = Math.sqrt(distanceSquared(observation.self.x, observation.self.y, enemy.x, enemy.y));
    const score = distance + (visible ? -240 : 0) + enemy.hp * 22 - (enemy.hp === 1 ? 42 : 0);
    if (!best || score < best.score) best = { enemy, history, visible, distance, score };
  }
  return best;
}

function predictedEnemy(enemy, history, time) {
  return {
    x: enemy.x + history.vx * time,
    y: enemy.y + history.vy * time,
  };
}

function leadAngle(observation, enemy, history) {
  let time = Math.sqrt(distanceSquared(observation.self.x, observation.self.y, enemy.x, enemy.y)) / BULLET_SPEED;
  let predicted = predictedEnemy(enemy, history, time);
  for (let iteration = 0; iteration < 3; iteration++) {
    time = Math.sqrt(distanceSquared(observation.self.x, observation.self.y, predicted.x, predicted.y)) / BULLET_SPEED;
    predicted = predictedEnemy(enemy, history, time);
  }
  return Math.atan2(predicted.y - observation.self.y, predicted.x - observation.self.x);
}

function traceBullet(x, y, vx, vy, duration, map, maxBounces, keepSegments = true) {
  const segments = [];
  let remaining = duration;
  let elapsed = 0;
  let bounces = 0;
  while (remaining > 1e-7 && bounces <= maxBounces) {
    const dx = vx * remaining;
    const dy = vy * remaining;
    let first = 1;
    let flipX = false;
    let flipY = false;
    const boundary = (time, xAxis) => {
      if (time < -1e-9 || time > first + 1e-9) return;
      if (time < first - 1e-9) {
        first = Math.max(0, time);
        flipX = false;
        flipY = false;
      }
      if (xAxis) flipX = true;
      else flipY = true;
    };
    if (dx > 0) boundary((map.width - BULLET_RADIUS - x) / dx, true);
    if (dx < 0) boundary((BULLET_RADIUS - x) / dx, true);
    if (dy > 0) boundary((map.height - BULLET_RADIUS - y) / dy, false);
    if (dy < 0) boundary((BULLET_RADIUS - y) / dy, false);

    for (const original of map.obstacles) {
      const minX = original.x - BULLET_RADIUS;
      const maxX = original.x + original.width + BULLET_RADIUS;
      const minY = original.y - BULLET_RADIUS;
      const maxY = original.y + original.height + BULLET_RADIUS;
      const tx1 = dx === 0 ? -Infinity : (minX - x) / dx;
      const tx2 = dx === 0 ? Infinity : (maxX - x) / dx;
      const ty1 = dy === 0 ? -Infinity : (minY - y) / dy;
      const ty2 = dy === 0 ? Infinity : (maxY - y) / dy;
      if ((dx === 0 && (x < minX || x > maxX)) ||
          (dy === 0 && (y < minY || y > maxY))) continue;
      const tx = Math.min(tx1, tx2);
      const ty = Math.min(ty1, ty2);
      const entry = Math.max(tx, ty);
      const exit = Math.min(Math.max(tx1, tx2), Math.max(ty1, ty2));
      if (entry < -1e-9 || entry > exit || entry > first || exit < 0) continue;
      if (entry < first - 1e-9) {
        first = Math.max(0, entry);
        flipX = false;
        flipY = false;
      }
      flipX = tx >= ty - 1e-9;
      flipY = ty >= tx - 1e-9;
    }

    const nextX = x + dx * first;
    const nextY = y + dy * first;
    if (keepSegments) segments.push({ x1: x, y1: y, x2: nextX, y2: nextY, t0: elapsed, t1: elapsed + remaining * first, bounces });
    if (first >= 1 - 1e-9) {
      x = nextX;
      y = nextY;
      break;
    }
    x = nextX;
    y = nextY;
    elapsed += remaining * first;
    remaining *= 1 - first;
    if (flipX) vx = -vx;
    if (flipY) vy = -vy;
    x += Math.sign(vx) * 1e-7;
    y += Math.sign(vy) * 1e-7;
    bounces++;
  }
  return { segments, x, y, vx, vy };
}

function segmentHitTime(px, py, segment) {
  const dx = segment.x2 - segment.x1;
  const dy = segment.y2 - segment.y1;
  const lengthSquared = dx * dx + dy * dy;
  const t = lengthSquared === 0 ? 0 : clamp(((px - segment.x1) * dx + (py - segment.y1) * dy) / lengthSquared, 0, 1);
  return segment.t0 + (segment.t1 - segment.t0) * t;
}

function evaluateShot(observation, angle, baseMove) {
  if (!muzzleClear(observation, angle)) return null;
  const muzzle = muzzlePosition(observation.self, angle);
  const trajectory = traceBullet(
    muzzle.x,
    muzzle.y,
    Math.cos(angle) * BULLET_SPEED,
    Math.sin(angle) * BULLET_SPEED,
    MAX_SHOT_TIME,
    observation.map,
    5
  );
  if (trajectory.segments.length === 0) return null;

  const moveX = Math.cos(observation.self.angle) * TANK_SPEED * baseMove;
  const moveY = Math.sin(observation.self.angle) * TANK_SPEED * baseMove;
  for (const segment of trajectory.segments) {
    const time = (segment.t0 + segment.t1) / 2;
    if (time < 0.1) continue;
    if (pointSegmentDistanceSquared(observation.self.x, observation.self.y, segment) < 19.7 * 19.7) return null;
    const futureX = observation.self.x + moveX * time;
    const futureY = observation.self.y + moveY * time;
    if (pointSegmentDistanceSquared(futureX, futureY, segment) < 19.7 * 19.7) return null;
  }

  let best = null;
  for (const enemy of observation.enemies) {
    const history = memory.enemies[enemy.id];
    for (const segment of trajectory.segments) {
      let time = (segment.t0 + segment.t1) / 2;
      for (let iteration = 0; iteration < 3; iteration++) {
        const predicted = predictedEnemy(enemy, history, time);
        time = segmentHitTime(predicted.x, predicted.y, segment);
      }
      const predicted = predictedEnemy(enemy, history, time);
      if (pointSegmentDistanceSquared(predicted.x, predicted.y, segment) > 18.8 * 18.8) continue;
      const score = 130 - time * 20 - segment.bounces * 6 + (3 - enemy.hp) * 14 -
        Math.sqrt(distanceSquared(observation.self.x, observation.self.y, enemy.x, enemy.y)) * 0.015;
      if (!best || score > best.score) {
        best = { angle, score, enemyId: enemy.id, time, bounces: segment.bounces };
      }
      break;
    }
  }
  return best;
}

function addShotAngle(candidates, seen, angle, spread) {
  const offsets = spread ? [-0.022, 0, 0.022] : [0];
  for (const offset of offsets) {
    const normalized = normalizeAngle(angle + offset);
    const key = Math.round(normalized * 1000);
    if (seen.has(key)) continue;
    seen.add(key);
    candidates.push(normalized);
  }
}

function addMirrorAngle(candidates, seen, self, target, axis, coordinate, low, high) {
  const mirroredX = axis === 'x' ? coordinate * 2 - target.x : target.x;
  const mirroredY = axis === 'y' ? coordinate * 2 - target.y : target.y;
  const origin = axis === 'x' ? self.x : self.y;
  const denominator = axis === 'x' ? mirroredX - self.x : mirroredY - self.y;
  if (Math.abs(denominator) < 1e-8) return;
  const t = (coordinate - origin) / denominator;
  if (t <= 0.001 || t >= 0.999) return;
  const hitX = self.x + (mirroredX - self.x) * t;
  const hitY = self.y + (mirroredY - self.y) * t;
  const transverse = axis === 'x' ? hitY : hitX;
  if (transverse < low - BULLET_RADIUS || transverse > high + BULLET_RADIUS) return;
  addShotAngle(candidates, seen, Math.atan2(mirroredY - self.y, mirroredX - self.x), false);
}

function findBestShot(observation, target, baseMove) {
  const candidates = [];
  const seen = new Set();
  const self = observation.self;

  for (const enemy of observation.enemies) {
    const history = memory.enemies[enemy.id];
    addShotAngle(candidates, seen, leadAngle(observation, enemy, history), true);
  }

  const predictionTimes = [0.55, 1.1];
  for (const time of predictionTimes) {
    const predicted = predictedEnemy(target.enemy, target.history, time);
    addMirrorAngle(candidates, seen, self, predicted, 'x', BULLET_RADIUS, -Infinity, Infinity);
    addMirrorAngle(candidates, seen, self, predicted, 'x', observation.map.width - BULLET_RADIUS, -Infinity, Infinity);
    addMirrorAngle(candidates, seen, self, predicted, 'y', BULLET_RADIUS, -Infinity, Infinity);
    addMirrorAngle(candidates, seen, self, predicted, 'y', observation.map.height - BULLET_RADIUS, -Infinity, Infinity);
    for (const wall of observation.map.obstacles) {
      if (wall.width <= wall.height) {
        addMirrorAngle(candidates, seen, self, predicted, 'x', wall.x, wall.y, wall.y + wall.height);
        addMirrorAngle(candidates, seen, self, predicted, 'x', wall.x + wall.width, wall.y, wall.y + wall.height);
      } else {
        addMirrorAngle(candidates, seen, self, predicted, 'y', wall.y, wall.x, wall.x + wall.width);
        addMirrorAngle(candidates, seen, self, predicted, 'y', wall.y + wall.height, wall.x, wall.x + wall.width);
      }
    }
  }

  const direct = leadAngle(observation, target.enemy, target.history);
  for (let offset = -0.12; offset <= 0.1201; offset += 0.03) {
    addShotAngle(candidates, seen, direct + offset, false);
  }

  let best = null;
  for (const angle of candidates) {
    const result = evaluateShot(observation, angle, baseMove);
    if (result && result.bounces <= 1 && (!best || result.score > best.score)) best = result;
  }
  return best;
}

function updateShot(observation, target, baseMove) {
  if (!target) {
    memory.shot = null;
    return null;
  }
  if (observation.self.cooldown > 0.12) return memory.shot;
  const changed = memory.shotTargetId !== target.enemy.id;
  if (!changed && memory.shotSearchTick >= 0 && observation.tick - memory.shotSearchTick < 3) return memory.shot;
  memory.shotSearchTick = observation.tick;
  memory.shotTargetId = target.enemy.id;
  memory.shot = findBestShot(observation, target, baseMove);
  return memory.shot;
}

function advanceBullet(observation, bullet) {
  return traceBullet(bullet.x, bullet.y, bullet.vx, bullet.vy, TICK_DT, observation.map, 2, false);
}

function bulletCouldThreaten(bullet, self) {
  const dx = bullet.x - self.x;
  const dy = bullet.y - self.y;
  const distanceSquaredNow = dx * dx + dy * dy;
  if (distanceSquaredNow < 120 * 120) return true;
  const speedSquared = bullet.vx * bullet.vx + bullet.vy * bullet.vy;
  if (speedSquared < 1) return false;
  const time = clamp(-(dx * bullet.vx + dy * bullet.vy) / speedSquared, 0, 0.5);
  const closestX = dx + bullet.vx * time;
  const closestY = dy + bullet.vy * time;
  return closestX * closestX + closestY * closestY < 48 * 48;
}

function buildBulletPaths(observation) {
  const bullets = [];
  for (const bullet of observation.bullets) {
    if (!bulletCouldThreaten(bullet, observation.self)) continue;
    const distance = Math.sqrt(distanceSquared(bullet.x, bullet.y, observation.self.x, observation.self.y));
    if (distance <= 260) bullets.push({ bullet, distance });
  }
  bullets.sort((a, b) => a.distance - b.distance);
  const paths = [];
  for (const entry of bullets.slice(0, 18)) {
    let bullet = { x: entry.bullet.x, y: entry.bullet.y, vx: entry.bullet.vx, vy: entry.bullet.vy };
    const segments = [];
    for (let tick = 0; tick < DODGE_TICKS; tick++) {
      const start = { x: bullet.x, y: bullet.y };
      const advanced = advanceBullet(observation, bullet);
      bullet = { x: advanced.x, y: advanced.y, vx: advanced.vx, vy: advanced.vy };
      segments.push({ x1: start.x, y1: start.y, x2: bullet.x, y2: bullet.y });
    }
    paths.push(segments);
  }
  return paths;
}

function bulletThreat(observation, paths) {
  for (const path of paths) {
    for (const segment of path) {
      if (pointSegmentDistanceSquared(observation.self.x, observation.self.y, segment) < 30 * 30) return true;
    }
  }
  return false;
}

function actionCandidates(base) {
  const candidates = [base];
  for (const move of ['stop', 'forward', 'backward']) {
    candidates.push({ move, turn: base.turn, turnAmount: base.turnAmount, fire: false });
    candidates.push({ move, turn: 'left', turnAmount: 1, fire: false });
    candidates.push({ move, turn: 'right', turnAmount: 1, fire: false });
  }
  candidates.push({ move: 'stop', turn: 'none', turnAmount: 0, fire: false });
  return candidates;
}

function chooseDodge(observation, base) {
  const paths = buildBulletPaths(observation);
  if (!bulletThreat(observation, paths)) return { action: base, danger: 0 };

  let bestAction = base;
  let bestScore = Infinity;
  for (const action of actionCandidates(base)) {
    let x = observation.self.x;
    let y = observation.self.y;
    let angle = observation.self.angle;
    let danger = 0;
    let blocked = 0;
    for (let tick = 0; tick < DODGE_TICKS; tick++) {
      const turnStep = MAX_TURN_STEP * (action.turnAmount === undefined ? 1 : action.turnAmount);
      if (action.turn === 'left') angle = normalizeAngle(angle - turnStep);
      if (action.turn === 'right') angle = normalizeAngle(angle + turnStep);
      const direction = action.move === 'forward' ? 1 : action.move === 'backward' ? -1 : 0;
      const previousX = x;
      const previousY = y;
      if (direction !== 0) {
        const nextX = x + Math.cos(angle) * TANK_SPEED * TICK_DT * direction;
        const nextY = y + Math.sin(angle) * TANK_SPEED * TICK_DT * direction;
        if (canOccupy(observation, nextX, nextY)) {
          x = nextX;
          y = nextY;
        } else {
          blocked++;
        }
      }
      const tankSegment = { x1: previousX, y1: previousY, x2: x, y2: y };
      for (const path of paths) {
        const bulletSegment = path[tick];
        if (segmentsDistanceSquared(tankSegment, bulletSegment) < 20.2 * 20.2) {
          danger += 1 - tick / DODGE_TICKS;
        }
      }
    }
    const score = danger * 100 + blocked * 0.35 + (action === base ? 0 : 0.05);
    if (score < bestScore) {
      bestScore = score;
      bestAction = action;
    }
  }
  return { action: bestAction, danger: bestScore / 100 };
}

function adjustBlockedMove(observation, action) {
  if (action.move === 'stop') return action;
  const turnStep = MAX_TURN_STEP * (action.turnAmount === undefined ? 1 : action.turnAmount);
  let angle = observation.self.angle;
  if (action.turn === 'left') angle = normalizeAngle(angle - turnStep);
  if (action.turn === 'right') angle = normalizeAngle(angle + turnStep);
  const direction = action.move === 'forward' ? 1 : -1;
  const x = observation.self.x + Math.cos(angle) * TANK_SPEED * TICK_DT * direction;
  const y = observation.self.y + Math.sin(angle) * TANK_SPEED * TICK_DT * direction;
  if (canOccupy(observation, x, y)) return action;
  const opposite = action.move === 'forward' ? 'backward' : 'forward';
  const otherX = observation.self.x - Math.cos(angle) * TANK_SPEED * TICK_DT * direction;
  const otherY = observation.self.y - Math.sin(angle) * TANK_SPEED * TICK_DT * direction;
  if (canOccupy(observation, otherX, otherY)) return { ...action, move: opposite };
  return { ...action, move: 'stop' };
}

function nextAngle(observation, action) {
  const turnStep = MAX_TURN_STEP * (action.turnAmount === undefined ? 1 : action.turnAmount);
  if (action.turn === 'left') return normalizeAngle(observation.self.angle - turnStep);
  if (action.turn === 'right') return normalizeAngle(observation.self.angle + turnStep);
  return observation.self.angle;
}

function ensureMemory(observation) {
  const key = mapKey(observation.map);
  if (!memory || memory.tick > observation.tick || memory.mapKey !== key) {
    memory = {
      tick: -1,
      mapKey: key,
      grid: buildGrid(observation.map),
      selfAngle: observation.self.angle,
      enemies: {},
      path: [],
      pathGoal: null,
      pathTargetId: null,
      pathTick: -100,
      shot: null,
      shotTargetId: null,
      shotSearchTick: -100,
      postShotTick: null,
      postShotAngle: 0,
      postShotSign: 1,
    };
  }
  memory.tick = observation.tick;
  memory.selfAngle = observation.self.angle;
  updateEnemyHistory(observation);
}

function decide(observation) {
  ensureMemory(observation);

  if (memory.postShotTick !== null && observation.tick >= memory.postShotTick && observation.tick - memory.postShotTick < 10) {
    const escapeAngle = memory.postShotAngle + memory.postShotSign * Math.PI / 2;
    let escapeAction = adjustBlockedMove(observation, makeAction(escapeAngle, 'forward'));
    escapeAction = chooseDodge(observation, escapeAction).action;
    escapeAction.fire = false;
    if (escapeAction.turnAmount !== undefined) escapeAction.turnAmount = clamp(escapeAction.turnAmount, 0, 1);
    return escapeAction;
  }

  const target = selectTarget(observation);
  if (!target) return { move: 'stop', turn: 'none', fire: false };

  let pathAngle = leadAngle(observation, target.enemy, target.history);
  if (!target.visible) {
    const waypoint = updatePath(observation, target);
    pathAngle = Math.atan2(waypoint.y - observation.self.y, waypoint.x - observation.self.x);
  }

  let baseMove = 'stop';
  if (target.visible) {
    if (target.distance > 350) baseMove = 'forward';
    else if (target.distance < 125) baseMove = 'backward';
  } else {
    baseMove = 'forward';
  }

  const shot = updateShot(observation, target, baseMove === 'forward' ? 1 : baseMove === 'backward' ? -1 : 0);
  let desiredAngle = pathAngle;
  let move = baseMove;

  if (target.visible) {
    desiredAngle = shot && observation.self.cooldown <= 0.12 ? shot.angle : leadAngle(observation, target.enemy, target.history);
  } else if (shot && observation.self.cooldown <= 0.12) {
    desiredAngle = shot.angle;
    const pathDifference = Math.abs(angleDifference(pathAngle, shot.angle));
    if (pathDifference < 1.05) move = 'forward';
    else if (pathDifference > 2.1) move = 'backward';
    else move = 'stop';
  }

  let action = makeAction(desiredAngle, move);
  if (!target.visible && !(shot && observation.self.cooldown <= 0.12)) {
    if (Math.abs(angleDifference(pathAngle, nextAngle(observation, action))) > 0.58) action.move = 'stop';
  }
  action = adjustBlockedMove(observation, action);

  const dodge = chooseDodge(observation, action);
  action = dodge.action;
  action.fire = false;

  if (dodge.danger <= 0.001 && shot &&
      observation.self.cooldown <= TICK_DT + 1e-9 &&
      Math.abs(angleDifference(shot.angle, nextAngle(observation, action))) < 0.028 && muzzleClear(observation, shot.angle)) {
    action.fire = true;
    memory.shot = null;
    memory.shotSearchTick = -100;
    memory.postShotTick = observation.tick;
    memory.postShotAngle = shot.angle;
    const leftX = observation.self.x + Math.cos(shot.angle + Math.PI / 2) * 36;
    const leftY = observation.self.y + Math.sin(shot.angle + Math.PI / 2) * 36;
    const rightX = observation.self.x + Math.cos(shot.angle - Math.PI / 2) * 36;
    const rightY = observation.self.y + Math.sin(shot.angle - Math.PI / 2) * 36;
    const leftClear = canOccupy(observation, leftX, leftY);
    const rightClear = canOccupy(observation, rightX, rightY);
    memory.postShotSign = leftClear && !rightClear ? -1 : rightClear && !leftClear ? 1 : observation.tick % 2 === 0 ? 1 : -1;
  }

  if (!Number.isFinite(action.turnAmount) && action.turnAmount !== undefined) action.turnAmount = 1;
  if (action.turnAmount !== undefined) action.turnAmount = clamp(action.turnAmount, 0, 1);
  return action;
}

// Move one-time JIT work out of the 20ms decision budget.
warmupDecide();
function warmupDecide() {
  const map = {
    width: 960,
    height: 640,
    obstacles: [
      { x: 200, y: 0, width: 6, height: 150, kind: 'steel' },
      { x: 200, y: 250, width: 6, height: 200, kind: 'steel' },
      { x: 0, y: 300, width: 150, height: 6, kind: 'steel' },
      { x: 400, y: 150, width: 160, height: 6, kind: 'steel' },
      { x: 700, y: 250, width: 6, height: 160, kind: 'steel' },
      { x: 350, y: 420, width: 180, height: 6, kind: 'steel' },
    ],
  };
  decide({
    tick: 0,
    map,
    self: { x: 100, y: 100, angle: 0, hp: 3, cooldown: 0 },
    enemies: [{ id: 'warmup', x: 400, y: 100, angle: Math.PI, hp: 3 }],
    bullets: [{ id: 'warmup-shot', x: 150, y: 100, vx: -300, vy: 0, ownerId: 'warmup' }],
  });
  decide({
    tick: 20,
    map,
    self: { x: 130, y: 130, angle: 0.5, hp: 3, cooldown: 0 },
    enemies: [{ id: 'warmup', x: 430, y: 110, angle: Math.PI, hp: 2 }],
    bullets: [
      { id: 'warmup-shot-2', x: 180, y: 130, vx: -300, vy: 0, ownerId: 'warmup' },
      { id: 'warmup-shot-3', x: 500, y: 300, vx: -220, vy: -160, ownerId: 'warmup' },
    ],
  });
}
