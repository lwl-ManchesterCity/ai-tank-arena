var botState = {
  tick: -1,
  enemies: {},
  selfX: null,
  selfY: null,
  stuck: 0
};

function decide(observation) {
  try {
    var o = observation || {};
    var self = o.self || {};
    var map = o.map || {};

    function number(value, fallback) {
      return typeof value === "number" && isFinite(value) ? value : fallback;
    }

    function clamp(value, min, max) {
      return Math.max(min, Math.min(max, value));
    }

    function angleDiff(a, b) {
      return Math.atan2(Math.sin(a - b), Math.cos(a - b));
    }

    function distance(x1, y1, x2, y2) {
      var dx = x1 - x2;
      var dy = y1 - y2;
      return Math.sqrt(dx * dx + dy * dy);
    }

    var width = clamp(number(map.width, 960), 80, 10000);
    var height = clamp(number(map.height, 640), 80, 10000);
    var x = clamp(number(self.x, width / 2), 0, width);
    var y = clamp(number(self.y, height / 2), 0, height);
    var angle = number(self.angle, 0);
    angle = Math.atan2(Math.sin(angle), Math.cos(angle));
    var tick = number(o.tick, 0);
    var hp = number(self.hp, 3);

    if (tick < botState.tick || (tick === 0 && botState.tick >= 0) || tick - botState.tick > 90) {
      botState = {
        tick: -1,
        enemies: {},
        selfX: null,
        selfY: null,
        stuck: 0
      };
    }

    var obstacles = [];
    var inputObstacles = Array.isArray(map.obstacles) ? map.obstacles : [];
    var i;

    for (i = 0; i < Math.min(inputObstacles.length, 64); i++) {
      var item = inputObstacles[i];
      if (!item) continue;

      var bx = number(item.x, 0);
      var by = number(item.y, 0);
      var bw = number(item.width, 0);
      var bh = number(item.height, 0);

      if (bw > 0 && bh > 0) {
        obstacles.push({ x: bx, y: by, w: bw, h: bh });
      }
    }

    function rayBox(px, py, vx, vy, box, padding) {
      var left = box.x - padding;
      var right = box.x + box.w + padding;
      var top = box.y - padding;
      var bottom = box.y + box.h + padding;
      var tx1 = -Infinity;
      var tx2 = Infinity;
      var ty1 = -Infinity;
      var ty2 = Infinity;
      var temp;

      if (Math.abs(vx) < 1e-9) {
        if (px < left || px > right) return null;
      } else {
        tx1 = (left - px) / vx;
        tx2 = (right - px) / vx;
        if (tx1 > tx2) {
          temp = tx1;
          tx1 = tx2;
          tx2 = temp;
        }
      }

      if (Math.abs(vy) < 1e-9) {
        if (py < top || py > bottom) return null;
      } else {
        ty1 = (top - py) / vy;
        ty2 = (bottom - py) / vy;
        if (ty1 > ty2) {
          temp = ty1;
          ty1 = ty2;
          ty2 = temp;
        }
      }

      var enter = Math.max(tx1, ty1);
      var exit = Math.min(tx2, ty2);

      if (exit < Math.max(enter, 0) || enter < 1e-7) return null;

      return {
        t: enter,
        flipX: tx1 >= ty1 - 1e-7,
        flipY: ty1 >= tx1 - 1e-7
      };
    }

    function trace(px, py, vx, vy, duration) {
      var segments = [];
      var elapsed = 0;

      // Bounded lookahead is a computational budget, not a bullet lifetime
      // or a limit on how many times a real bullet may bounce.
      for (var bounce = 0; bounce < 12 && elapsed < duration; bounce++) {
        var remaining = duration - elapsed;
        var best = remaining;
        var flipX = false;
        var flipY = false;
        var hit = false;

        var tx = vx > 1e-9
          ? (width - 3 - px) / vx
          : vx < -1e-9 ? (3 - px) / vx : Infinity;

        var ty = vy > 1e-9
          ? (height - 3 - py) / vy
          : vy < -1e-9 ? (3 - py) / vy : Infinity;

        if (tx >= 0 && tx < best) {
          best = tx;
          flipX = true;
          hit = true;
        }

        if (ty >= 0 && ty < best - 1e-7) {
          best = ty;
          flipX = false;
          flipY = true;
          hit = true;
        } else if (hit && Math.abs(ty - best) < 1e-7) {
          flipY = true;
        }

        for (var k = 0; k < obstacles.length; k++) {
          var collision = rayBox(px, py, vx, vy, obstacles[k], 3);
          if (!collision) continue;

          if (collision.t < best - 1e-7) {
            best = collision.t;
            flipX = collision.flipX;
            flipY = collision.flipY;
            hit = true;
          } else if (hit && Math.abs(collision.t - best) < 1e-7) {
            flipX = flipX || collision.flipX;
            flipY = flipY || collision.flipY;
          }
        }

        segments.push({
          x: px,
          y: py,
          vx: vx,
          vy: vy,
          start: elapsed,
          end: elapsed + best,
          bounce: bounce
        });

        px += vx * best;
        py += vy * best;
        elapsed += best;

        if (!hit) break;

        if (flipX) vx = -vx;
        if (flipY) vy = -vy;

        var advance = Math.min(0.00001, duration - elapsed);
        px += vx * advance;
        py += vy * advance;
        elapsed += advance;
      }

      segments.truncated = elapsed < duration && segments.length === 12;
      return segments;
    }

    function clearLine(x1, y1, x2, y2, padding) {
      var vx = x2 - x1;
      var vy = y2 - y1;

      for (var k = 0; k < obstacles.length; k++) {
        var box = obstacles[k];
        if (x1 >= box.x - padding && x1 <= box.x + box.w + padding &&
            y1 >= box.y - padding && y1 <= box.y + box.h + padding) return false;
        var hit = rayBox(x1, y1, vx, vy, box, padding);
        if (hit && hit.t < 1) return false;
      }

      return true;
    }

    function clearance(px, py) {
      var result = Math.min(px, py, width - px, height - py);

      for (var k = 0; k < obstacles.length; k++) {
        var box = obstacles[k];
        var dx = Math.max(box.x - px, 0, px - box.x - box.w);
        var dy = Math.max(box.y - py, 0, py - box.y - box.h);
        var d = Math.sqrt(dx * dx + dy * dy);

        if (dx === 0 && dy === 0) {
          d = -Math.min(
            px - box.x,
            box.x + box.w - px,
            py - box.y,
            box.y + box.h - py
          );
        }

        result = Math.min(result, d);
      }

      return result;
    }

    function closestOnSegment(segment, px, py, vx, vy) {
      var rx = segment.x - (px + vx * segment.start);
      var ry = segment.y - (py + vy * segment.start);
      var rvx = segment.vx - vx;
      var rvy = segment.vy - vy;
      var speedSquared = rvx * rvx + rvy * rvy;
      var localTime = speedSquared > 1e-9
        ? clamp(
            -(rx * rvx + ry * rvy) / speedSquared,
            0,
            segment.end - segment.start
          )
        : 0;

      var dx = rx + rvx * localTime;
      var dy = ry + rvy * localTime;

      return {
        distance: Math.sqrt(dx * dx + dy * dy),
        time: segment.start + localTime
      };
    }

    function bulletDanger(paths, px, py, vx, vy) {
      var total = 0;

      for (var p = 0; p < paths.length; p++) {
        var path = paths[p];
        var worst = 0;

        for (var k = 0; k < path.length; k++) {
          var closest = closestOnSegment(path[k], px, py, vx, vy);
          var risk = Math.max(0, 70 - closest.distance) / 70;
          risk *= risk;
          risk *= 1.5 - Math.min(1, closest.time / 1.4) * 0.5;
          worst = Math.max(worst, risk);
        }

        total += worst;
      }

      return total;
    }

    var enemies = [];
    var newEnemyMemory = {};
    var inputEnemies = Array.isArray(o.enemies) ? o.enemies : [];

    for (i = 0; i < Math.min(inputEnemies.length, 32); i++) {
      var enemy = inputEnemies[i];
      if (!enemy ||
          typeof enemy.x !== "number" ||
          typeof enemy.y !== "number" ||
          !isFinite(enemy.x) ||
          !isFinite(enemy.y) ||
          number(enemy.hp, 1) <= 0) {
        continue;
      }

      var id = typeof enemy.id === "string" ? enemy.id : "enemy_" + i;
      var key = "$" + id;
      var previous = botState.enemies[key];
      var evx = 0;
      var evy = 0;

      if (previous && tick > previous.tick && tick - previous.tick <= 30) {
        var elapsed = (tick - previous.tick) / 30;
        evx = (enemy.x - previous.x) / elapsed;
        evy = (enemy.y - previous.y) / elapsed;

        var enemySpeed = Math.sqrt(evx * evx + evy * evy);
        if (enemySpeed > 90) {
          evx *= 90 / enemySpeed;
          evy *= 90 / enemySpeed;
        }
      } else if (previous && tick === previous.tick) {
        evx = number(previous.vx, 0);
        evy = number(previous.vy, 0);
      }

      newEnemyMemory[key] = {
        x: enemy.x,
        y: enemy.y,
        vx: evx,
        vy: evy,
        tick: tick
      };

      enemies.push({
        x: enemy.x,
        y: enemy.y,
        vx: evx,
        vy: evy,
        angle: number(enemy.angle, 0),
        hp: number(enemy.hp, 3)
      });
    }

    botState.enemies = newEnemyMemory;

    var paths = [];
    var inputBullets = Array.isArray(o.bullets) ? o.bullets : [];

    // Simulate the nearest observable bullets first, with a fixed work budget.
    var nearbyBullets = [];
    for (i = 0; i < Math.min(inputBullets.length, 256); i++) {
      var candidateBullet = inputBullets[i];
      if (!candidateBullet || typeof candidateBullet.x !== "number" ||
          typeof candidateBullet.y !== "number" || !isFinite(candidateBullet.x) ||
          !isFinite(candidateBullet.y)) continue;
      var dxBullet = candidateBullet.x - x;
      var dyBullet = candidateBullet.y - y;
      var bvx = number(candidateBullet.vx, 0);
      var bvy = number(candidateBullet.vy, 0);
      var bsq = bvx * bvx + bvy * bvy;
      var arrival = bsq > 1 ? clamp(-(dxBullet * bvx + dyBullet * bvy) / bsq, 0, 1.4) : 0;
      var nearX = dxBullet + bvx * arrival;
      var nearY = dyBullet + bvy * arrival;
      // Retain nearby ricochets as well as distant bullets heading towards us.
      var bd = Math.min(dxBullet * dxBullet + dyBullet * dyBullet,
        nearX * nearX + nearY * nearY + arrival * 12000);
      var insertAt = nearbyBullets.length;
      while (insertAt > 0 && nearbyBullets[insertAt - 1].distance > bd) insertAt--;
      if (insertAt < 8) {
        nearbyBullets.splice(insertAt, 0, { bullet: candidateBullet, distance: bd });
        if (nearbyBullets.length > 8) nearbyBullets.pop();
      }
    }
    for (i = 0; i < nearbyBullets.length; i++) {
      var bullet = nearbyBullets[i].bullet;

      if (!bullet ||
          typeof bullet.x !== "number" ||
          typeof bullet.y !== "number" ||
          typeof bullet.vx !== "number" ||
          typeof bullet.vy !== "number" ||
          !isFinite(bullet.x) ||
          !isFinite(bullet.y) ||
          !isFinite(bullet.vx) ||
          !isFinite(bullet.vy)) {
        continue;
      }

      var bulletSpeed = Math.sqrt(
        bullet.vx * bullet.vx + bullet.vy * bullet.vy
      );

      if (bulletSpeed < 1 || bulletSpeed > 5000) continue;

      paths.push(trace(
        bullet.x,
        bullet.y,
        bullet.vx * 300 / bulletSpeed,
        bullet.vy * 300 / bulletSpeed,
        1.4
      ));
    }

    var estimatedBulletSpeed = 300;
    var target = null;
    var targetScore = -Infinity;

    for (i = 0; i < enemies.length; i++) {
      var candidate = enemies[i];
      var d = distance(x, y, candidate.x, candidate.y);
      var facing = Math.cos(angleDiff(
        Math.atan2(y - candidate.y, x - candidate.x),
        candidate.angle
      ));
      var visible = clearLine(x, y, candidate.x, candidate.y, 0);

      var score = 250 / (d + 100) +
        (4 - candidate.hp) * 0.18 +
        Math.max(0, facing) * 0.22 +
        (visible ? 0.45 : 0);

      if (score > targetScore) {
        targetScore = score;
        target = candidate;
      }
    }

    if (botState.selfX !== null &&
        tick > botState.tick &&
        tick - botState.tick <= 5) {
      var moved = distance(x, y, botState.selfX, botState.selfY);

      if (botState.lastMove !== "stop" && moved < 0.5) {
        botState.stuck = Math.min(90, botState.stuck + 1);
      } else if (moved >= 0.5) {
        botState.stuck = Math.max(0, botState.stuck - 2);
      }
    }

    botState.selfX = x;
    botState.selfY = y;
    botState.tick = tick;

    var aimAngle = angle;
    var shootable = false;
    var directShot = false;

    if (target) {
      var relX = target.x - x;
      var relY = target.y - y;
      var qa = target.vx * target.vx +
        target.vy * target.vy -
        estimatedBulletSpeed * estimatedBulletSpeed;
      var qb = 2 * (relX * target.vx + relY * target.vy);
      var qc = relX * relX + relY * relY;
      var flightTime = Math.sqrt(qc) / estimatedBulletSpeed;
      var discriminant = qb * qb - 4 * qa * qc;

      if (discriminant >= 0 && Math.abs(qa) > 1e-6) {
        var root1 = (-qb - Math.sqrt(discriminant)) / (2 * qa);
        var root2 = (-qb + Math.sqrt(discriminant)) / (2 * qa);
        var intercept = root1 > 0
          ? root1
          : root2 > 0 ? root2 : flightTime;

        if (intercept > 0 && intercept < 3) {
          flightTime = intercept;
        }
      }

      var predictedX = clamp(target.x + target.vx * flightTime, 0, width);
      var predictedY = clamp(target.y + target.vy * flightTime, 0, height);
      var predictedDistance = distance(x, y, predictedX, predictedY);
      aimAngle = Math.atan2(predictedY - y, predictedX - x);

      if (clearLine(x, y, predictedX, predictedY, 3)) {
        shootable = true;
        directShot = true;
      } else {
        var surfaces = [
          { axis: "x", value: 3 },
          { axis: "x", value: width - 3 },
          { axis: "y", value: 3 },
          { axis: "y", value: height - 3 }
        ];

        // Limit expensive trajectory searches per frame. Rotate through
        // obstacles deterministically so that all can still be considered.
        var bounceObstacleCount = Math.min(obstacles.length, 1);
        var bounceStart = obstacles.length
          ? Math.floor(Math.max(0, tick) / 6) % obstacles.length
          : 0;
        for (i = 0; i < bounceObstacleCount; i++) {
          var surfaceBox = obstacles[(bounceStart + i) % obstacles.length];
          surfaces.push(
            { axis: "x", value: surfaceBox.x - 3 },
            { axis: "x", value: surfaceBox.x + surfaceBox.w + 3 },
            { axis: "y", value: surfaceBox.y - 3 },
            { axis: "y", value: surfaceBox.y + surfaceBox.h + 3 }
          );
        }

        var bestBounceScore = Infinity;

        for (i = 0; i < surfaces.length; i++) {
          var surface = surfaces[i];
          var mirrorX = surface.axis === "x"
            ? 2 * surface.value - predictedX
            : predictedX;
          var mirrorY = surface.axis === "y"
            ? 2 * surface.value - predictedY
            : predictedY;
          var candidateAngle = Math.atan2(mirrorY - y, mirrorX - x);

          var shotPath = trace(
            x,
            y,
            Math.cos(candidateAngle) * estimatedBulletSpeed,
            Math.sin(candidateAngle) * estimatedBulletSpeed,
            3
          );

          var hitTime = Infinity;
          var selfHitTime = Infinity;

          for (var j = 0; j < shotPath.length; j++) {
            var shotSegment = shotPath[j];
            var enemyClosest = closestOnSegment(
              shotSegment,
              target.x,
              target.y,
              target.vx,
              target.vy
            );

            if (enemyClosest.distance <= 20) {
              hitTime = Math.min(hitTime, enemyClosest.time);
            }

            if (shotSegment.bounce > 0) {
              var selfClosest = closestOnSegment(shotSegment, x, y, 0, 0);
              if (selfClosest.distance < 35) {
                selfHitTime = Math.min(selfHitTime, selfClosest.time);
              }
            }
          }

          if (!shotPath.truncated && hitTime < Infinity &&
              hitTime < selfHitTime &&
              shotPath.length > 1) {
            var bounceScore = hitTime +
              Math.abs(angleDiff(candidateAngle, angle)) * 0.2;

            if (bounceScore < bestBounceScore) {
              bestBounceScore = bounceScore;
              aimAngle = candidateAngle;
              shootable = true;
            }
          }
        }
      }
    }

    // Pick a reachable wall corner as a local waypoint when the target is
    // occluded. Recompute from the observed map; no fixed spawn assumptions.
    var waypoint = null;
    if (target && !clearLine(x, y, target.x, target.y, 17)) {
      var waypointScore = Infinity;
      var waypointCount = Math.min(obstacles.length, 12);
      var waypointStart = obstacles.length ? Math.floor(Math.max(0, tick) / 12) % obstacles.length : 0;
      for (i = 0; i < waypointCount; i++) {
        var wall = obstacles[(waypointStart + i) % obstacles.length];
        var corners = [
          [wall.x - 25, wall.y - 25], [wall.x + wall.w + 25, wall.y - 25],
          [wall.x - 25, wall.y + wall.h + 25], [wall.x + wall.w + 25, wall.y + wall.h + 25]
        ];
        for (var ci = 0; ci < corners.length; ci++) {
          var wx = corners[ci][0], wy = corners[ci][1];
          if (clearance(wx, wy) < 20 || !clearLine(x, y, wx, wy, 17)) continue;
          var ws = distance(x, y, wx, wy) + distance(wx, wy, target.x, target.y);
          if (!clearLine(wx, wy, target.x, target.y, 17)) ws += 120;
          if (ws < waypointScore) { waypointScore = ws; waypoint = { x: wx, y: wy }; }
        }
      }
    }

    var bestHeading = angle;
    var bestMovementScore = -Infinity;
    var currentClearance = clearance(x, y);
    var immediateDanger = bulletDanger(paths, x, y, 0, 0);

    for (i = 0; i < 12; i++) {
      var heading = i * Math.PI / 6;
      var vx = Math.cos(heading) * 90;
      var vy = Math.sin(heading) * 90;
      var futureX = x + vx * 0.65;
      var futureY = y + vy * 0.65;
      var futureClearance = clearance(futureX, futureY);
      var middleClearance = clearance(x + vx * 0.32, y + vy * 0.32);
      var movementScore = -bulletDanger(paths, x, y, vx, vy) * 12;

      if (!clearLine(x, y, futureX, futureY, 17)) movementScore -= 12;
      if (futureClearance < 22 || middleClearance < 20) {
        movementScore -= 8 +
          Math.max(0, 22 - Math.min(futureClearance, middleClearance)) * 0.2;
      }

      movementScore += clamp(
        futureClearance - currentClearance,
        -50,
        50
      ) * 0.018;

      movementScore += Math.min(futureClearance, 100) * 0.008;

      if (waypoint) {
        movementScore += (distance(x, y, waypoint.x, waypoint.y) -
          distance(futureX, futureY, waypoint.x, waypoint.y)) * 0.025;
      }
      if (target) {
        var targetDistance = distance(
          futureX,
          futureY,
          target.x,
          target.y
        );
        var desiredDistance = hp <= 1 || enemies.length >= 2 ? 300 : 220;

        movementScore -= Math.abs(targetDistance - desiredDistance) * 0.002;

        if (hp <= 1 &&
            !clearLine(futureX, futureY, target.x, target.y, 0)) {
          movementScore += 0.55;
        }

        movementScore += Math.abs(Math.sin(angleDiff(
          heading,
          Math.atan2(target.y - y, target.x - x)
        ))) * 0.3;
      } else {
        movementScore += (
          Math.cos(heading) * (width / 2 - x) +
          Math.sin(heading) * (height / 2 - y)
        ) * 0.001;
      }

      movementScore -= Math.min(
        Math.abs(angleDiff(heading, angle)),
        Math.abs(angleDiff(heading, angle + Math.PI))
      ) * 0.1;

      if (botState.stuck > 15) {
        movementScore += Math.sin(heading + Math.floor(tick / 45)) * 0.4;
      }

      if (movementScore > bestMovementScore) {
        bestMovementScore = movementScore;
        bestHeading = heading;
      }
    }

    var forwardDiff = angleDiff(bestHeading, angle);
    var backwardDiff = angleDiff(bestHeading, angle + Math.PI);
    var move = Math.abs(forwardDiff) <= Math.abs(backwardDiff)
      ? "forward"
      : "backward";

    var moveDiff = move === "forward" ? forwardDiff : backwardDiff;
    var aimDiff = angleDiff(aimAngle, angle);
    var desiredTurn = target && shootable && !waypoint &&
      immediateDanger < 0.3 &&
      currentClearance > 35 &&
      botState.stuck < 15
      ? aimDiff
      : moveDiff;

    var direction = move === "forward" ? 1 : -1;
    var nextClearance = clearance(
      x + Math.cos(angle) * direction * 25,
      y + Math.sin(angle) * direction * 25
    );

    if (Math.abs(moveDiff) > 0.85 || nextClearance < 18) {
      move = "stop";
      if (immediateDanger > 0.1 ||
          currentClearance < 35 ||
          botState.stuck > 15) {
        desiredTurn = moveDiff;
      }
    }

    // Turn towards the selected heading by at most one tick's turn limit.
    // Use the same partial turn below when predicting movement and firing.
    var turnStep = Math.PI * 1.6 / 30;
    var turn = "none";
    var turnAmount = 0;
    if (Math.abs(desiredTurn) > 0.001) {
      turn = desiredTurn > 0 ? "right" : "left";
      turnAmount = clamp(Math.abs(desiredTurn) / turnStep, 0, 1);
    }
    // Score executable actions, rather than assuming an instantaneous strafe.
    var options = [0, turnStep, -turnStep, clamp(aimDiff, -turnStep, turnStep),
      clamp(moveDiff, -turnStep, turnStep)];
    var chosenScore = -Infinity;
    var chosenDelta = 0;
    var chosenMove = 0;
    for (var ti = 0; ti < options.length; ti++) {
      var delta = options[ti];
      var candidateHeading = angle + delta;
      for (var mi = -1; mi <= 1; mi++) {
        var cvx = Math.cos(candidateHeading) * 90 * mi;
        var cvy = Math.sin(candidateHeading) * 90 * mi;
        var cx = x + cvx * 0.45, cy = y + cvy * 0.45;
        var cclear = clearance(cx, cy);
        if (mi !== 0 && (cclear < 18 || !clearLine(x, y, cx, cy, 17))) continue;
        var value = -bulletDanger(paths, x, y, cvx, cvy) * 16;
        value += mi === 0 ? -0.25 : 0.12;
        value += Math.min(cclear, 100) * 0.004;
        if (target) {
          var futureDistance = distance(cx, cy, target.x, target.y);
          var desiredRange = hp <= 1 ? 240 : 200;
          value -= Math.abs(futureDistance - desiredRange) * 0.003;
          if (shootable && !waypoint) value -= Math.abs(angleDiff(aimAngle, candidateHeading)) * 1.3;
          if (futureDistance < 100) value -= (100 - futureDistance) * 0.02;
        }
        if (waypoint) value -= distance(cx, cy, waypoint.x, waypoint.y) * 0.015;
        if (value > chosenScore) { chosenScore = value; chosenDelta = delta; chosenMove = mi; }
      }
    }
    move = chosenMove > 0 ? "forward" : chosenMove < 0 ? "backward" : "stop";
    turn = chosenDelta > 0.001 ? "right" : chosenDelta < -0.001 ? "left" : "none";
    turnAmount = turn === "none" ? 0 : clamp(Math.abs(chosenDelta) / turnStep, 0, 1);
    var firingAngle = angle + (turn === "right" ? turnStep * turnAmount :
      turn === "left" ? -turnStep * turnAmount : 0);
    var stepDirection = move === "forward" ? 1 : move === "backward" ? -1 : 0;
    var moveX = Math.cos(firingAngle) * stepDirection * 3;
    var moveY = Math.sin(firingAngle) * stepDirection * 3;
    var shotX = x;
    var shotY = y;
    var canMove = clearance(x + moveX, y + moveY) >= 17;
    for (i = 0; i < enemies.length && canMove; i++) {
      if (distance(x + moveX, y + moveY, enemies[i].x, enemies[i].y) < 34) {
        canMove = false;
      }
    }
    if (canMove) {
      shotX += moveX;
      shotY += moveY;
    }
    var muzzleX = shotX + Math.cos(firingAngle) * 20.01;
    var muzzleY = shotY + Math.sin(firingAngle) * 20.01;
    var fire = false;

    var muzzleClear = muzzleX >= 3 && muzzleY >= 3 &&
      muzzleX <= width - 3 && muzzleY <= height - 3 &&
      clearLine(shotX, shotY, muzzleX, muzzleY, 3);
    if (target && shootable && muzzleClear && number(self.cooldown, 0) <= 1 / 30) {
      var shotAim = directShot
        ? Math.atan2(predictedY - muzzleY, predictedX - muzzleX)
        : aimAngle;
      var targetDistanceForTolerance = distance(muzzleX, muzzleY, target.x, target.y);
      var tolerance = directShot
        ? clamp(26 / Math.max(1, targetDistanceForTolerance), 0.07, 0.15)
        : clamp(16 / Math.max(1, targetDistanceForTolerance), 0.025, 0.12);

      if (Math.abs(angleDiff(shotAim, firingAngle)) <= tolerance &&
          (!directShot || clearLine(muzzleX, muzzleY, predictedX, predictedY, 3))) {
        var firedPath = trace(
          muzzleX, muzzleY,
          Math.cos(firingAngle) * estimatedBulletSpeed,
          Math.sin(firingAngle) * estimatedBulletSpeed, 3
        );
        var hitEnemyAt = Infinity;
        var hitSelfAt = Infinity;
        var selfVx = canMove ? moveX * 30 : 0;
        var selfVy = canMove ? moveY * 30 : 0;

        for (i = 0; i < firedPath.length; i++) {
          var firedSegment = firedPath[i];
          for (var e = 0; e < enemies.length; e++) {
            var enemyHit = closestOnSegment(
              firedSegment, enemies[e].x, enemies[e].y,
              enemies[e].vx, enemies[e].vy
            );
            if (enemyHit.distance <= 20) {
              hitEnemyAt = Math.min(hitEnemyAt, enemyHit.time);
            }
          }
          if (firedSegment.bounce > 0) {
            var stationarySelf = closestOnSegment(firedSegment, shotX, shotY, 0, 0);
            var movingSelf = closestOnSegment(firedSegment, shotX, shotY, selfVx, selfVy);
            if (stationarySelf.distance < 35) {
              hitSelfAt = Math.min(hitSelfAt, stationarySelf.time);
            }
            if (movingSelf.distance < 35) {
              hitSelfAt = Math.min(hitSelfAt, movingSelf.time);
            }
          }
        }
        // Direct shots can be worthwhile even when the velocity estimate is
        // uncertain. Bank shots still require a predicted hit before self-risk.
        fire = !firedPath.truncated && (directShot
          ? hitSelfAt === Infinity || hitEnemyAt < hitSelfAt
          : hitEnemyAt < Infinity && hitEnemyAt < hitSelfAt);
      }
    }

    botState.lastMove = move;

    return {
      move: move,
      turn: turn,
      turnAmount: turnAmount,
      fire: fire
    };
  } catch (error) {
    return {
      move: "stop",
      turn: "none",
      fire: false
    };
  }
}
