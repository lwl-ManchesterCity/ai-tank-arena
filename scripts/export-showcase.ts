import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { computeLeaderboard } from '../src/shared/analytics';
import type { MatchResult } from '../src/shared/types';

function readJsonl(filePath: string): MatchResult[] {
  const raw = readFileSync(resolve(filePath), 'utf8').trim();
  if (!raw) return [];
  return raw.split('\n').filter(Boolean).map((line) => JSON.parse(line) as MatchResult);
}

function main(): void {
  const outDir = resolve(process.cwd(), 'public/showcase');
  mkdirSync(outDir, { recursive: true });

  const latest140 = readJsonl('results/ranking-8models-v2.5.jsonl');

  const datasets = [
    computeLeaderboard(latest140, {
      id: 'v25-8models',
      label: '最新八模型统一赛 · 140 场',
      description: '基于 v2.5 最新 8 模型全组合统一评测（70 组对手 × 2 种子轮换，每模型均赛 70 场），含真实反弹命中与动态天梯分 (Elo) 画像。',
    }),
  ];

  const leaderboardPath = resolve(outDir, 'leaderboard.json');
  writeFileSync(leaderboardPath, JSON.stringify({ generatedAt: new Date().toISOString(), datasets }, null, 2));
  console.log(`Exported leaderboard: ${leaderboardPath} (${latest140.length} matches)`);
}

main();
