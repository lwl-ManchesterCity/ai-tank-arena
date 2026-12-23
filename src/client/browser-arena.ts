import { BOTS, BOT_CATALOG, TICK_MS } from '../shared/constants';
import type { ClientCommand, MatchResult, PublicState, Ruleset, ServerMessage } from '../shared/types';
import { MatchEngine } from '../engine/match';
import { BROWSER_BOT_SOURCES } from './bot-sources';
import { BrowserSandboxPool } from './browser-pool';

const STORAGE_KEY = 'tank-arena-browser-history-v1';

export interface StoredHistoryEntry {
  file: string;
  savedAt: number;
  result: MatchResult;
}

export function readBrowserHistory(): StoredHistoryEntry[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function appendBrowserHistory(result: MatchResult): void {
  try {
    const next: StoredHistoryEntry[] = [
      { file: `browser-${Date.now()}-${result.seed}.json`, savedAt: Date.now(), result },
      ...readBrowserHistory(),
    ].slice(0, 15);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors in private browsing.
  }
}

function randomSeed(): number {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return buf[0] >>> 0;
}

export class BrowserArena {
  engine = new MatchEngine(BOTS, 20261203);
  speed = 1;
  mode: 'ffa' | 'duel' = 'ffa';
  ruleset: Ruleset = 'standard';
  private pool?: BrowserSandboxPool;
  private selectedBots = BOTS;
  private timer?: number;
  private lastTime = 0;
  private accumulator = 0;
  private matchToken = 0;

  constructor(private readonly onMessage: (message: ServerMessage) => void) {}

  attach(): void {
    this.emitState();
  }

  private publicState(): PublicState {
    const state = this.engine.snapshot();
    return {
      ...state,
      speed: this.speed,
      mode: this.mode,
      availableBots: BOT_CATALOG.map(({ id, name, color }) => ({
        id, name, color, available: Boolean(BROWSER_BOT_SOURCES[id]),
      })),
    };
  }

  private emitState(): void {
    this.onMessage({ type: 'state', state: this.publicState() });
  }

  async command(command: ClientCommand): Promise<void> {
    switch (command.type) {
      case 'start': {
        const ids = command.botIds ?? this.selectedBots.map((bot) => bot.id);
        const validCount = this.mode === 'duel' ? (ids.length === 2 || ids.length === 4) : ids.length === 4;
        if (!Array.isArray(ids) || !validCount || new Set(ids).size !== ids.length) {
          throw new Error(this.mode === 'duel' ? '1v1 模式请选择 2 个不同的参赛模型' : '请选择 4 个不同的参赛模型');
        }
        const selected = ids.map((id) => BOT_CATALOG.find((bot) => bot.id === id));
        if (selected.some((bot) => !bot || !BROWSER_BOT_SOURCES[bot.id])) {
          throw new Error('所选模型的算法文件不存在');
        }
        const bots = selected as typeof BOTS;
        const activeBots = this.mode === 'duel' ? bots.slice(0, 2) : bots;
        const nextPool = await BrowserSandboxPool.load(activeBots);
        this.stopTimer();
        this.matchToken++;
        this.pool?.stop();
        this.pool = nextPool;
        this.selectedBots = bots;
        this.engine = new MatchEngine(activeBots, command.seed ?? randomSeed(), this.mode, 0, this.ruleset);
        this.engine.status = 'running';
        this.matchToken++;
        this.lastTime = performance.now();
        this.accumulator = 0;
        this.emitState();
        this.timer = window.setInterval(() => this.onTimer(), 1000 / 60);
        break;
      }
      case 'pause':
        if (this.engine.status === 'running') {
          this.stopTimer();
          this.matchToken++;
          this.engine.status = 'paused';
          this.emitState();
        }
        break;
      case 'resume':
        if (this.engine.status === 'paused') {
          this.engine.status = 'running';
          this.matchToken++;
          this.lastTime = performance.now();
          this.accumulator = 0;
          this.emitState();
          this.timer = window.setInterval(() => this.onTimer(), 1000 / 60);
        }
        break;
      case 'reset':
        this.stopTimer();
        this.engine = new MatchEngine(this.mode === 'duel' ? this.selectedBots.slice(0, 2) : this.selectedBots, this.engine.seed, this.mode, 0, this.ruleset);
        this.emitState();
        break;
      case 'speed':
        if ([1, 2, 4].includes(command.speed)) {
          this.speed = command.speed;
          this.emitState();
        }
        break;
      case 'mode':
        if (command.mode === 'ffa' || command.mode === 'duel') {
          this.stopTimer();
          this.mode = command.mode;
          if (this.mode === 'ffa' && this.selectedBots.length < 4) {
            const existing = new Set(this.selectedBots.map((bot) => bot.id));
            const fillers = BOT_CATALOG.filter((bot) => !existing.has(bot.id) && Boolean(BROWSER_BOT_SOURCES[bot.id]));
            this.selectedBots = [...this.selectedBots, ...fillers].slice(0, 4);
          }
          const previewBots = this.mode === 'duel' ? this.selectedBots.slice(0, 2) : this.selectedBots;
          this.engine = new MatchEngine(previewBots, this.engine.seed, this.mode, 0, this.ruleset);
          this.emitState();
        }
        break;
      case 'ruleset':
        if ((command.ruleset === 'standard' || command.ruleset === 'strategy') && command.ruleset !== this.ruleset) {
          this.stopTimer();
          this.ruleset = command.ruleset;
          const previewBots = this.mode === 'duel' ? this.selectedBots.slice(0, 2) : this.selectedBots;
          this.engine = new MatchEngine(previewBots, this.engine.seed, this.mode, 0, this.ruleset);
          this.emitState();
        }
        break;
    }
  }

  private onTimer(): void {
    const now = performance.now();
    this.accumulator += Math.min(250, now - this.lastTime) * this.speed;
    this.lastTime = now;
    let steps = 0;
    while (this.accumulator >= TICK_MS && steps < 8 && this.engine.status === 'running') {
      this.accumulator -= TICK_MS;
      this.runTick();
      steps++;
    }
  }

  private runTick(): void {
    const pool = this.pool;
    const engine = this.engine;
    const token = this.matchToken;
    if (!pool) return;
    const observations = engine.tanks
      .filter((tank) => tank.alive && !pool.isBusy(tank.id))
      .map((tank) => ({ tank, observation: engine.observationFor(tank.id) }));
    for (const { tank, observation } of observations) {
      void pool.decide(tank.id, observation).then((result) => {
        if (token === this.matchToken && this.engine === engine && engine.status === 'running') {
          pool.applyResult(engine, result);
        }
      });
    }
    engine.step();
    this.emitState();
    if (engine.status === 'finished') {
      this.stopTimer();
      const result: MatchResult = engine.result();
      appendBrowserHistory(result);
      this.onMessage({ type: 'results', results: [result] });
    }
  }

  private stopTimer(): void {
    if (this.timer !== undefined) window.clearInterval(this.timer);
    this.timer = undefined;
  }

  close(): void {
    this.stopTimer();
    this.pool?.stop();
  }
}
