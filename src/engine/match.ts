import {
  BULLET_RADIUS, BULLET_SPEED, DEFAULT_ACTION, FIRE_COOLDOWN, FIXED_DT, MAP_HEIGHT, MAP_WIDTH,
  MAX_TICKS, MOVE_SPEED, TANK_HP, TANK_RADIUS, TURN_SPEED,
  CONTROL_ZONE, REPAIR_PADS, REPAIR_RADIUS, REPAIR_FIRST_TICK, REPAIR_INTERVAL_TICKS, REPAIR_AMOUNT, BOUNCE_EFFECT_TICKS,
} from '../shared/constants';
import { createObstacles } from '../shared/obstacles';
import type {
  AlgorithmStats, BotDefinition, BulletState, EngineEvent, KillEvent, MatchResult,
  Obstacle, Observation, PublicState, Ruleset, StrategyState, BounceEffect, TankAction, TankState,
} from '../shared/types';
import { parseAction } from './actions';
import { circleIntersectsRect, circlesIntersect, segmentHitsObstacle } from './collision';
import { SeededRandom } from './random';

function emptyStats(): AlgorithmStats {
  return {
    decisions: 0, errors: 0, timeouts: 0, invalidActions: 0, totalExecutionMs: 0,
    averageExecutionMs: 0, executionSamples: 0, distanceTravelled: 0, shots: 0, hits: 0, ricochetHits: 0, damage: 0, damageTaken: 0, selfDamage: 0, selfDestructs: 0, blockedMoveTicks: 0, kills: 0, clutchKills: 0, survivedSeconds: 0,
    controlPoints: 0, repairsCollected: 0,
  };
}

function normalizeAngle(angle: number): number {
  return Math.atan2(Math.sin(angle), Math.cos(angle));
}

export class MatchEngine {
  readonly obstacles: Obstacle[];
  readonly tanks: TankState[];
  readonly stats: Record<string, AlgorithmStats>;
  readonly kills: KillEvent[] = [];
  readonly events: EngineEvent[] = [];
  readonly errors: Record<string, string> = {};
  readonly seed: number;
  readonly mode: 'ffa' | 'duel';
  readonly botIds: string[];
  private readonly strategy?: StrategyState;
  private bounceEffects: BounceEffect[] = [];
  bullets: BulletState[] = [];
  tick = 0;
  status: PublicState['status'] = 'idle';
  winnerId: string | null = null;
  private nextBulletId = 1;
  private peakBullets = 0;
  private readonly initialPositions: Array<{ id: string; x: number; y: number; angle: number }>;
  private readonly random: SeededRandom;

  constructor(bots: BotDefinition[], seed: number, mode: 'ffa' | 'duel' = 'ffa', readonly spawnRotation = 0, readonly ruleset: Ruleset = 'standard') {
    if (bots.length < 2 || bots.length > 4) throw new Error('A match requires 2–4 bots');
    this.seed = seed;
    this.mode = mode;
    const activeBots = mode === 'duel' ? bots.slice(0, 2) : bots;
    this.botIds = activeBots.map((bot) => bot.id);
    this.random = new SeededRandom(seed);
    this.obstacles = createObstacles();
    this.stats = Object.fromEntries(activeBots.map((bot) => [bot.id, emptyStats()]));
    const positions: Array<{ x: number; y: number; angle: number }> = [];
    const clearance = TANK_RADIUS + 12;
    for (let attempt = 0; positions.length < activeBots.length && attempt < 10000; attempt++) {
      const x = this.random.range(clearance, MAP_WIDTH - clearance);
      const y = this.random.range(clearance, MAP_HEIGHT - clearance);
      if (this.obstacles.some((wall) => circleIntersectsRect(x, y, clearance, wall))) continue;
      if (positions.some((other) => Math.hypot(x - other.x, y - other.y) < 160)) continue;
      positions.push({ x, y, angle: this.random.range(-Math.PI, Math.PI) });
    }
    if (positions.length !== activeBots.length) throw new Error('Unable to place tanks safely on this map');
    if (!Number.isInteger(spawnRotation) || spawnRotation < 0 || spawnRotation >= activeBots.length) throw new Error('Invalid spawn rotation');
    this.tanks = activeBots.map((bot, index) => ({
      ...bot, ...positions[(index + spawnRotation) % positions.length], hp: TANK_HP, cooldown: 0, alive: true, action: { ...DEFAULT_ACTION },
    }));
    this.initialPositions = this.tanks.map(({ id, x, y, angle }) => ({ id, x, y, angle }));
    if (ruleset === 'strategy') {
      this.strategy = {
        controlZone: { ...CONTROL_ZONE, holderId: null, contested: false, progressTicks: 0 },
        repairPacks: REPAIR_PADS.map((pad) => ({
          ...pad, radius: REPAIR_RADIUS, available: false, nextSpawnTick: REPAIR_FIRST_TICK,
          respawnIntervalTicks: REPAIR_INTERVAL_TICKS, healAmount: REPAIR_AMOUNT,
        })),
        controlScores: Object.fromEntries(this.botIds.map((id) => [id, 0])),
      };
    }
  }

