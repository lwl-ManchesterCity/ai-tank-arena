import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { MatchEngine } from '../src/engine/match';
import { SandboxPool } from '../src/sandbox/pool';
import { provenance } from '../src/server/provenance';
import { computeLeaderboard } from '../src/shared/analytics';
import { BATCH_HARD_TIMEOUT_MS, BOT_CATALOG } from '../src/shared/constants';
import type { CompactFrame, CompactReplay } from '../src/shared/replay';
import type { MatchResult, Ruleset } from '../src/shared/types';

function readJsonl(filePath: string): MatchResult[] {
  const raw = readFileSync(resolve(filePath), 'utf8').trim();
  if (!raw) return [];
  return raw.split('\n').filter(Boolean).map((line) => JSON.parse(line) as MatchResult);
}

function r0(n: number): number {
  return Math.round(n);
}

function r2(n: number): number {
  return Math.round(n * 100) / 100;
}

async function recordReplay(config: {
  id: string;
  title: string;
  subtitle: string;
  botIds: string[];
  seed: number;
  mode: 'ffa' | 'duel';
  ruleset: Ruleset;
  sampleStep?: number;
}): Promise<CompactReplay> {
  const sampleStep = config.sampleStep ?? 3;
  const bots = config.botIds.map((id) => {
    const found = BOT_CATALOG.find((b) => b.id === id);
    if (!found) throw new Error(`Unknown bot id: ${id}`);
    return found;
  });

  const engine = new MatchEngine(bots, config.seed, config.mode, 0, config.ruleset);
  const pool = await SandboxPool.load(bots, { hardTimeoutMs: BATCH_HARD_TIMEOUT_MS });
  const version = provenance(pool, 'batch');
  const frames: CompactFrame[] = [];
  const tankIndex = new Map(engine.tanks.map((t, i) => [t.id, i]));

  const capture = () => {
    const snap = engine.snapshot();
    const frame: CompactFrame = {
      t: snap.tick,
      k: snap.tanks.map((t) => [r0(t.x), r0(t.y), r2(t.angle), t.hp, r2(t.cooldown), t.alive ? 1 : 0]),
      b: snap.bullets.map((b) => [b.id, r0(b.x), r0(b.y), r0(b.vx), r0(b.vy), tankIndex.get(b.ownerId) ?? 0]),
    };
    if (snap.strategy) {
      const z = snap.strategy.controlZone;
      let availBits = 0;
      snap.strategy.repairPacks.forEach((p, idx) => {
        if (p.available) availBits |= 1 << idx;
      });
      frame.s = [
        z.holderId ? (tankIndex.get(z.holderId) ?? -1) : -1,
        z.contested ? 1 : 0,
        z.progressTicks,
        snap.tanks.map((t) => snap.strategy!.controlScores[t.id] ?? 0),
        availBits,
        snap.strategy.repairPacks.map((p) => p.nextSpawnTick),
      ];
    }
    if (snap.bounceEffects?.length) {
      frame.e = snap.bounceEffects.map((e) => [r0(e.x), r0(e.y), e.tick, e.flipX ? 1 : 0, e.flipY ? 1 : 0]);
    }
    frames.push(frame);
  };

  try {
    capture();
    while (engine.status !== 'finished') {
      const aliveTanks = engine.tanks.filter((tank) => tank.alive);
      const decisions = await Promise.all(aliveTanks.map((tank) => pool.decide(tank.id, engine.observationFor(tank.id))));
      for (const result of decisions) pool.applyResult(engine, result);
      engine.step();
      if (engine.tick % sampleStep === 0) {
        capture();
      }
    }
    if (frames.at(-1)?.t !== engine.tick) capture();
    const result: MatchResult = { ...engine.result(), provenance: version };
    return {
      id: config.id,
      title: config.title,
      subtitle: config.subtitle,
      seed: config.seed,
      mode: config.mode,
      ruleset: config.ruleset,
      sampleStep,
      width: 960,
      height: 640,
      obstacles: engine.obstacles,
      tanks: engine.tanks.map(({ id, name, color }) => ({ id, name, color })),
      events: engine.events,
      frames,
      result,
    };
  } finally {
    pool.stop();
  }
}

