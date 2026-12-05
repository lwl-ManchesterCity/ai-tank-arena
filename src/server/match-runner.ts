import { MatchEngine } from '../engine/match';
import { SandboxPool } from '../sandbox/pool';
import type { BotDefinition, MatchResult } from '../shared/types';

// CLI verification uses a bounded decision barrier so its result is reproducible
// independently of browser and operating-system scheduling. The live server does not.
export async function runDeterministicMatch(bots: BotDefinition[], seed: number, mode: 'ffa' | 'duel' = 'ffa'): Promise<MatchResult> {
  const engine = new MatchEngine(bots, seed, mode);
  const pool = await SandboxPool.load(bots);
  try {
    while (engine.status !== 'finished') {
      const decisions = await Promise.all(engine.tanks.map((tank) => pool.decide(tank.id, engine.observationFor(tank.id))));
      for (const result of decisions) pool.applyResult(engine, result);
      engine.step();
    }
    return engine.result();
  } finally {
    pool.stop();
  }
}
