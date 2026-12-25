import { createHash } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { basename, dirname, relative, resolve } from 'node:path';
import { MatchEngine } from '../src/engine/match';
import { loadAlgorithm } from '../src/sandbox/loader';
import { SandboxPool } from '../src/sandbox/pool';
import { runDeterministicMatch } from '../src/server/match-runner';
import { BOT_CATALOG } from '../src/shared/constants';
import type { BotDefinition, MatchResult, Ruleset } from '../src/shared/types';

interface CliOptions {
  files: string[];
  out?: string;
  stdRounds: number;
  strRounds: number;
}

function parseArgs(): CliOptions {
  const args = process.argv.slice(2);
  const files: string[] = [];
  let out: string | undefined;
  let stdRounds = 3; // 3 seeds x 4 spawn rotations = 12 matches
  let strRounds = 2; // 2 seeds x 4 spawn rotations = 8 matches

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--out' && args[i + 1]) {
      out = args[++i];
    } else if (arg === '--files' && args[i + 1]) {
      files.push(...args[++i].split(',').map((s) => s.trim()).filter(Boolean));
    } else if (arg === '--std-rounds' && args[i + 1]) {
      stdRounds = Math.max(1, Number(args[++i]) || 3);
    } else if (arg === '--str-rounds' && args[i + 1]) {
      strRounds = Math.max(1, Number(args[++i]) || 2);
    } else if (!arg.startsWith('--')) {
      files.push(arg);
    }
  }
  return { files, out, stdRounds, strRounds };
}

function toChallengerBot(filePath: string): BotDefinition {
  const abs = resolve(filePath);
  const botsRoot = resolve(process.cwd(), 'bots');
  const rel = relative(botsRoot, abs).replace(/\\/g, '/');
  if (rel.startsWith('..') || !rel.endsWith('.js')) {
    throw new Error(`挑战者算法必须位于 bots/<id>/bot.js 下：${filePath}`);
  }
  const folderId = basename(dirname(abs));
  const existing = BOT_CATALOG.find((b) => b.id === folderId);
  return {
    id: folderId,
    name: existing ? `${existing.name} (PR)` : `${folderId} (Challenger)`,
    color: existing?.color ?? '#6366f1',
    file: rel,
  };
}

function pickDefenders(challengerId: string, preferred: string[]): BotDefinition[] {
  const defenders: BotDefinition[] = [];
  for (const id of preferred) {
    if (id === challengerId) continue;
    const found = BOT_CATALOG.find((b) => b.id === id);
    if (found) defenders.push(found);
    if (defenders.length === 3) break;
  }
  for (const bot of BOT_CATALOG) {
    if (defenders.length === 3) break;
    if (bot.id !== challengerId && !defenders.some((d) => d.id === bot.id)) {
      defenders.push(bot);
    }
  }
  return defenders;
}

interface ModeSummary {
  ruleset: Ruleset;
  matches: number;
  wins: number;
  placements: [number, number, number, number];
  avgSurvivalSec: number;
  avgDamage: number;
  kills: number;
  hits: number;
  ricochetHits: number;
  selfDamage: number;
  controlPoints: number;
  repairs: number;
  avgExecMs: number;
  errors: number;
  timeouts: number;
  invalidActions: number;
}

function summarize(botId: string, ruleset: Ruleset, matches: MatchResult[]): ModeSummary {
  const placements: [number, number, number, number] = [0, 0, 0, 0];
  let wins = 0;
  let survivalSum = 0;
  let damage = 0;
  let kills = 0;
  let hits = 0;
  let ricochetHits = 0;
  let selfDamage = 0;
  let controlPoints = 0;
  let repairs = 0;
  let execMs = 0;
  let execSamples = 0;
  let errors = 0;
  let timeouts = 0;
  let invalidActions = 0;

  for (const m of matches) {
    if (m.winnerId === botId) wins++;
    const rankIdx = m.ranking.indexOf(botId);
    if (rankIdx >= 0 && rankIdx < 4) placements[rankIdx]++;
    const s = m.stats[botId];
    if (!s) continue;
    survivalSum += s.survivedSeconds;
    damage += s.damage;
    kills += s.kills;
    hits += s.hits;
    ricochetHits += s.ricochetHits ?? 0;
    selfDamage += s.selfDamage;
    controlPoints += s.controlPoints;
    repairs += s.repairsCollected;
    execMs += s.totalExecutionMs;
    execSamples += s.executionSamples;
    errors += s.errors;
    timeouts += s.timeouts;
    invalidActions += s.invalidActions;
  }

  return {
    ruleset,
    matches: matches.length,
    wins,
    placements,
    avgSurvivalSec: matches.length ? survivalSum / matches.length : 0,
    avgDamage: matches.length ? damage / matches.length : 0,
    kills,
    hits,
    ricochetHits,
    selfDamage,
    controlPoints,
    repairs,
    avgExecMs: execSamples ? execMs / execSamples : 0,
    errors,
    timeouts,
    invalidActions,
  };
}

