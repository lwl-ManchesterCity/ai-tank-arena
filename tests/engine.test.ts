import { describe, expect, it } from 'vitest';
import { parseAction } from '../src/engine/actions';
import { MatchEngine } from '../src/engine/match';
import { SeededRandom } from '../src/engine/random';
import { BOTS, FIRE_COOLDOWN, FIXED_DT, MAP_HEIGHT, MAP_WIDTH, MOVE_SPEED, TANK_HP, TANK_RADIUS, TURN_SPEED } from '../src/shared/constants';
import type { BulletState } from '../src/shared/types';

function engineWithPair(): MatchEngine {
  const engine = new MatchEngine(BOTS.slice(0, 2), 42);
  engine.obstacles.splice(0);
  engine.tanks[0].x = 200;
  engine.tanks[0].y = 100;
  engine.tanks[0].angle = 0;
  engine.tanks[1].x = 700;
  engine.tanks[1].y = 100;
  return engine;
}

function bullet(overrides: Partial<BulletState> = {}): BulletState {
  return { id: 1, x: 300, y: 100, vx: 330, vy: 0, ownerId: BOTS[0].id, ...overrides };
}

describe('action protocol', () => {
  it('accepts only the exact action whitelist', () => {
    expect(parseAction({ move: 'forward', turn: 'left', fire: true })).toEqual({ action: { move: 'forward', turn: 'left', fire: true }, valid: true });
    for (const value of [null, undefined, [], {}, { move: 'fly', turn: 'none', fire: false }, { move: 'stop', turn: 'none', fire: 'yes' }]) {
      expect(parseAction(value)).toEqual({ action: { move: 'stop', turn: 'none', fire: false }, valid: false });
    }
  });

  it('validates optional turn strength while preserving legacy actions', () => {
    expect(parseAction({ move: 'stop', turn: 'right', turnAmount: 0.3, fire: false }).action.turnAmount).toBe(0.3);
    for (const turnAmount of [-0.1, 1.1, NaN, Infinity, '0.3', null]) {
      expect(parseAction({ move: 'stop', turn: 'right', turnAmount, fire: false }).valid).toBe(false);
    }
  });

  it('counts invalid actions when applied', () => {
    const engine = engineWithPair();
    expect(engine.setAction(BOTS[0].id, { move: 'teleport' })).toBe(false);
    expect(engine.tanks[0].action).toEqual({ move: 'stop', turn: 'none', fire: false });
    expect(engine.stats[BOTS[0].id].invalidActions).toBe(1);
  });
});

