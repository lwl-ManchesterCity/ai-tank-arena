import { BOT_CATALOG } from './constants';
import type { BotDefinition, MatchResult } from './types';

export interface RadarScores {
  firepower: number;   // 火力输出
  evasion: number;     // 生存避弹
  ricochet: number;    // 反弹几何
  strategy: number;    // 战略机动
  discipline: number;  // 风控防自伤
  efficiency: number;  // 代码效率
}

export interface ModelProfile {
  id: string;
  name: string;
  color: string;
  elo: number;
  peakElo: number;
  matches: number;
  wins: number;
  winRate: number;
  avgSurvivalSec: number;
  avgDamage: number;
  avgKills: number;
  accuracy: number;
  ricochetHits: number;
  ricochetRate: number;
  clutchKills: number;
  selfDamageTotal: number;
  avgSelfDamage: number;
  evasionEfficiency: number; // survivedSeconds per (damageTaken + 1)
  controlPoints: number;
  repairsCollected: number;
  avgExecutionMs: number;
  timeouts: number;
  radar: RadarScores;
  styleTag: string;
  styleSummary: string;
}

export interface LeaderboardDataset {
  id: string;
  label: string;
  description: string;
  totalMatches: number;
  generatedAt: string;
  hasRicochetData: boolean;
  hasStrategyData: boolean;
  profiles: ModelProfile[];
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function normalizeAgainstMax(value: number, maxVal: number, floor = 18): number {
  if (maxVal <= 0) return floor;
  return clamp(Math.round(floor + (value / maxVal) * (98 - floor)), 10, 99);
}

function deriveStyle(profile: Omit<ModelProfile, 'styleTag' | 'styleSummary'>, hasStrategyData: boolean, hasRicochetData: boolean): { styleTag: string; styleSummary: string } {
  const { radar, winRate, avgSelfDamage, avgSurvivalSec, avgDamage, avgExecutionMs, accuracy } = profile;

  if (winRate >= 0.65 && radar.firepower >= 80 && radar.discipline >= 80) {
    return {
      styleTag: '全能统治者',
      styleSummary: `高胜率（${(winRate * 100).toFixed(1)}%）且极少自伤，火力压制与风控兼备。`,
    };
  }
  if (hasStrategyData && radar.strategy >= 82 && radar.strategy >= radar.firepower) {
    return {
      styleTag: '战略运营流',
      styleSummary: `善于争夺控制区与修复包资源，通过运营建立血量与积分优势。`,
    };
  }
  if (hasRicochetData && radar.ricochet >= 82 && radar.ricochet >= radar.evasion) {
    return {
      styleTag: '精密反弹流',
      styleSummary: `反弹命中率突出，善于利用墙体几何角度制造杀伤。`,
    };
  }
  if (avgSurvivalSec >= 45 && radar.evasion >= 70) {
    return {
      styleTag: '铜墙避弹流',
      styleSummary: `场均存活 ${avgSurvivalSec.toFixed(1)}s，弹幕规避与强敌对抗韧性极强。`,
    };
  }
  if (avgSelfDamage >= 0.52 && avgDamage >= 1.5) {
    return {
      styleTag: '高危激进流',
      styleSummary: `进攻欲望强、场均输出 ${avgDamage.toFixed(2)}，但场均自伤 ${avgSelfDamage.toFixed(2)} 偏高。`,
    };
  }
  if (avgDamage >= 2.2 && accuracy >= 0.12) {
    return {
      styleTag: '高效火力流',
      styleSummary: `命中率 ${(accuracy * 100).toFixed(1)}%、场均伤害 ${avgDamage.toFixed(2)}，擅长持续火力压制。`,
    };
  }
  if (avgSurvivalSec >= 34 && avgSelfDamage <= 0.35) {
    return {
      styleTag: '拉扯生存流',
      styleSummary: `场均存活 ${avgSurvivalSec.toFixed(1)}s 且自伤控制良好，擅长中后期拉扯消耗。`,
    };
  }
  if (avgSelfDamage <= 0.25 && avgDamage >= 0.8) {
    return {
      styleTag: '稳健风控流',
      styleSummary: `自伤极低（${avgSelfDamage.toFixed(2)}/场）且决策耗时 ${avgExecutionMs.toFixed(2)}ms，进攻转化有待加强。`,
    };
  }
  if (radar.efficiency >= 85 && avgSurvivalSec < 20) {
    return {
      styleTag: '极速轻装流',
      styleSummary: `算法耗时极低（${avgExecutionMs.toFixed(2)}ms），但生存与交战转化仍有较大提升空间。`,
    };
  }
  return {
    styleTag: '均衡实战流',
    styleSummary: `各项指标较为均衡，场均存活 ${avgSurvivalSec.toFixed(1)}s，场均输出 ${avgDamage.toFixed(2)} 伤害。`,
  };
}

export function computeLeaderboard(
  matches: MatchResult[],
  meta: { id: string; label: string; description: string },
  catalog: BotDefinition[] = BOT_CATALOG,
): LeaderboardDataset {
  const catalogMap = new Map(catalog.map((bot) => [bot.id, bot]));
  const ratings = new Map<string, number>();
  const peakRatings = new Map<string, number>();

  interface Accumulator {
    matches: number;
    wins: number;
    totalSurvivalSec: number;
    totalMatchSec: number;
    totalDamage: number;
    totalDamageTaken: number;
    totalShots: number;
    totalHits: number;
    totalRicochetHits: number;
    totalKills: number;
    totalClutchKills: number;
    totalSelfDamage: number;
    totalSelfDestructs: number;
    totalDistance: number;
    totalBlockedTicks: number;
    totalControlPoints: number;
    totalRepairs: number;
    totalExecMs: number;
    totalExecSamples: number;
    totalTimeouts: number;
    totalErrors: number;
  }

  const accMap = new Map<string, Accumulator>();
  const ensure = (id: string): Accumulator => {
    if (!ratings.has(id)) {
      ratings.set(id, 1500);
      peakRatings.set(id, 1500);
    }
    let acc = accMap.get(id);
    if (!acc) {
      acc = {
        matches: 0, wins: 0, totalSurvivalSec: 0, totalMatchSec: 0,
        totalDamage: 0, totalDamageTaken: 0, totalShots: 0, totalHits: 0,
        totalRicochetHits: 0, totalKills: 0, totalClutchKills: 0,
        totalSelfDamage: 0, totalSelfDestructs: 0, totalDistance: 0,
        totalBlockedTicks: 0, totalControlPoints: 0, totalRepairs: 0,
        totalExecMs: 0, totalExecSamples: 0, totalTimeouts: 0, totalErrors: 0,
      };
      accMap.set(id, acc);
    }
    return acc;
  };

  let hasRicochetData = false;
  let hasStrategyData = false;

  for (const match of matches) {
    const participants = match.ranking?.length ? match.ranking : match.botIds;
    if (!participants || participants.length < 2) continue;

    // 1. Pairwise multiplayer Elo update
    const n = participants.length;
    const kPair = 24 / (n - 1);
    const deltas = new Map<string, number>(participants.map((id) => [id, 0]));
    for (const id of participants) ensure(id);

    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const a = participants[i];
        const b = participants[j];
        const ra = ratings.get(a)!;
        const rb = ratings.get(b)!;
        const ea = 1 / (1 + Math.pow(10, (rb - ra) / 400));
        const eb = 1 - ea;
        // If draw at top (winnerId === null && i === 0 && j === 1), treat top pair as 0.5
        const sa = match.winnerId === null && i === 0 && j === 1 ? 0.5 : 1;
        const sb = 1 - sa;
        deltas.set(a, deltas.get(a)! + kPair * (sa - ea));
        deltas.set(b, deltas.get(b)! + kPair * (sb - eb));
      }
    }
    for (const id of participants) {
      const next = ratings.get(id)! + deltas.get(id)!;
      ratings.set(id, next);
      if (next > peakRatings.get(id)!) peakRatings.set(id, next);
    }