  setAction(id: string, raw: unknown): boolean {
    const tank = this.tanks.find((candidate) => candidate.id === id);
    if (!tank) return false;
    const parsed = parseAction(raw);
    tank.action = parsed.action;
    this.stats[id].decisions++;
    if (!parsed.valid) this.stats[id].invalidActions++;
    return parsed.valid;
  }

  recordError(id: string, kind: 'errors' | 'timeouts', message: string): void {
    this.stats[id][kind]++;
    this.errors[id] = message;
  }

  recordExecution(id: string, milliseconds: number): void {
    const stats = this.stats[id];
    stats.totalExecutionMs += milliseconds;
    stats.executionSamples++;
    stats.averageExecutionMs = stats.totalExecutionMs / stats.executionSamples;
  }

  observationFor(id: string): Observation {
    const self = this.tanks.find((tank) => tank.id === id)!;
    return {
      tick: this.tick,
      map: { width: MAP_WIDTH, height: MAP_HEIGHT, obstacles: this.obstacles.map((obstacle) => ({ ...obstacle })) },
      self: { x: self.x, y: self.y, angle: self.angle, hp: self.hp, cooldown: self.cooldown },
      enemies: this.tanks.filter((tank) => tank.id !== id && tank.alive).map((tank) => ({
        id: tank.id, x: tank.x, y: tank.y, angle: tank.angle, hp: tank.hp,
      })),
      bullets: this.bullets.map((bullet) => ({ id: String(bullet.id), x: bullet.x, y: bullet.y, vx: bullet.vx, vy: bullet.vy, ownerId: bullet.ownerId })),
      ...(this.strategy ? { strategy: structuredClone(this.strategy), selfId: id } : {}),
    };
  }

  step(rawActions?: Record<string, unknown>): void {
    if (this.status === 'finished') return;
    this.status = 'running';
    if (rawActions) {
      for (const [id, action] of Object.entries(rawActions)) this.setAction(id, action);
    }
    // Phase 1: all living tanks update cooldown, turn, and move before anyone fires.
    for (const tank of this.tanks) {
      if (!tank.alive) continue;
      tank.cooldown = Math.max(0, tank.cooldown - FIXED_DT);
      this.stats[tank.id].survivedSeconds = (this.tick + 1) * FIXED_DT;
      const turnStep = TURN_SPEED * FIXED_DT * (tank.action.turnAmount ?? 1);
      if (tank.action.turn === 'left') tank.angle = normalizeAngle(tank.angle - turnStep);
      if (tank.action.turn === 'right') tank.angle = normalizeAngle(tank.angle + turnStep);
      const direction = tank.action.move === 'forward' ? 1 : tank.action.move === 'backward' ? -1 : 0;
      const nx = tank.x + Math.cos(tank.angle) * MOVE_SPEED * FIXED_DT * direction;
      const ny = tank.y + Math.sin(tank.angle) * MOVE_SPEED * FIXED_DT * direction;
      if (this.canTankOccupy(tank, nx, ny)) {
        this.stats[tank.id].distanceTravelled += Math.hypot(nx - tank.x, ny - tank.y);
        tank.x = nx;
        tank.y = ny;
      } else if (direction !== 0) {
        this.stats[tank.id].blockedMoveTicks++;
      }
    }
    // Phase 2: all living tanks fire from their post-movement positions.
    for (const tank of this.tanks) {
      if (!tank.alive) continue;
      if (tank.action.fire && tank.cooldown <= 0) this.fire(tank);
    }
    this.updateBullets();
    this.tick++;
    if (this.strategy) this.updateStrategy(this.strategy);
    if (this.tanks.filter((tank) => tank.alive).length <= 1 || this.tick >= MAX_TICKS) this.finish();
  }