describe('tank physics', () => {
  it('moves forward at 90 pixels per second with fixed steps', () => {
    const engine = engineWithPair();
    engine.setAction(BOTS[0].id, { move: 'forward', turn: 'none', fire: false });
    const x = engine.tanks[0].x;
    engine.step();
    expect(engine.tanks[0].x - x).toBeCloseTo(MOVE_SPEED * FIXED_DT);
  });

  it('turns left and right at the configured angular speed', () => {
    const engine = engineWithPair();
    engine.setAction(BOTS[0].id, { move: 'stop', turn: 'right', fire: false });
    const angle = engine.tanks[0].angle;
    engine.step();
    expect(engine.tanks[0].angle).toBeGreaterThan(angle);
    engine.setAction(BOTS[0].id, { move: 'stop', turn: 'left', fire: false });
    engine.step();
    expect(engine.tanks[0].angle).toBeCloseTo(angle);
  });

  it('supports fine turns and keeps full-speed turning for existing bots', () => {
    const engine = engineWithPair();
    engine.setAction(BOTS[0].id, { move: 'stop', turn: 'right', turnAmount: 0.3, fire: false });
    engine.step();
    expect(engine.tanks[0].angle).toBeCloseTo(TURN_SPEED * FIXED_DT * 0.3);
    engine.setAction(BOTS[0].id, { move: 'stop', turn: 'left', turnAmount: 0, fire: false });
    engine.step();
    expect(engine.tanks[0].angle).toBeCloseTo(TURN_SPEED * FIXED_DT * 0.3);
    engine.setAction(BOTS[0].id, { move: 'stop', turn: 'left', fire: false });
    engine.step();
    expect(engine.tanks[0].angle).toBeCloseTo(-TURN_SPEED * FIXED_DT * 0.7);
  });

  it('cannot cross map boundaries', () => {
    const engine = engineWithPair();
    Object.assign(engine.tanks[0], { x: TANK_RADIUS + 0.1, y: 100, angle: Math.PI });
    engine.setAction(BOTS[0].id, { move: 'forward', turn: 'none', fire: false });
    for (let i = 0; i < 10; i++) engine.step();
    expect(engine.tanks[0].x).toBeGreaterThanOrEqual(TANK_RADIUS);
    expect(engine.tanks[0].x).toBeLessThan(TANK_RADIUS + 0.2);
  });

  it('cannot cross the horizontal map walls', () => {
    const engine = new MatchEngine(BOTS.slice(0, 2), 1);
    const wall = engine.obstacles.find((obstacle) => obstacle.width > obstacle.height && obstacle.x >= 80)!;
    Object.assign(engine.tanks[0], { x: wall.x - TANK_RADIUS - 40, y: wall.y + wall.height / 2, angle: 0 });
    Object.assign(engine.tanks[1], { x: 800, y: 590 });
    engine.setAction(BOTS[0].id, { move: 'forward', turn: 'none', fire: false });
    engine.step();
    expect(engine.tanks[0].x).toBeLessThanOrEqual(wall.x - TANK_RADIUS);
  });

  it('cannot overlap another tank', () => {
    const engine = engineWithPair();
    Object.assign(engine.tanks[1], { x: 240, y: 100 });
    engine.setAction(BOTS[0].id, { move: 'forward', turn: 'none', fire: false });
    engine.step();
    expect(Math.hypot(engine.tanks[0].x - engine.tanks[1].x, engine.tanks[0].y - engine.tanks[1].y)).toBeGreaterThanOrEqual(TANK_RADIUS * 2 - 0.001);
  });

  it('keeps all tanks inside the map after sustained random-like actions', () => {
    const engine = new MatchEngine(BOTS, 7);
    for (let tick = 0; tick < 600; tick++) {
      for (const [index, bot] of BOTS.entries()) {
        engine.setAction(bot.id, { move: ['forward', 'backward', 'stop'][tick % 3], turn: ['left', 'right', 'none'][(tick + index) % 3], fire: tick % 17 === 0 });
      }
      engine.step();
      for (const tank of engine.tanks) {
        expect(tank.x).toBeGreaterThanOrEqual(TANK_RADIUS);
        expect(tank.x).toBeLessThanOrEqual(MAP_WIDTH - TANK_RADIUS);
        expect(tank.y).toBeGreaterThanOrEqual(TANK_RADIUS);
        expect(tank.y).toBeLessThanOrEqual(MAP_HEIGHT - TANK_RADIUS);
      }
    }
  });
});

