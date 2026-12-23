import { describe, expect, it } from 'vitest';
import { MatchEngine } from '../src/engine/match';
import { computeLeaderboard } from '../src/shared/analytics';
import { BOTS } from '../src/shared/constants';
import type { MatchResult } from '../src/shared/types';

function makeMockMatch(seed: number, ranking: string[], winnerId: string | null = ranking[0]): MatchResult {
  const stats = Object.fromEntries(ranking.map((id, idx) => [id, {
    decisions: 300,
    errors: 0,
    timeouts: 0,
    invalidActions: 0,
    totalExecutionMs: 150,
    averageExecutionMs: 0.5,
    executionSamples: 300,
    distanceTravelled: 900 - idx * 100,
    shots: 20,
    hits: Math.max(1, 8 - idx * 2),
    ricochetHits: idx === 0 ? 3 : 0,
    damage: Math.max(1, 8 - idx * 2),
    damageTaken: idx,
    selfDamage: idx === 3 ? 2 : 0,
    selfDestructs: 0,
    blockedMoveTicks: 0,
    kills: idx === 0 ? 2 : 0,
    clutchKills: idx === 0 ? 1 : 0,
    survivedSeconds: 30 - idx * 5,
    controlPoints: idx === 0 ? 2 : 0,
    repairsCollected: idx === 0 ? 1 : 0,
  }]));
  return {
    seed,
    mode: 'ffa',
    ruleset: 'strategy',
    durationSeconds: 30,
    ticks: 900,
    winnerId,
    ranking,
    stats,
    kills: [],
    botIds: ranking,
    peakBullets: 24,
    spawnRotation: 0,
    initialPositions: [],
    timeline: [],
  };
}

describe('analytics & Elo leaderboard', () => {
  it('ranks consistent winners higher in Elo and computes bounded 6-axis radar scores', () => {
    const matches = [
      makeMockMatch(1, ['gpt', 'gemini', 'qwen', 'grok']),
      makeMockMatch(2, ['gpt', 'qwen', 'gemini', 'grok']),
      makeMockMatch(3, ['gpt', 'gemini', 'qwen', 'grok']),
    ];
    const board = computeLeaderboard(matches, { id: 'test', label: '测试榜', description: 'desc' });
    expect(board.profiles[0].id).toBe('gpt');
    expect(board.profiles[0].elo).toBeGreaterThan(1500);
    expect(board.profiles.at(-1)!.id).toBe('grok');
    expect(board.profiles.at(-1)!.elo).toBeLessThan(1500);
    expect(board.hasRicochetData).toBe(true);
    expect(board.hasStrategyData).toBe(true);
    for (const p of board.profiles) {
      for (const score of Object.values(p.radar)) {
        expect(score).toBeGreaterThanOrEqual(10);
        expect(score).toBeLessThanOrEqual(100);
      }
      expect(p.styleTag.length).toBeGreaterThan(0);
    }
  });

  it('tracks ricochetHits and clutchKills in MatchEngine', () => {
    const match = new MatchEngine(BOTS.slice(0, 2), 10, 'duel');
    const [shooter, target] = match.tanks;
    Object.assign(shooter, { x: 100, y: 100, hp: 1 });
    Object.assign(target, { x: 400, y: 100, hp: 1 });
    match.bullets.push({ id: 1, ownerId: shooter.id, x: 392, y: 100, vx: 300, vy: 0, bounces: 2 });
    match.step();
    expect(match.stats[shooter.id].ricochetHits).toBe(1);
    expect(match.stats[shooter.id].clutchKills).toBe(1);
    expect(target.alive).toBe(false);
  });
});