  private updateStrategy(strategy: StrategyState): void {
    const survivors = this.tanks.filter((tank) => tank.alive);
    const zone = strategy.controlZone;
    const occupants = survivors.filter((tank) => Math.hypot(tank.x - zone.x, tank.y - zone.y) <= zone.radius);
    const holder = occupants.length === 1 ? occupants[0] : undefined;
    zone.contested = occupants.length > 1;
    if (zone.holderId !== (holder?.id ?? null)) zone.progressTicks = 0;
    zone.holderId = holder?.id ?? null;
    if (holder) {
      zone.progressTicks++;
      if (zone.progressTicks >= zone.ticksPerPoint) {
        zone.progressTicks = 0;
        strategy.controlScores[holder.id]++;
        this.stats[holder.id].controlPoints++;
        this.events.push({ type: 'control', tick: this.tick, message: `${holder.name} 控制区域 +1 分` });
      }
    } else {
      zone.progressTicks = 0;
    }

    for (const pack of strategy.repairPacks) {
      if (pack.nextSpawnTick !== null && this.tick >= pack.nextSpawnTick) {
        pack.available = true;
        const next = pack.nextSpawnTick + pack.respawnIntervalTicks;
        pack.nextSpawnTick = next < MAX_TICKS ? next : null;
      }
      if (!pack.available) continue;
      const candidates = survivors.filter((tank) => tank.hp < TANK_HP)
        .map((tank) => ({ tank, distance: Math.hypot(tank.x - pack.x, tank.y - pack.y) }))
        .filter(({ distance }) => distance <= pack.radius)
        .sort((a, b) => a.distance - b.distance);
      const closest = candidates[0];
      // A simultaneous distance tie leaves the pack available until one tank gets closer.
      if (!closest || (candidates[1] && Math.abs(closest.distance - candidates[1].distance) < 1e-6)) continue;
      closest.tank.hp = Math.min(TANK_HP, closest.tank.hp + pack.healAmount);
      this.stats[closest.tank.id].repairsCollected++;
      pack.available = false;
      this.events.push({ type: 'repair', tick: this.tick, message: `${closest.tank.name} 获得修复包 +1 HP` });
    }
  }

  private canTankOccupy(tank: TankState, x: number, y: number): boolean {
    if (x < TANK_RADIUS || y < TANK_RADIUS || x > MAP_WIDTH - TANK_RADIUS || y > MAP_HEIGHT - TANK_RADIUS) return false;
    if (this.obstacles.some((obstacle) => circleIntersectsRect(x, y, TANK_RADIUS, obstacle))) return false;
    return !this.tanks.some((other) => other.id !== tank.id && other.alive && circlesIntersect(x, y, other.x, other.y));
  }

  private fire(tank: TankState): void {
    const x = tank.x + Math.cos(tank.angle) * (TANK_RADIUS + BULLET_RADIUS + 0.01);
    const y = tank.y + Math.sin(tank.angle) * (TANK_RADIUS + BULLET_RADIUS + 0.01);
    // A blocked muzzle cannot spawn a projectile inside a wall or outside the arena.
    if (x < BULLET_RADIUS || y < BULLET_RADIUS || x > MAP_WIDTH - BULLET_RADIUS || y > MAP_HEIGHT - BULLET_RADIUS ||
        this.obstacles.some((wall) => segmentHitsObstacle(tank.x, tank.y, x, y, {
          ...wall, x: wall.x - BULLET_RADIUS, y: wall.y - BULLET_RADIUS,
          width: wall.width + 2 * BULLET_RADIUS, height: wall.height + 2 * BULLET_RADIUS,
        }))) return;
    tank.cooldown = FIRE_COOLDOWN;
    this.bullets.push({
      id: this.nextBulletId++, x, y,
      vx: Math.cos(tank.angle) * BULLET_SPEED, vy: Math.sin(tank.angle) * BULLET_SPEED,
      ownerId: tank.id, bounces: 0,
    });
    this.peakBullets = Math.max(this.peakBullets, this.bullets.length);
    this.stats[tank.id].shots++;
    this.events.push({ type: 'shot', tick: this.tick, message: `${tank.name} 开火` });
  }

