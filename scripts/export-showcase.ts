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

  const ranking280 = readJsonl('results/ranking-7models-1701-1702.jsonl');
  const gemini50 = readJsonl('results/gemini-gpt-minimax-glm-standard-1801-1850.jsonl');
  const allOfficial = [...ranking280, ...gemini50];

  const datasets = [
    computeLeaderboard(allOfficial, {
      id: 'all-official',
      label: '全部官方赛报 · 330 场',
      description: '基于 330 场归档官方评测（标准模式），使用动态天梯分 (Elo) 跨对手组合统一计算 8 个模型的综合实力与六维画像。',
    }),
  ];

  const leaderboardPath = resolve(outDir, 'leaderboard.json');
  writeFileSync(leaderboardPath, JSON.stringify({ generatedAt: new Date().toISOString(), datasets }, null, 2));
  console.log(`Exported leaderboard: ${leaderboardPath} (${allOfficial.length} matches)`);
}

main();