describe('shooting, damage, and match rules', () => {
  it('enforces the 0.6 second shooting cooldown', () => {
    const engine = engineWithPair();
    engine.setAction(BOTS[0].id, { move: 'stop', turn: 'none', fire: true });
    engine.step();
    expect(engine.bullets).toHaveLength(1);
    expect(engine.tanks[0].cooldown).toBeCloseTo(FIRE_COOLDOWN);
    for (let i = 0; i < 17; i++) engine.step();
    expect(engine.stats[BOTS[0].id].shots).toBe(1);
    for (let i = 0; i < 2; i++) engine.step();
    expect(engine.stats[BOTS[0].id].shots).toBe(2);
  });

  it('reflects from both brick and steel walls without destroying them', () => {
    const engine = engineWithPair();
    engine.obstacles.push(
      { x: 340, y: 80, width: 20, height: 40, kind: 'brick' },
      { x: 340, y: 180, width: 20, height: 40, kind: 'steel' },
    );
    engine.bullets.push(bullet({ x: 330, y: 100 }), bullet({ id: 2, x: 330, y: 200 }));
    engine.step();
    expect(engine.obstacles).toHaveLength(2);
    expect(engine.bullets).toHaveLength(2);
    expect(engine.bullets.every((shot) => shot.vx < 0)).toBe(true);
  });

  it('reflects from the map boundary and keeps the remaining travel', () => {
    const engine = engineWithPair();
    engine.bullets.push(bullet({ x: MAP_WIDTH - 5, y: 300 }));
    engine.step();
    expect(engine.bullets[0].vx).toBe(-330);
    expect(engine.bullets[0].x).toBeCloseTo(MAP_WIDTH - 12);
  });

  it('damages enemies and tracks hits', () => {
    const engine = engineWithPair();
    engine.bullets.push(bullet({ x: 680, y: 100 }));
    engine.step();
    expect(engine.tanks[0].hp).toBe(TANK_HP);
    expect(engine.tanks[1].hp).toBe(TANK_HP - 1);
    expect(engine.stats[BOTS[0].id].hits).toBe(1);
    expect(engine.stats[BOTS[0].id].damage).toBe(1);
    expect(engine.stats[BOTS[1].id].damageTaken).toBe(1);
  });

  it('damages the shooter after a reflection', () => {
    const engine = engineWithPair();
    engine.obstacles.push({ x: 250, y: 80, width: 6, height: 40, kind: 'steel' });
    engine.setAction(BOTS[0].id, { move: 'stop', turn: 'none', fire: true });
    engine.step();
    engine.setAction(BOTS[0].id, { move: 'stop', turn: 'none', fire: false });
    for (let i = 0; i < 10 && engine.tanks[0].hp === TANK_HP; i++) engine.step();
    expect(engine.tanks[0].hp).toBe(TANK_HP - 1);
    expect(engine.stats[BOTS[0].id].selfDamage).toBe(1);
    expect(engine.stats[BOTS[0].id].damage).toBe(0);
    expect(engine.stats[BOTS[0].id].hits).toBe(0);
  });

  it('does not spawn a shot through an obstructed muzzle', () => {
    const engine = engineWithPair();
    engine.obstacles.push({ x: 219, y: 80, width: 6, height: 40, kind: 'steel' });
    engine.setAction(BOTS[0].id, { move: 'stop', turn: 'none', fire: true });
    engine.step();
    expect(engine.bullets).toHaveLength(0);
    expect(engine.stats[BOTS[0].id].shots).toBe(0);
  });

  it('records self-destruction separately and declares a draw if nobody survives', () => {
    const engine = engineWithPair();
    engine.tanks[0].hp = 1;
    engine.tanks[1].alive = false;
    engine.bullets.push(bullet({ x: 220, y: 100, vx: -330 }));
    engine.step();
    expect(engine.stats[BOTS[0].id].selfDestructs).toBe(1);
    expect(engine.stats[BOTS[0].id].kills).toBe(0);
    expect(engine.winnerId).toBeNull();
  });

  it('declares a draw for tied survivors at the time limit', () => {
    const engine = engineWithPair();
    engine.tick = 2699;
    engine.step();
    expect(engine.status).toBe('finished');
    expect(engine.winnerId).toBeNull();
  });

  it('records a kill and does not revive dead tanks', () => {
    const engine = engineWithPair();
    engine.tanks[1].hp = 1;
    engine.bullets.push(bullet({ x: 680, y: 100 }));
    engine.step();
    expect(engine.tanks[1].alive).toBe(false);
    expect(engine.tanks[1].hp).toBe(0);
    expect(engine.kills).toEqual([{ tick: 0, killerId: BOTS[0].id, victimId: BOTS[1].id }]);
    expect(engine.winnerId).toBe(BOTS[0].id);
    engine.step();
    expect(engine.tanks[1].alive).toBe(false);
    expect(engine.stats[BOTS[1].id].survivedSeconds).toBeCloseTo(FIXED_DT);
  });

  it('keeps bullets without expiry and caps the match at 90 seconds', () => {
    const engine = engineWithPair();
    engine.bullets.push(bullet({ x: 300, y: 400, vx: 0, vy: 0 }));
    engine.step();
    expect(engine.bullets).toHaveLength(1);
    engine.tanks[0].hp = 3;
    engine.tanks[1].hp = 3;
    for (let i = 0; i < 2700; i++) engine.step();
    expect(engine.tick).toBe(2700);
    expect(engine.status).toBe('finished');
    expect(engine.snapshot().elapsed).toBe(90);
  });
});

