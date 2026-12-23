export type MoveAction = 'forward' | 'backward' | 'stop';
export type TurnAction = 'left' | 'right' | 'none';

export interface TankAction {
  move: MoveAction;
  turn: TurnAction;
  turnAmount?: number;
  fire: boolean;
}

export interface Obstacle {
  x: number;
  y: number;
  width: number;
  height: number;
  kind: 'steel' | 'brick';
}

export type Ruleset = 'standard' | 'strategy';

export interface ControlZone {
  x: number;
  y: number;
  radius: number;
  ticksPerPoint: number;
  holderId: string | null;
  contested: boolean;
  progressTicks: number;
}

export interface RepairPack {
  id: string;
  x: number;
  y: number;
  radius: number;
  available: boolean;
  nextSpawnTick: number | null;
  respawnIntervalTicks: number;
  healAmount: number;
}

export interface StrategyState {
  controlZone: ControlZone;
  repairPacks: RepairPack[];
  controlScores: Record<string, number>;
}

export interface BounceEffect {
  x: number;
  y: number;
  tick: number;
  flipX: boolean;
  flipY: boolean;
}

export interface Observation {
  tick: number;
  map: { width: number; height: number; obstacles: Obstacle[] };
  self: { x: number; y: number; angle: number; hp: number; cooldown: number };
  enemies: Array<{ id: string; x: number; y: number; angle: number; hp: number }>;
  bullets: Array<{ id: string; x: number; y: number; vx: number; vy: number; ownerId: string }>;
  strategy?: StrategyState;
  selfId?: string;
}

export interface TankState {
  id: string;
  name: string;
  color: string;
  x: number;
  y: number;
  angle: number;
  hp: number;
  cooldown: number;
  alive: boolean;
  action: TankAction;
}

export interface BulletState {
  id: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  ownerId: string;
  bounces?: number;
}

export interface AlgorithmStats {
  decisions: number;
  errors: number;
  timeouts: number;
  invalidActions: number;
  totalExecutionMs: number;
  averageExecutionMs: number;
  executionSamples: number;
  distanceTravelled: number;
  shots: number;
  hits: number;
  ricochetHits?: number;
  damage: number;
  damageTaken: number;
  selfDamage: number;
  selfDestructs: number;
  blockedMoveTicks: number;
  kills: number;
  clutchKills?: number;
  survivedSeconds: number;
  controlPoints: number;
  repairsCollected: number;
}

export interface KillEvent {
  tick: number;
  killerId: string;
  victimId: string;
}

export interface BotDefinition {
  id: string;
  name: string;
  color: string;
  file: string;
}

export interface EngineEvent {
  type: 'kill' | 'shot' | 'hit' | 'end' | 'control' | 'repair';
  tick: number;
  message: string;
}

export interface PublicState {
  tick: number;
  elapsed: number;
  duration: number;
  status: 'idle' | 'running' | 'paused' | 'finished';
  seed: number;
  speed: number;
  width: number;
  height: number;
  obstacles: Obstacle[];
  tanks: TankState[];
  bullets: BulletState[];
  peakBullets: number;
  kills: KillEvent[];
  events: EngineEvent[];
  winnerId: string | null;
  stats: Record<string, AlgorithmStats>;
  errors: Record<string, string>;
  mode: 'ffa' | 'duel';
  ruleset: Ruleset;
  strategy?: StrategyState;
  bounceEffects?: BounceEffect[];
  round: number;
  totalRounds: number;
  availableBots?: Array<{ id: string; name: string; color: string; available: boolean }>;
}

export interface MatchResult {
  seed: number;
  mode: 'ffa' | 'duel';
  ruleset: Ruleset;
  durationSeconds: number;
  ticks: number;
  winnerId: string | null;
  ranking: string[];
  stats: Record<string, AlgorithmStats>;
  kills: KillEvent[];
  botIds: string[];
  peakBullets: number;
  spawnRotation: number;
  initialPositions: Array<{ id: string; x: number; y: number; angle: number }>;
  timeline: EngineEvent[];
  provenance?: { mode: 'live' | 'batch'; algorithmHashes: Record<string, string>; rulesHash: string };
}

export type ClientCommand =
  | { type: 'start'; seed?: number; botIds?: string[] }
  | { type: 'pause' }
  | { type: 'resume' }
  | { type: 'reset' }
  | { type: 'speed'; speed: number }
  | { type: 'ruleset'; ruleset: Ruleset }
  | { type: 'mode'; mode: 'ffa' | 'duel' };

export type ServerMessage =
  | { type: 'state'; state: PublicState }
  | { type: 'error'; message: string }
  | { type: 'results'; results: MatchResult[] };

export interface BotSource {
  decide: (observation: Observation) => unknown;
}
