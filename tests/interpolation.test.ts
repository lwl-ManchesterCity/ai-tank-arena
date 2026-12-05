import { describe, expect, it } from 'vitest';
import { interpolateState } from '../src/client/interpolation';
import { MatchEngine } from '../src/engine/match';
import { BOTS } from '../src/shared/constants';

function states() {
  const previous = new MatchEngine(BOTS, 1).snapshot();
  previous.status = 'running';
  previous.bullets = [{ id: 1, x: 100, y: 100, vx: 300, vy: 0, ownerId: 'gpt' }];
  const current = structuredClone(previous);
  current.tick++;
  current.tanks[0].x += 3;
  current.bullets[0].x += 10;
  return { previous, current };
}

describe('display interpolation', () => {
  it('smooths adjacent tank and bullet positions without changing snapshots', () => {
    const { previous, current } = states();
    const view = interpolateState(previous, current, 0.5);
    expect(view.tanks[0].x).toBeCloseTo(previous.tanks[0].x + 1.5);
    expect(view.bullets[0].x).toBe(105);
    expect(current.bullets[0].x).toBe(110);
  });
  it('snaps reflected bullets and paused or non-adjacent states', () => {
    const { previous, current } = states();
    current.bullets[0].vx = -300;
    expect(interpolateState(previous, current, 0.5).bullets[0].x).toBe(110);
    current.status = 'paused';
    expect(interpolateState(previous, current, 0.5)).toBe(current);
    current.status = 'running'; current.tick++;
    expect(interpolateState(previous, current, 0.5)).toBe(current);
  });
  it('interpolates rotation across the angle wrap', () => {
    const { previous, current } = states();
    previous.tanks[0].angle = Math.PI - 0.1;
    current.tanks[0].angle = -Math.PI + 0.1;
    expect(interpolateState(previous, current, 0.5).tanks[0].angle).toBeCloseTo(Math.PI);
  });
});
