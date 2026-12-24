import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { BOT_CATALOG } from '../src/shared/constants';
import { MatchEngine } from '../src/engine/match';
import { SandboxPool } from '../src/sandbox/pool';
import type { Ruleset } from '../src/shared/types';

const availableBots = BOT_CATALOG.filter((bot) =>
  existsSync(fileURLToPath(new URL(`../bots/${bot.file}`, import.meta.url))),
);

if (availableBots.length < 2) {
  throw new Error('At least 2 available bots are required for validation');
}

const pool = await SandboxPool.load(availableBots);
try {
  const rulesets: Ruleset[] = ['standard', 'strategy'];
  const seeds = [1, 42, 20261203];

  for (const ruleset of rulesets) {
    for (let offset = 0; offset < availableBots.length; offset += 4) {
      let group = availableBots.slice(offset, offset + 4);
      if (group.length < 2) group = availableBots.slice(-4);
      for (const seed of seeds) {
        const engine = new MatchEngine(group, seed, 'ffa', 0, ruleset);
        for (const tank of engine.tanks) {
          const result = await pool.decide(tank.id, engine.observationFor(tank.id));
          pool.applyResult(engine, result);
          if (result.error) throw new Error(`[${ruleset}] ${tank.id} (seed=${seed}): ${result.error}`);
          if (engine.stats[tank.id].invalidActions) throw new Error(`[${ruleset}] ${tank.id} (seed=${seed}): invalid action`);
        }
      }
    }
  }
  console.log(`All ${availableBots.length} registered algorithms (${availableBots.map((b) => b.id).join(', ')}) passed syntax, sandbox, standard & strategy validation.`);
} finally {
  pool.stop();
}