async function runSmokeCheck(challenger: BotDefinition, defenders: BotDefinition[]): Promise<void> {
  const lineup = [challenger, ...defenders];
  const pool = await SandboxPool.load(lineup);
  try {
    for (const ruleset of ['standard', 'strategy'] as Ruleset[]) {
      const engine = new MatchEngine(lineup, 42, 'ffa', 0, ruleset);
      const res = await pool.decide(challenger.id, engine.observationFor(challenger.id));
      pool.applyResult(engine, res);
      if (res.error) throw new Error(`[${ruleset}] 冒烟执行异常: ${res.error}`);
      if (engine.stats[challenger.id].invalidActions > 0) {
        throw new Error(`[${ruleset}] 返回了非法动作: ${JSON.stringify(res.raw)}`);
      }
    }
  } finally {
    pool.stop();
  }
}

async function evaluateChallenger(filePath: string, stdRounds: number, strRounds: number): Promise<{ markdown: string; passed: boolean }> {
  const abs = resolve(filePath);
  if (!existsSync(abs)) {
    return { markdown: `### ❌ \`${filePath}\`\n\n文件不存在，跳过评测。\n`, passed: false };
  }

  let challenger: BotDefinition;
  let sha12 = '';
  try {
    challenger = toChallengerBot(filePath);
    const loaded = loadAlgorithm(abs);
    sha12 = createHash('sha256').update(loaded.source).digest('hex').slice(0, 12);
  } catch (error) {
    return {
      markdown: `### ❌ 静态安全校验未通过：\`${filePath}\`\n\n> **错误原因**：\`${(error as Error).message}\`\n\n请检查是否使用了禁用 API（如 \`require\` / \`fetch\` / \`eval\` / \`process\`）或存在 JS 语法错误。\n`,
      passed: false,
    };
  }

  const stdDefenders = pickDefenders(challenger.id, ['qwen', 'gpt', 'glm4', 'gemini']);
  const strDefenders = pickDefenders(challenger.id, ['qwen', 'gemini', 'glm4', 'gpt']);

  try {
    await runSmokeCheck(challenger, stdDefenders);
  } catch (error) {
    return {
      markdown: `### ❌ 沙箱冒烟测试未通过：\`${filePath}\` (\`${sha12}\`)\n\n> **错误原因**：\`${(error as Error).message}\`\n`,
      passed: false,
    };
  }

  // Standard trial: stdRounds seeds x 4 spawn rotations
  const stdLineup = [challenger, ...stdDefenders];
  const stdMatches: MatchResult[] = [];
  for (let r = 0; r < stdRounds; r++) {
    for (let rot = 0; rot < 4; rot++) {
      stdMatches.push(await runDeterministicMatch(stdLineup, 4001 + r, 'ffa', rot, 'standard'));
    }
  }

  // Strategy trial: strRounds seeds x 4 spawn rotations
  const strLineup = [challenger, ...strDefenders];
  const strMatches: MatchResult[] = [];
  for (let r = 0; r < strRounds; r++) {
    for (let rot = 0; rot < 4; rot++) {
      strMatches.push(await runDeterministicMatch(strLineup, 4101 + r, 'ffa', rot, 'strategy'));
    }
  }

  const std = summarize(challenger.id, 'standard', stdMatches);
  const str = summarize(challenger.id, 'strategy', strMatches);
  const totalErrors = std.errors + str.errors;
  const totalInvalid = std.invalidActions + str.invalidActions;
  const totalTimeouts = std.timeouts + str.timeouts;
  const passed = totalErrors === 0 && totalInvalid === 0;

  const fmtRow = (label: string, s: ModeSummary, extra: string) => {
    const wr = s.matches ? ((s.wins / s.matches) * 100).toFixed(1) : '0.0';
    const ric = s.hits ? `${((s.ricochetHits / s.hits) * 100).toFixed(0)}%` : '0%';
    const dist = s.placements.join(' / ');
    return `| ${label} | ${s.wins} / ${s.matches} (**${wr}%**) | ${dist} | ${s.avgSurvivalSec.toFixed(1)}s | ${s.avgDamage.toFixed(2)} | ${ric} | ${s.selfDamage} | ${s.avgExecMs.toFixed(2)}ms | ${extra} |`;
  };

  const combinedWinRate = ((std.wins + str.wins) / (std.matches + str.matches)) * 100;
  const verdict = !passed
    ? '⚠️ 存在脚本异常或非法动作，请修复后再合并。'
    : combinedWinRate >= 35
      ? '🔥 表现极其强悍！在四强守擂局中胜率突破 35%，已具备顶尖梯队实力。'
      : combinedWinRate >= 20
        ? '⚔️ 具备扎实竞争力！能够稳定在守擂三强手中抢下胜场。'
        : '🛡️ 已通过安全与稳定性校验，建议结合下方自伤与存活数据继续打磨策略。';

  const markdown = [
    `### ${passed ? '✅' : '⚠️'} 挑战者：\`${filePath}\`（指纹 \`${sha12}\`）`,
    '',
    `- **安全与合规**：语法校验通过 · 沙箱隔离通过 · 异常 \`${totalErrors}\` / 超时 \`${totalTimeouts}\` / 非法动作 \`${totalInvalid}\``,
    `- **守擂阵容**：标准赛对阵 **${stdDefenders.map((b) => b.name).join(' / ')}**；战略赛对阵 **${strDefenders.map((b) => b.name).join(' / ')}**`,
    `- **擂台评语**：${verdict}`,
    '',
    '| 模式 | 胜场 (胜率) | 名次分布 (1/2/3/4) | 均存活 | 场均伤害 | 反弹命中占比 | 累计自伤 | 均耗时 | 战略指标 |',
    '| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- |',
    fmtRow('标准对战', std, '—'),
    fmtRow('战略对战', str, `控 ${str.controlPoints} 分 · 修 ${str.repairs} 包`),
    '',
  ].join('\n');

  return { markdown, passed };
}