    // 2. Accumulate stats
    if (match.ruleset === 'strategy') hasStrategyData = true;
    for (const id of participants) {
      const s = match.stats?.[id];
      if (!s) continue;
      const acc = ensure(id);
      acc.matches++;
      if (match.winnerId === id) acc.wins++;
      acc.totalSurvivalSec += s.survivedSeconds ?? 0;
      acc.totalMatchSec += match.durationSeconds ?? 0;
      acc.totalDamage += s.damage ?? 0;
      acc.totalDamageTaken += s.damageTaken ?? 0;
      acc.totalShots += s.shots ?? 0;
      acc.totalHits += s.hits ?? 0;
      if ((s.ricochetHits ?? 0) > 0) hasRicochetData = true;
      acc.totalRicochetHits += s.ricochetHits ?? 0;
      acc.totalKills += s.kills ?? 0;
      acc.totalClutchKills += s.clutchKills ?? 0;
      acc.totalSelfDamage += s.selfDamage ?? 0;
      acc.totalSelfDestructs += s.selfDestructs ?? 0;
      acc.totalDistance += s.distanceTravelled ?? 0;
      acc.totalBlockedTicks += s.blockedMoveTicks ?? 0;
      acc.totalControlPoints += s.controlPoints ?? 0;
      acc.totalRepairs += s.repairsCollected ?? 0;
      if ((s.controlPoints ?? 0) > 0 || (s.repairsCollected ?? 0) > 0) hasStrategyData = true;
      acc.totalExecMs += s.totalExecutionMs ?? 0;
      acc.totalExecSamples += s.executionSamples ?? 0;
      acc.totalTimeouts += s.timeouts ?? 0;
      acc.totalErrors += s.errors ?? 0;
    }
  }

  // Raw per-model metrics before group normalization
  const rawList = [...accMap.entries()].filter(([, acc]) => acc.matches > 0).map(([id, acc]) => {
    const bot = catalogMap.get(id);
    const avgSurvivalSec = acc.totalSurvivalSec / acc.matches;
    const avgDamage = acc.totalDamage / acc.matches;
    const avgKills = acc.totalKills / acc.matches;
    const accuracy = acc.totalShots > 0 ? acc.totalHits / acc.totalShots : 0;
    const ricochetRate = acc.totalHits > 0 ? acc.totalRicochetHits / acc.totalHits : 0;
    const avgSelfDamage = acc.totalSelfDamage / acc.matches;
    const avgDamageTaken = acc.totalDamageTaken / acc.matches;
    const evasionEfficiency = avgSurvivalSec / (avgDamageTaken + 1);
    const avgDistance = acc.totalDistance / acc.matches;
    const blockedRatio = acc.totalSurvivalSec > 0 ? acc.totalBlockedTicks / (acc.totalSurvivalSec * 30) : 0;
    const avgControl = acc.totalControlPoints / acc.matches;
    const avgRepairs = acc.totalRepairs / acc.matches;
    const avgExecutionMs = acc.totalExecSamples > 0 ? acc.totalExecMs / acc.totalExecSamples : 0;
    const timeoutRate = acc.totalTimeouts / acc.matches;
    return {
      id,
      name: bot?.name ?? id,
      color: bot?.color ?? '#64748b',
      elo: Math.round(ratings.get(id)!),
      peakElo: Math.round(peakRatings.get(id)!),
      matches: acc.matches,
      wins: acc.wins,
      winRate: acc.wins / acc.matches,
      avgSurvivalSec,
      avgDamage,
      avgKills,
      accuracy,
      ricochetHits: acc.totalRicochetHits,
      ricochetRate,
      clutchKills: acc.totalClutchKills,
      selfDamageTotal: acc.totalSelfDamage,
      avgSelfDamage,
      evasionEfficiency,
      avgDistance,
      blockedRatio,
      controlPoints: acc.totalControlPoints,
      repairsCollected: acc.totalRepairs,
      avgControl,
      avgRepairs,
      avgExecutionMs,
      timeouts: acc.totalTimeouts,
      timeoutRate,
      firepowerRaw: avgDamage * 1.4 + avgKills * 2.2 + accuracy * 10,
      evasionRaw: evasionEfficiency * 1.2 + avgSurvivalSec * 0.45,
      ricochetRaw: hasRicochetData
        ? ricochetRate * 60 + (acc.totalRicochetHits / acc.matches) * 25
        : accuracy * 100,
      strategyRaw: hasStrategyData
        ? avgControl * 3 + avgRepairs * 2.5 + avgDistance / 3000
        : avgDistance / 1800 + (acc.totalClutchKills / acc.matches) * 3 + (1 - Math.min(1, blockedRatio)),
    };
  });

  const maxFire = Math.max(0.01, ...rawList.map((r) => r.firepowerRaw));
  const maxEvasion = Math.max(0.01, ...rawList.map((r) => r.evasionRaw));
  const maxRicochet = Math.max(0.01, ...rawList.map((r) => r.ricochetRaw));
  const maxStrategy = Math.max(0.01, ...rawList.map((r) => r.strategyRaw));

  const profiles: ModelProfile[] = rawList
    .map((r) => {
      const discipline = clamp(Math.round(98 - r.avgSelfDamage * 52), 18, 98);
      const efficiency = clamp(Math.round(98 - r.avgExecutionMs * 11 - r.timeoutRate * 45), 20, 99);
      const radar: RadarScores = {
        firepower: normalizeAgainstMax(r.firepowerRaw, maxFire, 22),
        evasion: normalizeAgainstMax(r.evasionRaw, maxEvasion, 24),
        ricochet: normalizeAgainstMax(r.ricochetRaw, maxRicochet, 22),
        strategy: normalizeAgainstMax(r.strategyRaw, maxStrategy, 25),
        discipline,
        efficiency,
      };
      const base: Omit<ModelProfile, 'styleTag' | 'styleSummary'> = {
        id: r.id,
        name: r.name,
        color: r.color,
        elo: r.elo,
        peakElo: r.peakElo,
        matches: r.matches,
        wins: r.wins,
        winRate: r.winRate,
        avgSurvivalSec: round1(r.avgSurvivalSec),
        avgDamage: Number(r.avgDamage.toFixed(2)),
        avgKills: Number(r.avgKills.toFixed(2)),
        accuracy: r.accuracy,
        ricochetHits: r.ricochetHits,
        ricochetRate: r.ricochetRate,
        clutchKills: r.clutchKills,
        selfDamageTotal: r.selfDamageTotal,
        avgSelfDamage: Number(r.avgSelfDamage.toFixed(2)),
        evasionEfficiency: round1(r.evasionEfficiency),
        controlPoints: r.controlPoints,
        repairsCollected: r.repairsCollected,
        avgExecutionMs: Number(r.avgExecutionMs.toFixed(2)),
        timeouts: r.timeouts,
        radar,
      };
      const style = deriveStyle(base, hasStrategyData, hasRicochetData);
      return { ...base, ...style };
    })
    .sort((a, b) => b.elo - a.elo || b.winRate - a.winRate);

  return {
    id: meta.id,
    label: meta.label,
    description: meta.description,
    totalMatches: matches.length,
    generatedAt: new Date().toISOString(),
    hasRicochetData,
    hasStrategyData,
    profiles,
  };
}