  private updateBullets(): void {
    this.bounceEffects = this.bounceEffects.filter((effect) => this.tick - effect.tick < BOUNCE_EFFECT_TICKS);
    const remaining: BulletState[] = [];
    for (const bullet of this.bullets) {
      let time = FIXED_DT;
      let destroyed = false;
      // Process the nearest collision first, including any travel left after a bounce.
      for (let bounce = 0; time > 1e-8 && bounce < 16; bounce++) {
        const dx = bullet.vx * time, dy = bullet.vy * time;
        let first = 1;
        let flipX = false, flipY = false;
        let target: TankState | undefined;
        const boundary = (t: number, xAxis: boolean) => {
          if (t < -1e-9 || t > first + 1e-9) return;
          if (t < first - 1e-9) { first = Math.max(0, t); flipX = false; flipY = false; target = undefined; }
          if (xAxis) flipX = true; else flipY = true;
        };
        if (dx > 0) boundary((MAP_WIDTH - BULLET_RADIUS - bullet.x) / dx, true);
        if (dx < 0) boundary((BULLET_RADIUS - bullet.x) / dx, true);
        if (dy > 0) boundary((MAP_HEIGHT - BULLET_RADIUS - bullet.y) / dy, false);
        if (dy < 0) boundary((BULLET_RADIUS - bullet.y) / dy, false);
        for (const original of this.obstacles) {
          const obstacle = { ...original, x: original.x - BULLET_RADIUS, y: original.y - BULLET_RADIUS,
            width: original.width + 2 * BULLET_RADIUS, height: original.height + 2 * BULLET_RADIUS };
          const tx1 = dx === 0 ? -Infinity : (obstacle.x - bullet.x) / dx;
          const tx2 = dx === 0 ? Infinity : (obstacle.x + obstacle.width - bullet.x) / dx;
          const ty1 = dy === 0 ? -Infinity : (obstacle.y - bullet.y) / dy;
          const ty2 = dy === 0 ? Infinity : (obstacle.y + obstacle.height - bullet.y) / dy;
          if ((dx === 0 && (bullet.x < obstacle.x || bullet.x > obstacle.x + obstacle.width)) ||
              (dy === 0 && (bullet.y < obstacle.y || bullet.y > obstacle.y + obstacle.height))) continue;
          const tx = Math.min(tx1, tx2), ty = Math.min(ty1, ty2);
          const entry = Math.max(tx, ty), exit = Math.min(Math.max(tx1, tx2), Math.max(ty1, ty2));
          if (entry < -1e-9 || entry > exit || entry > first || exit < 0) continue;
          first = Math.max(0, entry); target = undefined;
          flipX = tx >= ty - 1e-9; flipY = ty >= tx - 1e-9;
        }
        for (const tank of this.tanks) {
          if (!tank.alive) continue;
          const ox = bullet.x - tank.x, oy = bullet.y - tank.y;
          const a = dx * dx + dy * dy, b = 2 * (ox * dx + oy * dy);
          const c = ox * ox + oy * oy - (TANK_RADIUS + BULLET_RADIUS) ** 2;
          const disc = b * b - 4 * a * c;
          if (!a || disc < 0) continue;
          const t = c <= 0 ? 0 : (-b - Math.sqrt(disc)) / (2 * a);
          if (t >= 0 && t < first) { first = t; target = tank; flipX = flipY = false; }
        }
        bullet.x += dx * first;
        bullet.y += dy * first;
        if (target) {
          target.hp--;
          if (bullet.ownerId === target.id) this.stats[target.id].selfDamage++;
          else {
            this.stats[bullet.ownerId].hits++;
            this.stats[bullet.ownerId].damage++;
            if ((bullet.bounces ?? 0) > 0) this.stats[bullet.ownerId].ricochetHits = (this.stats[bullet.ownerId].ricochetHits ?? 0) + 1;
          }
          this.stats[target.id].damageTaken++;
          this.events.push({ type: 'hit', tick: this.tick, message: `${this.tanks.find((t) => t.id === bullet.ownerId)!.name} 命中 ${target.name}` });
          if (target.hp <= 0) this.kill(bullet.ownerId, target);
          destroyed = true;
          break;
        }
        if (!flipX && !flipY) break;
        bullet.bounces = (bullet.bounces ?? 0) + 1;
        if (this.bounceEffects.length < 120) {
          this.bounceEffects.push({ x: bullet.x, y: bullet.y, tick: this.tick, flipX, flipY });
        }
        if (flipX) bullet.vx = -bullet.vx;
        if (flipY) bullet.vy = -bullet.vy;
        time *= 1 - first;
        // Move a tiny distance away from the surface to avoid repeat collisions.
        bullet.x += Math.sign(bullet.vx) * 1e-7;
        bullet.y += Math.sign(bullet.vy) * 1e-7;
      }
      if (destroyed) continue;
      remaining.push(bullet);
    }
    this.bullets = remaining;
  }

