import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { MatchResult } from '../shared/types';
import type { SandboxPool } from '../sandbox/pool';

// Hash the sources that define physical rules and map layout, not a manually maintained label.
export function provenance(pool: SandboxPool, mode: 'live' | 'batch'): NonNullable<MatchResult['provenance']> {
  const hash = createHash('sha256');
  for (const file of ['../shared/constants.ts', '../shared/obstacles.ts', '../engine/actions.ts', '../engine/collision.ts', '../engine/match.ts']) {
    hash.update(file).update('\0').update(readFileSync(new URL(file, import.meta.url))).update('\0');
  }
  return { mode, algorithmHashes: pool.algorithmHashes(), rulesHash: hash.digest('hex') };
}