async function main(): Promise<void> {
  const options = parseArgs();
  const targets = [...new Set(options.files.filter((f) => /^bots\/[^/]+\/bot\.js$/.test(f.replace(/\\/g, '/'))))];

  if (!targets.length) {
    const emptyMsg = '## 🏟️ Tank Arena PR 自动打擂报告\n\n本次 PR 未检测到 `bots/<id>/bot.js` 算法文件改动，跳过打擂试赛。\n';
    if (options.out) writeFileSync(resolve(options.out), emptyMsg);
    console.log(emptyMsg);
    return;
  }

  const started = performance.now();
  const sections: string[] = [
    '<!-- tank-arena-pr-report -->',
    '## 🏟️ Tank Arena PR 自动打擂报告',
    '',
    '> 挑战者算法已在隔离 Worker 沙箱中完成静态安全扫描、标准/战略双模式冒烟测试，并迎战当前守擂三强完成出生位轮换试赛。',
    '',
  ];

  let allPassed = true;
  for (const file of targets) {
    console.log(`Evaluating challenger: ${file} ...`);
    const res = await evaluateChallenger(file, options.stdRounds, options.strRounds);
    if (!res.passed) allPassed = false;
    sections.push(res.markdown);
  }

  const elapsed = ((performance.now() - started) / 1000).toFixed(1);
  sections.push(`<sub>本次自动打擂总耗时 ${elapsed}s · 由 Tank Arena CI 机器人自动生成</sub>\n`);

  const report = sections.join('\n');
  if (options.out) writeFileSync(resolve(options.out), report);
  console.log('\n' + report);

  if (!allPassed) process.exitCode = 1;
}

await main();
