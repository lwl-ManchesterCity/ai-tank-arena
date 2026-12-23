import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { BOTS, BOT_CATALOG } from '../src/shared/constants';
import { runTournament } from '../src/server/tournament';
import type { Ruleset } from '../src/shared/types';

interface Options {
  seed: number;
  mode: 'ffa' | 'duel';
  ruleset: Ruleset;
  repeat: number;
  out?: string;
  varySeeds: boolean;
  rotateSpawns: boolean;
  botIds?: string[];
}

function parseArgs(): Options {
  const args = process.argv.slice(2);
  const options: Options = { seed: 20261203, mode: 'ffa', ruleset: 'standard', repeat: 1, varySeeds: false, rotateSpawns: false };
  for (let index = 0; index < args.length; index++) {
    const key = args[index];
    const value = args[index + 1];
    if (key === '--rotate-spawns') options.rotateSpawns = true;
    else if (key === '--bots' && value) options.botIds = value.split(',');
    else if (key === '--vary-seeds') options.varySeeds = true;
    else if (key === '--seed' && value) options.seed = Number(value);
    else if (key === '--mode' && value) options.mode = value === '1v1' ? 'duel' : value as Options['mode'];
    else if (key === '--ruleset' && value) options.ruleset = value as Ruleset;
    else if (key === '--repeat' && value) options.repeat = Number(value);
    else if (key === '--out' && value) options.out = value;
    else if (key === '--help') {
      console.log('Usage: npm run battle -- [--seed N] [--mode ffa|duel] [--ruleset standard|strategy] [--repeat N] [--vary-seeds] [--rotate-spawns] [--bots id,id,id,id] [--out results/file.json]');
      process.exit(0);
    }
  }
  if (!Number.isInteger(options.seed) || options.seed < 0 || options.seed > 0xffffffff || !Number.isInteger(options.repeat) || options.repeat < 1) {
    throw new Error('seed must be a non-negative integer and repeat must be at least 1');
  }
  if (!['ffa', 'duel'].includes(options.mode)) throw new Error('mode must be ffa or duel');
  if (!['standard', 'strategy'].includes(options.ruleset)) throw new Error('ruleset must be standard or strategy');
  return options;
}

const options = parseArgs();
const selected = options.botIds ? options.botIds.map((id) => BOT_CATALOG.find((bot) => bot.id === id)) : BOTS;
if (selected.some((bot) => !bot) || selected.length < 2 || (options.mode === 'ffa' && selected.length !== 4) || new Set(selected.map((bot) => bot?.id)).size !== selected.length) throw new Error('请提供有效且不重复的模型 ID；混战需要四个模型');
const bots = selected as typeof BOTS;
if (options.rotateSpawns && options.mode !== 'ffa') throw new Error('--rotate-spawns 仅适用于四车混战');
const started = performance.now();
const report = await runTournament(bots, options.seed, options.mode, options.repeat, options.varySeeds, options.rotateSpawns, options.ruleset);
const output = resolve(options.out ?? `results/match-${Date.now()}.json`);
mkdirSync(resolve(output, '..'), { recursive: true });
writeFileSync(output, JSON.stringify(report, null, 2));

console.log(`模式: ${options.mode === 'ffa' ? '四车混战' : '1v1 循环赛'} · ${options.ruleset === 'strategy' ? '战略' : '标准'} | 种子: ${options.seed} | 场次: ${report.matches.length}`);
console.table(report.standings.map((row) => ({
  算法: row.name, 胜场: row.wins, 负场: row.losses, 平局: row.draws, 存活率: `${(row.survivalRate * 100).toFixed(1)}%`,
  总伤害: row.totalDamage, 超时: report.matches.reduce((sum, m) => sum + (m.stats[row.botId]?.timeouts ?? 0), 0), 命中率: `${(row.averageAccuracy * 100).toFixed(1)}%`,
  ...(options.ruleset === 'strategy' ? {
    控制积分: report.matches.reduce((sum, m) => sum + (m.stats[row.botId]?.controlPoints ?? 0), 0),
    修复包: report.matches.reduce((sum, m) => sum + (m.stats[row.botId]?.repairsCollected ?? 0), 0),
  } : {}),
})));
for (const [index, match] of report.matches.entries()) {
  const winner = bots.find((bot) => bot.id === match.winnerId)?.name ?? '平局';
  console.log(`第 ${index + 1} 场 (种子 ${match.seed}，峰值子弹 ${match.peakBullets}): ${match.ticks} tick (${match.durationSeconds.toFixed(2)}s), ${winner}`);
}
if (options.repeat > 1 && !options.varySeeds && !options.rotateSpawns) console.log(`固定种子复现: ${report.reproducible ? '通过' : '失败'}`);
console.log(`结果已保存: ${output}`);
console.log(`总耗时: ${((performance.now() - started) / 1000).toFixed(2)}s`);
if (!options.varySeeds && !options.rotateSpawns && !report.reproducible) process.exitCode = 1;
