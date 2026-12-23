import { provenance } from './provenance';
import { mkdirSync, writeFileSync } from 'node:fs';
import { randomInt } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { BOTS, BOT_CATALOG, FIXED_DT, TICK_MS } from '../shared/constants';
import type { ClientCommand, MatchResult, PublicState, Ruleset, ServerMessage } from '../shared/types';
import { MatchEngine } from '../engine/match';
import { SandboxPool } from '../sandbox/pool';

interface Client {
  send(message: ServerMessage): void;
}

export class Arena {
  engine = new MatchEngine(BOTS, 20261203);
  speed = 1;
  mode: 'ffa' | 'duel' = 'ffa';
  ruleset: Ruleset = 'standard';
  private pool?: SandboxPool;
  private matchProvenance?: ReturnType<typeof provenance>;
  private selectedBots = BOTS;
  private timer?: NodeJS.Timeout;
  private lastTime = 0;
  private accumulator = 0;
  private matchToken = 0;
  private readonly clients = new Set<Client>();

  async attach(client: Client): Promise<void> {
    this.clients.add(client);
    client.send({ type: 'state', state: this.publicState() });
  }

  detach(client: Client): void {
    this.clients.delete(client);
  }

  private broadcast(message: ServerMessage): void {
    for (const client of this.clients) {
      try { client.send(message); } catch { this.clients.delete(client); }
    }
  }

  private publicState(): PublicState {
    const state = this.engine.snapshot();
    return { ...state, speed: this.speed, mode: this.mode, availableBots: BOT_CATALOG.map(({ id, name, color, file }) => ({ id, name, color, available: existsSync(fileURLToPath(new URL(`../../bots/${file}`, import.meta.url))) })) };
  }

  private emitState(): void {
    this.broadcast({ type: 'state', state: this.publicState() });
  }

  async command(command: ClientCommand): Promise<void> {
    switch (command.type) {
      case 'start': {
        const ids = command.botIds ?? this.selectedBots.map((bot) => bot.id);
        const required = this.mode === 'duel' ? 2 : 4;
        const validCount = this.mode === 'duel' ? (ids.length === 2 || ids.length === 4) : ids.length === 4;
        if (!Array.isArray(ids) || !validCount || new Set(ids).size !== ids.length) {
          throw new Error(this.mode === 'duel' ? '1v1 模式请选择 2 个不同的参赛模型' : `请选择 ${required} 个不同的参赛模型`);
        }
        const selected = ids.map((id) => BOT_CATALOG.find((bot) => bot.id === id));
        if (selected.some((bot) => !bot || !existsSync(fileURLToPath(new URL(`../../bots/${bot.file}`, import.meta.url))))) throw new Error('所选模型的算法文件不存在');
        const bots = selected as typeof BOTS;
        const activeBots = this.mode === 'duel' ? bots.slice(0, 2) : bots;
        const nextPool = await SandboxPool.load(activeBots);
        this.stopTimer();
        this.matchToken++;
        this.pool?.stop();
        this.pool = nextPool;
        this.matchProvenance = provenance(nextPool, 'live');
        this.selectedBots = bots;
        this.engine = new MatchEngine(activeBots, command.seed ?? randomInt(0, 0x100000000), this.mode, 0, this.ruleset);
        this.engine.status = 'running';
        this.matchToken++;
        this.lastTime = performance.now();
        this.accumulator = 0;
        this.emitState();
        this.timer = setInterval(() => this.onTimer(), 1000 / 60);
        this.timer.unref();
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
          this.timer = setInterval(() => this.onTimer(), 1000 / 60);
          this.timer.unref();
        }
        break;
      case 'reset':
        this.stopTimer();
        this.engine = new MatchEngine(this.selectedBots, this.engine.seed, this.mode, 0, this.ruleset);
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
            const fillers = BOT_CATALOG.filter((bot) => !existing.has(bot.id) && existsSync(fileURLToPath(new URL(`../../bots/${bot.file}`, import.meta.url))));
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
          this.engine = new MatchEngine(this.selectedBots, this.engine.seed, this.mode, 0, this.ruleset);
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
    // Workers run independently; physics never awaits a decision or the whole group.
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
      const result = { ...engine.result(), provenance: this.matchProvenance };
      try {
        mkdirSync('results', { recursive: true });
        writeFileSync(`results/live-${Date.now()}-${engine.seed}.json`, JSON.stringify(result, null, 2));
      } catch (error) {
        this.broadcast({ type: 'error', message: `比赛记录保存失败：${String(error)}` });
      }
      this.broadcast({ type: 'results', results: [result] });
    }
  }

  private stopTimer(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  close(): void {
    this.stopTimer();
    this.pool?.stop();
    this.clients.clear();
  }
}

export { FIXED_DT };
