import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';

const source = readFileSync('bots/gpt/bot.js', 'utf8');
function action(angle: number, cooldown = 0, obstacles: object[] = []) {
  const context = createContext({});
  runInContext(source, context);
  const result = context.decide({
    tick: 1,
    map: { width: 960, height: 640, obstacles },
    self: { x: 250, y: 320, angle, hp: 3, cooldown },
    enemies: [{ id: 'e', x: 750, y: 320, angle: 0, hp: 3 }],
    bullets: [],
  });
  return { move: result.move, turn: result.turn, turnAmount: result.turnAmount, fire: result.fire };
}

describe('GPT aiming and firing', () => {
  it('uses a partial turn to aim and fires through a clear line', () => {
    const result = action(-0.04);
    expect(result).toMatchObject({ turn: 'right', fire: true });
    expect(result.turnAmount).toBeCloseTo(0.04 / (Math.PI * 1.6 / 30));
  });
  it('evaluates the heading after turning before firing', () => {
    expect(action(-0.15)).toMatchObject({ turn: 'right', fire: true });
  });
  it('honors cooldown beyond the engine tick', () => {
    expect(action(0, 0.2).fire).toBe(false);
  });
  it('does not treat a blocked direct shot as clear', () => {
    const result = action(0, 0, [{ x: 400, y: 240, width: 30, height: 160 }]);
    expect(result.fire).toBe(false);
  });
});