async function main(): Promise<void> {
  const outDir = resolve(process.cwd(), 'public/showcase');
  mkdirSync(outDir, { recursive: true });

  // 1. Export official leaderboard datasets from archived 330 matches
  const ranking280 = readJsonl('results/ranking-7models-1701-1702.jsonl');
  const gemini50 = readJsonl('results/gemini-gpt-minimax-glm-standard-1801-1850.jsonl');
  const allOfficial = [...ranking280, ...gemini50];

  const datasets = [
    computeLeaderboard(allOfficial, {
      id: 'all-official',
      label: '全部官方赛报 · 330 场',
      description: '合并 280 场七模型综合评测与 50 场 Gemini 专项评测，使用 Pairwise Elo 跨组合统一排名。',
    }),
    computeLeaderboard(ranking280, {
      id: 'ranking-280',
      label: '七模型综合赛 · 280 场',
      description: '2026-12-17 标准模式，7 模型任选 4 车共 35 组对手 × 2 种子 × 4 出生位轮换。',
    }),
    computeLeaderboard(gemini50, {
      id: 'gemini-50',
      label: 'Gemini 专项赛 · 50 场',
      description: '2026-12-22 标准模式，GPT / Gemini / GLM / MiniMax 连续 50 种子轮换出生位。',
    }),
  ];

  const leaderboardPath = resolve(outDir, 'leaderboard.json');
  writeFileSync(leaderboardPath, JSON.stringify({ generatedAt: new Date().toISOString(), datasets }, null, 2));
  console.log(`Exported leaderboard: ${leaderboardPath} (${datasets.length} datasets)`);

  // 2. Record 3 showcase replays using real engine & bots
  const replays: CompactReplay[] = [];
  const specs = [
    {
      id: 'strategy-ffa',
      title: '战略混战 · GPT vs Gemini vs Qwen vs GLM',
      subtitle: 'v2.1 战略模式：控制区争夺、双侧修复包与高密度反弹弹幕',
      botIds: ['gpt', 'gemini', 'qwen', 'glm4'],
      seed: 20261223,
      mode: 'ffa' as const,
      ruleset: 'strategy' as const,
    },
    {
      id: 'standard-ffa',
      title: '标准混战 · GPT vs Gemini vs DeepSeek vs Grok',
      subtitle: '经典永久反弹四车自由混战，多模型走位与弹幕规避实录',
      botIds: ['gpt', 'gemini', 'deepseek', 'grok'],
      seed: 1805,
      mode: 'ffa' as const,
      ruleset: 'standard' as const,
    },
    {
      id: 'duel-gpt-gemini',
      title: '巅峰 1v1 · GPT vs Gemini',
      subtitle: '两强正面单挑：战略控制区与极限反弹几何对决',
      botIds: ['gpt', 'gemini'],
      seed: 20261225,
      mode: 'duel' as const,
      ruleset: 'strategy' as const,
    },
  ];

  const replaysDir = resolve(outDir, 'replays');
  mkdirSync(replaysDir, { recursive: true });
  rmSync(resolve(outDir, 'replays.json'), { force: true });

  const indexEntries = [];
  for (const spec of specs) {
    console.log(`Recording replay: ${spec.title} (seed=${spec.seed})...`);
    const replay = await recordReplay(spec);
    const winnerName = replay.tanks.find((t) => t.id === replay.result.winnerId)?.name ?? '平局';
    const filePath = resolve(replaysDir, `${spec.id}.json`);
    writeFileSync(filePath, JSON.stringify(replay));
    const sizeKb = (readFileSync(filePath).byteLength / 1024).toFixed(1);
    console.log(`  -> ${replay.result.durationSeconds.toFixed(1)}s, ${replay.frames.length} frames, winner=${winnerName}, ${sizeKb} KB`);
    indexEntries.push({
      id: replay.id,
      title: replay.title,
      subtitle: replay.subtitle,
      file: `replays/${replay.id}.json`,
      mode: replay.mode,
      ruleset: replay.ruleset,
      durationSeconds: replay.result.durationSeconds,
      winnerName,
      tanks: replay.tanks,
    });
  }

  writeFileSync(resolve(replaysDir, 'index.json'), JSON.stringify({
    generatedAt: new Date().toISOString(),
    replays: indexEntries,
  }, null, 2));
  console.log(`Exported replay index: ${resolve(replaysDir, 'index.json')}`);
}

await main();