describe('seed determinism', () => {
  it('produces the same sequence for the same seed and different sequences for different seeds', () => {
    const a = new SeededRandom(123);
    const b = new SeededRandom(123);
    const c = new SeededRandom(124);
    const sequenceA = Array.from({ length: 20 }, () => a.next());
    expect(sequenceA).toEqual(Array.from({ length: 20 }, () => b.next()));
    expect(sequenceA).not.toEqual(Array.from({ length: 20 }, () => c.next()));
  });

  it('spawns throughout the map with safe clearance and separation', async () => {
    const { circleIntersectsRect } = await import('../src/engine/collision');
    let inside = false;
    for (let seed = 0; seed < 200; seed++) {
      const engine = new MatchEngine(BOTS, seed);
      for (const [i, tank] of engine.tanks.entries()) {
        expect(tank.x).toBeGreaterThanOrEqual(TANK_RADIUS + 12);
        expect(tank.x).toBeLessThanOrEqual(MAP_WIDTH - TANK_RADIUS - 12);
        expect(tank.y).toBeGreaterThanOrEqual(TANK_RADIUS + 12);
        expect(tank.y).toBeLessThanOrEqual(MAP_HEIGHT - TANK_RADIUS - 12);
        expect(engine.obstacles.some((wall) => circleIntersectsRect(tank.x, tank.y, TANK_RADIUS + 12, wall))).toBe(false);
        for (const other of engine.tanks.slice(0, i)) expect(Math.hypot(tank.x - other.x, tank.y - other.y)).toBeGreaterThanOrEqual(160);
        if (tank.x > 250 && tank.x < 710 && tank.y > 180 && tank.y < 460) inside = true;
      }
    }
    expect(inside).toBe(true);
  });

  it('reproduces identical initial state for the same seed', () => {
    expect(new MatchEngine(BOTS, 99).snapshot()).toEqual(new MatchEngine(BOTS, 99).snapshot());
    expect(new MatchEngine(BOTS, 99).tanks[0].x).not.toBe(new MatchEngine(BOTS, 100).tanks[0].x);
  });
});

describe('arena layout', () => {
  it('connects every spawn to the central arena with clearance for a tank', async () => {
    const { createObstacles } = await import('../src/shared/obstacles');
    const { SPAWNS } = await import('../src/shared/constants');
    const { circleIntersectsRect } = await import('../src/engine/collision');
    const walls = createObstacles();
    const grid = 10;
    const valid = (x: number, y: number) => x >= TANK_RADIUS && y >= TANK_RADIUS &&
      x <= MAP_WIDTH - TANK_RADIUS && y <= MAP_HEIGHT - TANK_RADIUS &&
      !walls.some((wall) => circleIntersectsRect(x, y, TANK_RADIUS + 2, wall));
    const queue: Array<[number, number]> = [[480, 280]];
    const seen = new Set(['480,280']);
    for (let i = 0; i < queue.length; i++) {
      const [x, y] = queue[i];
      for (const [nx, ny] of [[x + grid, y], [x - grid, y], [x, y + grid], [x, y - grid]]) {
        const key = `${nx},${ny}`;
        if (valid(nx, ny) && !seen.has(key)) { seen.add(key); queue.push([nx, ny]); }
      }
    }
    for (const spawn of SPAWNS) expect(seen.has(`${spawn.x},${spawn.y}`)).toBe(true);
    const { segmentHitsObstacle } = await import('../src/engine/collision');
    for (let i = 0; i < SPAWNS.length; i++) {
      for (let j = i + 1; j < SPAWNS.length; j++) {
        const a = SPAWNS[i], b = SPAWNS[j];
        expect(walls.some((wall) => segmentHitsObstacle(a.x, a.y, b.x, b.y, wall))).toBe(true);
      }
    }
    // Check representative open attack lanes and spaces around the defensive corners.
    for (const [x, y] of [[100, 270], [480, 280], [850, 370], [320, 200], [620, 190], [330, 450], [600, 500]]) {
      expect(seen.has(`${x},${y}`)).toBe(true);
    }
  });
});
