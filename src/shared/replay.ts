import { CONTROL_ZONE, DEFAULT_ACTION, FIXED_DT, MAX_TICKS, REPAIR_AMOUNT, REPAIR_INTERVAL_TICKS, REPAIR_PADS, REPAIR_RADIUS } from './constants';
import type { BounceEffect, EngineEvent, MatchResult, Obstacle, PublicState, Ruleset, StrategyState } from './types';

export interface ReplayTankMeta {
  id: string;
  name: string;
  color: string;
}

// Compact tuple per frame to keep GitHub Pages payload tiny:
// tank tuple: [x, y, angle, hp, cooldown, alive(0|1)]
// bullet tuple: [id, x, y, vx, vy, ownerIndex]
// strategy tuple: [holderIndex(-1 if none), contested(0|1), progressTicks, scoresArray, repairAvailBits, nextSpawnTicksArray]
// bounce tuple: [x, y, tick, flipX(0|1), flipY(0|1)]
export interface CompactFrame {
  t: number; // tick
  k: Array<[number, number, number, number, number, number]>;
  b: Array<[number, number, number, number, number, number]>;
  s?: [number, number, number, number[], number, Array<number | null>];
  e?: Array<[number, number, number, number, number]>;
}

export interface CompactReplay {
  id: string;
  title: string;
  subtitle: string;
  seed: number;
  mode: 'ffa' | 'duel';
  ruleset: Ruleset;
  sampleStep: number;
  width: number;
  height: number;
  obstacles: Obstacle[];
  tanks: ReplayTankMeta[];
  events: EngineEvent[];
  frames: CompactFrame[];
  result: MatchResult;
}

export interface ShowcaseReplaysFile {
  generatedAt: string;
  replays: CompactReplay[];
}

export function hydrateReplayFrame(replay: CompactReplay, frameIndex: number, speed = 1, status: PublicState['status'] = 'running'): PublicState {
  const safeIndex = Math.max(0, Math.min(replay.frames.length - 1, frameIndex));
  const frame = replay.frames[safeIndex];
  const tick = frame.t;

  const tanks = replay.tanks.map((meta, idx) => {
    const [x, y, angle, hp, cooldown, alive] = frame.k[idx];
    return {
      id: meta.id,
      name: meta.name,
      color: meta.color,
      x,
      y,
      angle,
      hp,
      cooldown,
      alive: alive === 1,
      action: { ...DEFAULT_ACTION },
    };
  });

  const bullets = frame.b.map(([id, x, y, vx, vy, ownerIdx]) => ({
    id,
    x,
    y,
    vx,
    vy,
    ownerId: replay.tanks[ownerIdx]?.id ?? '',
  }));

  let strategy: StrategyState | undefined;
  if (replay.ruleset === 'strategy' && frame.s) {
    const [holderIdx, contested, progressTicks, scores, availBits, nextSpawns] = frame.s;
    strategy = {
      controlZone: {
        ...CONTROL_ZONE,
        holderId: holderIdx >= 0 ? (replay.tanks[holderIdx]?.id ?? null) : null,
        contested: contested === 1,
        progressTicks,
      },
      repairPacks: REPAIR_PADS.map((pad, i) => ({
        ...pad,
        radius: REPAIR_RADIUS,
        available: Boolean(availBits & (1 << i)),
        nextSpawnTick: nextSpawns[i] ?? null,
        respawnIntervalTicks: REPAIR_INTERVAL_TICKS,
        healAmount: REPAIR_AMOUNT,
      })),
      controlScores: Object.fromEntries(replay.tanks.map((t, i) => [t.id, scores[i] ?? 0])),
    };
  }

  const bounceEffects: BounceEffect[] = (frame.e ?? []).map(([x, y, bt, fx, fy]) => ({
    x, y, tick: bt, flipX: fx === 1, flipY: fy === 1,
  }));

  // Events up to current tick (keep recent 80 for renderer effects & feed)
  const visibleEvents = replay.events.filter((ev) => ev.tick <= tick);

  // Derive live per-tank damage/kills/control/repairs up to current tick for HUD accuracy
  const stats = structuredClone(replay.result.stats);
  for (const id of Object.keys(stats)) {
    stats[id].damage = 0;
    stats[id].kills = 0;
    stats[id].controlPoints = 0;
    stats[id].repairsCollected = 0;
  }
  const nameToId = new Map(replay.tanks.map((t) => [t.name, t.id]));
  for (const ev of visibleEvents) {
    if (ev.type === 'hit') {
      const parts = ev.message.split(' 命中 ');
      if (parts.length === 2 && parts[0] !== parts[1]) {
        const attackerId = nameToId.get(parts[0]);
        if (attackerId && stats[attackerId]) stats[attackerId].damage++;
      }
    } else if (ev.type === 'kill') {
      const parts = ev.message.split(' 击毁 ');
      if (parts.length === 2 && parts[0] !== parts[1]) {
        const killerId = nameToId.get(parts[0]);
        if (killerId && stats[killerId]) stats[killerId].kills++;
      }
    } else if (ev.type === 'control') {
      const holderName = ev.message.split(' 控制区域')[0];
      const holderId = nameToId.get(holderName);
      if (holderId && stats[holderId]) stats[holderId].controlPoints++;
    } else if (ev.type === 'repair') {
      const tankName = ev.message.split(' 获得修复包')[0];
      const tankId = nameToId.get(tankName);
      if (tankId && stats[tankId]) stats[tankId].repairsCollected++;
    }
  }

  const isLast = safeIndex === replay.frames.length - 1;
  return {
    tick,
    elapsed: tick * FIXED_DT,
    duration: MAX_TICKS * FIXED_DT,
    status: isLast ? 'finished' : status,
    seed: replay.seed,
    speed,
    width: replay.width,
    height: replay.height,
    obstacles: replay.obstacles,
    tanks,
    bullets,
    peakBullets: replay.result.peakBullets,
    kills: replay.result.kills.filter((k) => k.tick <= tick),
    events: visibleEvents.slice(-80),
    winnerId: isLast ? replay.result.winnerId : null,
    stats,
    errors: {},
    mode: replay.mode,
    ruleset: replay.ruleset,
    strategy,
    bounceEffects,
    round: 1,
    totalRounds: 1,
  };
}
