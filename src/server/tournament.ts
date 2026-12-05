import type { BotDefinition, MatchResult } from '../shared/types';
import { runDeterministicMatch } from './match-runner';

export interface Standing {
  botId: string;
  name: string;
  wins: number;
  losses: number;
  draws: number;
  matches: number;
  survivalRate: number;
  totalDamage: number;
  averageAccuracy: number;
}

export interface TournamentReport {
  mode: 'ffa' | 'duel';
  seed: number;
  matches: MatchResult[];
  standings: Standing[];
  matrix: Record<string, Record<string, { wins: number; losses: number }>>;
  reproducible: boolean | null;
}

export async function runTournament(bots: BotDefinition[], seed: number, mode: 'ffa' | 'duel', repeat = 1, varySeeds = false): Promise<TournamentReport> {
  const matches: MatchResult[] = [];
  if (mode === 'ffa') {
    for (let round = 0; round < repeat; round++) matches.push(await runDeterministicMatch(bots, varySeeds ? (seed + round) >>> 0 : seed, 'ffa'));
  } else {
    for (let first = 0; first < bots.length; first++) {
      for (let second = first + 1; second < bots.length; second++) {
        const pair = [bots[first], bots[second]];
        for (let round = 0; round < (varySeeds ? repeat : 1); round++) {
          for (let leg = 0; leg < 2; leg++) {
            matches.push(await runDeterministicMatch(leg === 0 ? pair : [...pair].reverse(), varySeeds ? (seed + round) >>> 0 : seed, 'duel'));
          }
        }
      }
    }
  }
  const standings = bots.map((bot) => {
    const participated = matches.filter((match) => match.botIds.includes(bot.id));
    const wins = participated.filter((match) => match.winnerId === bot.id).length;
    const totalDamage = participated.reduce((sum, match) => sum + match.stats[bot.id].damage, 0);
    const shots = participated.reduce((sum, match) => sum + match.stats[bot.id].shots, 0);
    const hits = participated.reduce((sum, match) => sum + match.stats[bot.id].hits, 0);
    const survivedTicks = participated.reduce((sum, match) => sum + match.stats[bot.id].survivedSeconds * 30, 0);
    const totalTicks = participated.reduce((sum, match) => sum + match.ticks, 0);
    return {
      botId: bot.id, name: bot.name, wins, losses: participated.filter((match) => match.winnerId !== null && match.winnerId !== bot.id).length, draws: participated.filter((match) => match.winnerId === null).length, matches: participated.length,
      survivalRate: totalTicks ? survivedTicks / totalTicks : 0, totalDamage,
      averageAccuracy: shots ? hits / shots : 0,
    };
  });
  const matrix = Object.fromEntries(bots.map((bot) => [bot.id, Object.fromEntries(bots.map((other) => [other.id, { wins: 0, losses: 0 }]))]));
  for (const match of matches) {
    if (match.mode !== 'duel' || !match.winnerId) continue;
    const loser = match.botIds.find((id) => id !== match.winnerId)!;
    matrix[match.winnerId][loser].wins++;
    matrix[loser][match.winnerId].losses++;
  }
  const signature = (result: MatchResult) => JSON.stringify({
    winnerId: result.winnerId, ranking: result.ranking, ticks: result.ticks,
    stats: Object.fromEntries(Object.entries(result.stats).map(([id, stats]) => [id, {
      shots: stats.shots, hits: stats.hits, damage: stats.damage, kills: stats.kills, survivedSeconds: stats.survivedSeconds,
    }])),
  });
  const ffa = matches.filter((match) => match.mode === 'ffa');
  const reproducible = varySeeds ? null : ffa.length < 2 || ffa.every((match) => signature(match) === signature(ffa[0]));
  return { mode, seed, matches, standings, matrix, reproducible };
}
