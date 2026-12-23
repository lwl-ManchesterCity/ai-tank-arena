import { describe, expect, it } from 'vitest';
import { MatchEngine } from '../src/engine/match';
import { BOTS, BOUNCE_EFFECT_TICKS, CONTROL_ZONE, MAP_WIDTH, MAX_TICKS, REPAIR_FIRST_TICK, REPAIR_INTERVAL_TICKS, REPAIR_PADS, TANK_HP } from '../src/shared/constants';
import { circleIntersectsRect } from '../src/engine/collision';

function createMatch() {
  const match = new MatchEngine(BOTS.slice(0, 2), 15, 'duel', 0, 'strategy');
  Object.assign(match.tanks[0], { x: 60, y: 60 });
  Object.assign(match.tanks[1], { x: 900, y: 580 });
  return match;
}

const advance = (match: MatchEngine, count: number) => {
  for (let i = 0; i < count; i++) match.step();
};

describe('strategic rules', () => {
  it('publishes the same safe control and repair locations to all bots only in strategy mode', () => {
    const match = createMatch();
    const a = match.observationFor(BOTS[0].id);
    const b = match.observationFor(BOTS[1].id);
    expect(a.strategy).toEqual(b.strategy);
    expect(a.selfId).toBe(BOTS[0].id);
    expect(b.selfId).toBe(BOTS[1].id);
    const sites = [a.strategy!.controlZone, ...a.strategy!.repairPacks];
    for (const site of sites) expect(match.obstacles.some(wall => circleIntersectsRect(site.x, site.y, site.radius, wall))).toBe(false);
    expect(new MatchEngine(BOTS, 15).observationFor(BOTS[0].id).strategy).toBeUndefined();
  });

  it('scores continuous exclusive occupation and interrupts progress on contest or exit', () => {
    const match = createMatch();
    const [a, b] = match.tanks;
    Object.assign(a, { x: CONTROL_ZONE.x - 18, y: CONTROL_ZONE.y });
    advance(match, CONTROL_ZONE.ticksPerPoint - 1);
    expect(match.stats[a.id].controlPoints).toBe(0);
    Object.assign(b, { x: CONTROL_ZONE.x + 18, y: CONTROL_ZONE.y });
    match.step();
    expect(match.snapshot().strategy!.controlZone).toMatchObject({ contested: true, progressTicks: 0, holderId: null });
    Object.assign(b, { x: 900, y: 580 });
    advance(match, CONTROL_ZONE.ticksPerPoint);
    expect(match.stats[a.id].controlPoints).toBe(1);
    expect(match.snapshot().strategy!.controlScores[a.id]).toBe(1);
    advance(match, 5);
    Object.assign(a, { x: 60, y: 60 });
    match.step();
    expect(match.snapshot().strategy!.controlZone.progressTicks).toBe(0);
  });

  it('refreshes each pack on its published schedule and heals only wounded living tanks', () => {
    const match = createMatch();
    const a = match.tanks[0];
    Object.assign(a, { x: REPAIR_PADS[0].x, y: REPAIR_PADS[0].y });
    match.tick = REPAIR_FIRST_TICK - 1;
    match.step();
    expect(match.snapshot().strategy!.repairPacks[0].available).toBe(true);
    expect(a.hp).toBe(TANK_HP);
    a.hp = 1;
    match.step();
    expect(a.hp).toBe(2);
    expect(match.stats[a.id].repairsCollected).toBe(1);
    expect(match.snapshot().strategy!.repairPacks[0].available).toBe(false);
    match.step();
    expect(a.hp).toBe(2);
    match.tick = REPAIR_FIRST_TICK + REPAIR_INTERVAL_TICKS - 1;
    match.step();
    expect(a.hp).toBe(3);
    expect(match.stats[a.id].repairsCollected).toBe(2);
    expect(match.result().timeline.filter(e => e.type === 'repair')).toHaveLength(2);
  });

  it('does not give a pack to a dead tank and resolves simultaneous pickup by distance', () => {
    const match = createMatch();
    const [a, b] = match.tanks;
    const pad = REPAIR_PADS[0];
    Object.assign(a, { x: pad.x - 18, y: pad.y, hp: 1 });
    Object.assign(b, { x: pad.x + 18, y: pad.y, hp: 1 });
    match.tick = REPAIR_FIRST_TICK - 1;
    match.step();
    expect(a.hp).toBe(1);
    expect(b.hp).toBe(1);
    a.alive = false;
    a.hp = 0;
    match.step();
    expect(a.hp).toBe(0);
    expect(b.hp).toBe(2);
    expect(match.winnerId).toBe(b.id);
  });

  it('uses control points after enemy damage at the time limit', () => {
    const match = createMatch();
    const [a, b] = match.tanks;
    Object.assign(a, { x: CONTROL_ZONE.x, y: CONTROL_ZONE.y });
    advance(match, CONTROL_ZONE.ticksPerPoint);
    expect(match.stats[a.id].controlPoints).toBe(1);
    match.tick = MAX_TICKS - 1;
    match.step();
    expect(match.winnerId).toBe(a.id);
    const second = createMatch();
    second.stats[a.id].controlPoints = 8;
    second.stats[b.id].damage = 1;
    second.tick = MAX_TICKS - 1;
    second.step();
    expect(second.winnerId).toBe(b.id);
  });
});

describe('bounce visibility', () => {
  it('publishes the actual contact and expires only the visual effect', () => {
    const match = createMatch();
    match.bullets.push({ id: 1, ownerId: match.tanks[0].id, x: MAP_WIDTH - 5, y: 300, vx: 300, vy: 0 });
    match.step();
    expect(match.bullets[0].vx).toBe(-300);
    expect(match.snapshot().bounceEffects).toEqual([{ x: MAP_WIDTH - 3, y: 300, tick: 0, flipX: true, flipY: false }]);
    advance(match, BOUNCE_EFFECT_TICKS);
    expect(match.snapshot().bounceEffects).toHaveLength(0);
    expect(match.bullets).toHaveLength(1);
  });
});
