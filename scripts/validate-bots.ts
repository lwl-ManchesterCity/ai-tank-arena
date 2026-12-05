import { BOTS } from '../src/shared/constants';
import { MatchEngine } from '../src/engine/match';
import { SandboxPool } from '../src/sandbox/pool';

const pool = await SandboxPool.load(BOTS);
try {
  for (const seed of [1, 42, 20261203]) {
    const engine = new MatchEngine(BOTS, seed);
    for (const tank of engine.tanks) {
      const result = await pool.decide(tank.id, engine.observationFor(tank.id));
      pool.applyResult(engine, result);
      if (result.error) throw new Error(`${tank.id}: ${result.error}`);
      if (engine.stats[tank.id].invalidActions) throw new Error(`${tank.id}: invalid action`);
      console.log(`${tank.id}: seed=${seed}, action=${JSON.stringify(result.raw)}`);
    }
  }
  console.log('All four algorithms passed syntax, sandbox, and action validation.');
} finally {
  pool.stop();
}
