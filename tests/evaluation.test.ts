import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { BOTS } from '../src/shared/constants';
import { MatchEngine } from '../src/engine/match';
import { SandboxPool } from '../src/sandbox/pool';
import { provenance } from '../src/server/provenance';

describe('evaluation records', () => {
  it('rotates the same seeded spawn positions among all participants', () => {
    const matches = Array.from({ length: 4 }, (_, rotation) => new MatchEngine(BOTS, 77, 'ffa', rotation));
    const positions = matches.map((match) => match.result().initialPositions);
    for (let index = 0; index < BOTS.length; index++) {
      const visited = positions.map((row) => { const { x, y, angle } = row[index]; return JSON.stringify({ x, y, angle }); });
      expect(new Set(visited).size).toBe(4);
      expect(new Set(visited)).toEqual(new Set(positions[0].map(({ x, y, angle }) => JSON.stringify({ x, y, angle }))));
    }
  });
  it('records actual loaded algorithm content and match mode', async () => {
    const pool = await SandboxPool.load(BOTS.slice(0, 2));
    try {
      const record = provenance(pool, 'batch');
      expect(record.mode).toBe('batch');
      expect(record.algorithmHashes.gpt).toBe(createHash('sha256').update(readFileSync('bots/gpt/bot.js')).digest('hex'));
      expect(record.rulesHash).toMatch(/^[a-f0-9]{64}$/);
    } finally { pool.stop(); }
  });
  it('retains hit and kill events in the result timeline', () => {
    const match = new MatchEngine(BOTS.slice(0, 2), 3);
    match.events.push({ type: 'shot', tick: 0, message: 'shot' }, { type: 'hit', tick: 1, message: 'hit' }, { type: 'kill', tick: 2, message: 'kill' });
    expect(match.result().timeline.map((event) => event.type)).toEqual(['hit', 'kill']);
  });
});
