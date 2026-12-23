import type { BotDefinition } from './types';

export const TICK_RATE = 30;
export const TICK_MS = 1000 / TICK_RATE;
export const FIXED_DT = 1 / TICK_RATE;
export const MATCH_SECONDS = 90;
export const MAX_TICKS = TICK_RATE * MATCH_SECONDS;
export const MAP_WIDTH = 960;
export const MAP_HEIGHT = 640;
export const TANK_RADIUS = 17;
export const TANK_HP = 3;
export const MOVE_SPEED = 90;
export const TURN_SPEED = Math.PI * 1.6;
export const BULLET_SPEED = 300;
export const BULLET_RADIUS = 3;
export const FIRE_COOLDOWN = 0.6;
export const DECISION_TIMEOUT_MS = 20;
export const BATCH_HARD_TIMEOUT_MS = 100;
export const CONTROL_ZONE = { x: 480, y: 200, radius: 42, ticksPerPoint: 3 * TICK_RATE } as const;
export const REPAIR_PADS = [
  { id: 'west', x: 120, y: 245 },
  { id: 'east', x: 840, y: 395 },
] as const;
export const REPAIR_RADIUS = 24;
export const REPAIR_FIRST_TICK = 15 * TICK_RATE;
export const REPAIR_INTERVAL_TICKS = 20 * TICK_RATE;
export const REPAIR_AMOUNT = 1;
export const BOUNCE_EFFECT_TICKS = 6;
export const DEFAULT_ACTION = { move: 'stop', turn: 'none', fire: false } as const;

export const BOTS: BotDefinition[] = [
  { id: 'deepseek', name: 'DeepSeek', color: '#4f8cff', file: 'deepseek/bot.js' },
  { id: 'gpt', name: 'GPT', color: '#41d39a', file: 'gpt/bot.js' },
  { id: 'grok', name: 'Grok', color: '#f5a524', file: 'grok/bot.js' },
  { id: 'qwen', name: 'Qwen', color: '#ef5da8', file: 'qwen/bot.js' },
];

export const BOT_CATALOG: BotDefinition[] = [
  ...BOTS,
  { id: 'minimax', name: 'MiniMax', color: '#9b6ce4', file: 'minimax/bot.js' },
  { id: 'step5', name: 'Step-5', color: '#e16b55', file: 'step5/bot.js' },
  { id: 'glm4', name: 'GLM', color: '#31a6bd', file: 'glm4/bot.js' },
  { id: 'gemini', name: 'Gemini', color: '#435fc4', file: 'gemini/bot.js' },
];

export const SPAWNS = [
  { x: 60, y: 50, angle: Math.PI / 4 },
  { x: MAP_WIDTH - 60, y: 50, angle: (Math.PI * 3) / 4 },
  { x: MAP_WIDTH - 60, y: MAP_HEIGHT - 50, angle: (-Math.PI * 3) / 4 },
  { x: 60, y: MAP_HEIGHT - 50, angle: -Math.PI / 4 },
];
