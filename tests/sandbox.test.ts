import { afterEach, describe, expect, it } from 'vitest';
import { MatchEngine } from '../src/engine/match';
import { validateSource } from '../src/sandbox/loader';
import { SandboxPool } from '../src/sandbox/pool';
import { BOTS } from '../src/shared/constants';

const pools: SandboxPool[] = [];
afterEach(() => { for (const pool of pools.splice(0)) pool.stop(); });

function poolWith(source: string, id = 'test'): SandboxPool {
  const pool = SandboxPool.fromSources({ [id]: source });
  pools.push(pool);
  return pool;
}

function observation(tick = 0) {
  return new MatchEngine(BOTS.slice(0, 2), 1).observationFor(BOTS[0].id);
}

describe('source validation', () => {
  it('accepts pure decide functions', () => {
    expect(() => validateSource('function decide(o) { return { move: "stop", turn: "none", fire: false }; }')).not.toThrow();
  });

  it('rejects invalid syntax', () => {
    expect(() => validateSource('function decide( {')).toThrow(/syntax/i);
  });

  it.each(['require("fs")', 'import x from "x"', 'process.exit()', 'fetch("https://example.com")', 'new XMLHttpRequest()', 'eval("1")', 'new Function("return 1")'])('rejects forbidden API: %s', (source) => {
    expect(() => validateSource(`function decide(o) { ${source}; }`)).toThrow(/forbidden/i);
  });

  it('ignores forbidden words in comments and strings', () => {
    expect(() => validateSource('// process require fetch\nfunction decide(o) { return { move: "stop", turn: "none", fire: false, note: "process" }; }')).not.toThrow();
  });
});

describe('Worker sandbox', () => {
  it('returns a valid action from a normal algorithm', async () => {
    const pool = poolWith('function decide(o) { return { move: "forward", turn: "right", fire: true }; }');
    const result = await pool.decide('test', observation());
    expect(result.error).toBeUndefined();
    expect(result.raw).toEqual({ move: 'forward', turn: 'right', fire: true });
    expect(result.valid).toBe(true);
  });

  it('isolates exceptions and falls back to the default action', async () => {
    const pool = poolWith('function decide(o) { throw new Error("boom"); }');
    const result = await pool.decide('test', observation());
    expect(result.error).toContain('boom');
    expect(result.raw).toEqual({ move: 'stop', turn: 'none', fire: false });
    const next = await pool.decide('test', observation(1));
    expect(next.error).toContain('boom');
  });

  it('terminates an infinite loop within the 20ms parent timeout', async () => {
    const pool = poolWith('function decide(o) { while (true) {} }');
    const started = performance.now();
    const result = await pool.decide('test', observation());
    expect(performance.now() - started).toBeLessThan(1000);
    expect(result.timedOut).toBe(true);
    expect(result.error).toMatch(/timed out/i);
  });

  it('flags soft budget overruns by actual execution time without killing the worker', async () => {
    const pool = SandboxPool.fromSources(
      { slow: 'let count = 0; function decide(o) { count++; const end = Date.now() + 8; while (Date.now() < end) {} return { move: "forward", turn: "none", fire: false }; }' },
      { hardTimeoutMs: 100, softBudgetMs: 3 },
    );
    pools.push(pool);
    const result = await pool.decide('slow', observation());
    expect(result.timedOut).toBe(true);
    expect(result.valid).toBe(false);
    expect(result.executionMs).toBeGreaterThanOrEqual(3);
  });

  it('rejects illegal output through the engine fallback', async () => {
    const pool = poolWith('function decide(o) { return { move: "teleport", turn: 42, fire: "yes" }; }', BOTS[0].id);
    const result = await pool.decide(BOTS[0].id, observation());
    const engine = new MatchEngine(BOTS.slice(0, 2), 1);
    pool.applyResult(engine, result);
    expect(engine.tanks[0].action).toEqual({ move: 'stop', turn: 'none', fire: false });
    expect(engine.stats[BOTS[0].id].invalidActions).toBe(1);
  });

  it('denies process access even when the source check is bypassed', async () => {
    const pool = poolWith('function decide(o) { return globalThis["pro" + "cess"].version; }');
    const result = await pool.decide('test', observation());
    expect(result.error).toBeTruthy();
    expect(result.valid).toBe(false);
  });

  it('keeps a healthy worker running while another worker crashes', async () => {
    const pool = SandboxPool.fromSources({
      healthy: 'function decide(o) { return { move: "forward", turn: "none", fire: false }; }',
      broken: 'function decide(o) { throw new Error("isolated"); }',
    });
    pools.push(pool);
    const [healthy, broken] = await Promise.all([pool.decide('healthy', observation()), pool.decide('broken', observation())]);
    expect(healthy.valid).toBe(true);
    expect(broken.error).toContain('isolated');
    const again = await pool.decide('healthy', observation(1));
    expect(again.valid).toBe(true);
  });
});
