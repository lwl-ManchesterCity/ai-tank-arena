import { provenance } from './provenance';
import { MatchEngine } from '../engine/match';
import { SandboxPool } from '../sandbox/pool';
import type { BotDefinition, MatchResult, Ruleset } from '../shared/types';

// CLI verification uses a bounded decision barrier so its result is reproducible
// independently of browser and operating-system scheduling. The live server does not.
export async function runDeterministicMatch(bots: BotDefinition[], seed: number, mode: 'ffa' | 'duel' = 'ffa', spawnRotation = 0, ruleset: Ruleset = 'standard'): Promise<MatchResult> {
  const engine = new MatchEngine(bots, seed, mode, spawnRotation, ruleset);
  const pool = await SandboxPool.load(bots);
  const version = provenance(pool, 'batch');
  try {
    while (engine.status !== 'finished') {
      const decisions = await Promise.all(engine.tanks.map((tank) => pool.decide(tank.id, engine.observationFor(tank.id))));
      for (const result of decisions) pool.applyResult(engine, result);
      engine.step();
    }
    return { ...engine.result(), provenance: version };
  } finally {
    pool.stop();
  }
}