  private kill(killerId: string, victim: TankState): void {
    victim.hp = 0;
    victim.alive = false;
    victim.action = { ...DEFAULT_ACTION };
    if (killerId === victim.id) this.stats[killerId].selfDestructs++;
    else {
      this.stats[killerId].kills++;
      const killer = this.tanks.find((tank) => tank.id === killerId);
      if (killer && killer.alive && killer.hp === 1) {
        this.stats[killerId].clutchKills = (this.stats[killerId].clutchKills ?? 0) + 1;
      }
    }
    this.kills.push({ tick: this.tick, killerId, victimId: victim.id });
    this.events.push({
      type: 'kill', tick: this.tick,
      message: `${this.tanks.find((tank) => tank.id === killerId)!.name} 击毁 ${victim.name}`,
    });
  }

  private finish(): void {
    this.status = 'finished';
    const alive = this.tanks.filter((tank) => tank.alive);
    const ranked = this.rankedTanks();
    const tied = alive.length > 1 && this.comparePerformance(ranked[0], ranked[1]) === 0;
    this.winnerId = alive.length === 1 ? alive[0].id : alive.length === 0 || tied ? null : ranked[0].id;
    this.events.push({
      type: 'end', tick: this.tick,
      message: this.winnerId ? `${this.tanks.find((tank) => tank.id === this.winnerId)!.name} 获胜` : '平局',
    });
  }

  private comparePerformance(a: TankState, b: TankState): number {
    return Number(b.alive) - Number(a.alive) || b.hp - a.hp || this.stats[b.id].damage - this.stats[a.id].damage ||
      this.stats[b.id].controlPoints - this.stats[a.id].controlPoints || this.stats[b.id].kills - this.stats[a.id].kills;
  }

  private rankedTanks(): TankState[] {
    return [...this.tanks].sort((a, b) => this.comparePerformance(a, b) || a.id.localeCompare(b.id));
  }

  snapshot(): PublicState {
    return structuredClone({
      tick: this.tick, elapsed: this.tick * FIXED_DT, duration: MAX_TICKS * FIXED_DT,
      status: this.status, seed: this.seed, speed: 1, width: MAP_WIDTH, height: MAP_HEIGHT,
      obstacles: this.obstacles, tanks: this.tanks, bullets: this.bullets, peakBullets: this.peakBullets, kills: this.kills,
      events: this.events.slice(-80), winnerId: this.winnerId, stats: this.stats, errors: this.errors,
      mode: this.mode, ruleset: this.ruleset, strategy: this.strategy, bounceEffects: this.bounceEffects, round: 1, totalRounds: 1,
    });
  }

  result(): MatchResult {
    const ranking = this.rankedTanks().map((tank) => tank.id);
    return structuredClone({
      seed: this.seed, mode: this.mode, ruleset: this.ruleset, durationSeconds: this.tick * FIXED_DT, ticks: this.tick,
      winnerId: this.winnerId, ranking, stats: this.stats, kills: this.kills, botIds: this.botIds, peakBullets: this.peakBullets, spawnRotation: this.spawnRotation, initialPositions: this.initialPositions, timeline: this.events.filter((event) => event.type !== 'shot'),
    });
  }
}
