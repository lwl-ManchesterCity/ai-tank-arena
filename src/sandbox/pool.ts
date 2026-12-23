import { Worker } from 'node:worker_threads';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DEFAULT_ACTION, DECISION_TIMEOUT_MS } from '../shared/constants';
import type { BotDefinition, Observation, TankAction } from '../shared/types';
import type { MatchEngine } from '../engine/match';
import { loadAlgorithm, validateSource } from './loader';

interface PendingDecision {
  resolve: (result: DecisionResult) => void;
  timer: NodeJS.Timeout;
  requestId: number;
  tick: number;
}

export interface DecisionResult {
  id: string;
  tick: number;
  raw: unknown;
  valid: boolean;
  executionMs: number;
  error?: string;
  timedOut?: boolean;
}

interface WorkerSlot {
  worker: Worker;
  source: string;
  filename: string;
  pending?: PendingDecision;
  sequence: number;
  ready: boolean;
  readyWaiters: Array<() => void>;
  waiters: Array<{ observation: Observation; resolve: (result: DecisionResult) => void }>;
}

export interface SandboxPoolOptions {
  hardTimeoutMs?: number;
  softBudgetMs?: number;
}

export class SandboxPool {
  private readonly slots = new Map<string, WorkerSlot>();
  private readonly hardTimeoutMs: number;
  private readonly softBudgetMs?: number;
  private stopped = false;

  constructor(options: SandboxPoolOptions = {}) {
    this.hardTimeoutMs = options.hardTimeoutMs ?? DECISION_TIMEOUT_MS;
    this.softBudgetMs = options.softBudgetMs;
  }

  static fromSources(sources: Record<string, string>, options?: SandboxPoolOptions): SandboxPool {
    const pool = new SandboxPool(options);
    for (const [id, source] of Object.entries(sources)) {
      validateSource(source);
      pool.slots.set(id, pool.createSlot(id, source, `${id}/bot.js`));
    }
    return pool;
  }

  static async load(bots: BotDefinition[], options?: SandboxPoolOptions): Promise<SandboxPool> {
    const pool = new SandboxPool(options);
    await Promise.all(bots.map(async (bot) => {
      const algorithm = loadAlgorithm(fileURLToPath(new URL(`../../bots/${bot.file}`, import.meta.url)));
      pool.slots.set(bot.id, pool.createSlot(bot.id, algorithm.source, algorithm.filename));
    }));
    await pool.waitReady();
    return pool;
  }

  waitReady(timeoutMs = 500): Promise<void> {
    const pending = [...this.slots.values()].filter((slot) => !slot.ready);
    if (!pending.length) return Promise.resolve();
    return new Promise((resolve) => {
      let remaining = pending.length;
      const done = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(done, timeoutMs);
      for (const slot of pending) {
        slot.readyWaiters.push(() => {
          remaining--;
          if (remaining <= 0) done();
        });
      }
    });
  }

  isBusy(id: string): boolean {
    const slot = this.slots.get(id);
    return !slot || !slot.ready || Boolean(slot.pending);
  }

  private createSlot(id: string, source: string, filename: string): WorkerSlot {
    const worker = new Worker(new URL('./worker.cjs', import.meta.url));
    const slot: WorkerSlot = { worker, source, filename, sequence: 0, ready: false, readyWaiters: [], waiters: [] };
    const notifyReady = () => {
      for (const resolve of slot.readyWaiters.splice(0)) resolve();
    };
    worker.on('message', (message) => {
      if (this.stopped || ![...this.slots.values()].includes(slot)) return;
      if (message.type === 'ready') {
        slot.ready = true;
        notifyReady();
        const id = this.idFor(slot);
        const waiters = slot.waiters.splice(0);
        for (const waiter of waiters) void this.decide(id, waiter.observation).then(waiter.resolve);
        return;
      }
      const pending = slot.pending;
      if (!pending || message.requestId !== pending.requestId) return;
      this.clearPending(slot);
      const executionMs = Number(message.executionMs) || 0;
      if (message.type === 'result' && this.softBudgetMs !== undefined && executionMs > this.softBudgetMs) {
        pending.resolve({
          id, tick: pending.tick, raw: { ...DEFAULT_ACTION },
          valid: false, executionMs, error: `Decision exceeded ${this.softBudgetMs}ms budget (${executionMs.toFixed(1)}ms)`, timedOut: true,
        });
        return;
      }
      pending.resolve({
        id, tick: pending.tick, raw: message.type === 'result' ? message.value : { ...DEFAULT_ACTION },
        valid: message.type === 'result', executionMs, error: message.error,
      });
    });
    worker.on('message', (message) => {
      if (message.type === 'error' && message.requestId === -1) {
        notifyReady();
        this.restart(slot);
      }
    });
    worker.on('error', (error) => {
      const pending = slot.pending;
      if (pending) {
        this.clearPending(slot);
        pending.resolve({ id, tick: pending.tick, raw: { ...DEFAULT_ACTION }, valid: false, executionMs: 0, error: String(error) });
      }
      if (!this.stopped) this.restart(slot);
    });
    worker.on('exit', (code) => {
      if (code !== 0 && !this.stopped) this.restart(slot);
    });
    worker.postMessage({ type: 'init', source, filename, requestId: -1 });
    return slot;
  }

  private clearPending(slot: WorkerSlot): void {
    if (!slot.pending) return;
    clearTimeout(slot.pending.timer);
    slot.pending = undefined;
  }

  private restart(slot: WorkerSlot): void {
    if (this.stopped || ![...this.slots.values()].includes(slot)) return;
    this.clearPending(slot);
    void slot.worker.terminate();
    const replacement = this.createSlot(this.idFor(slot), slot.source, slot.filename);
    for (const [id, current] of this.slots) if (current === slot) this.slots.set(id, replacement);
  }

  private idFor(slot: WorkerSlot): string {
    for (const [id, candidate] of this.slots) if (candidate === slot) return id;
    throw new Error('Worker slot is not registered');
  }

  decide(id: string, observation: Observation): Promise<DecisionResult> {
    const slot = this.slots.get(id);
    if (!slot || this.stopped) return Promise.resolve(this.failure(id, observation.tick, 'Algorithm worker unavailable'));
    if (slot.pending) return Promise.resolve(this.failure(id, observation.tick, 'Previous decision is still running'));
    if (!slot.ready) {
      return new Promise((resolve) => slot.waiters.push({ observation, resolve }));
    }
    return new Promise((resolve) => {
      const requestId = ++slot.sequence;
      const timer = setTimeout(() => {
        if (slot.pending?.requestId !== requestId) return;
        this.clearPending(slot);
        resolve(this.failure(id, observation.tick, 'Decision timed out', true));
        this.restart(slot);
      }, this.hardTimeoutMs);
      slot.pending = { resolve, timer, requestId, tick: observation.tick };
      slot.worker.postMessage({ type: 'decide', observation, requestId });
    });
  }

  private failure(id: string, tick: number, error: string, timedOut = false): DecisionResult {
    return { id, tick, raw: { ...DEFAULT_ACTION }, valid: false, executionMs: 0, error, timedOut };
  }

  applyResult(engine: MatchEngine, result: DecisionResult): void {
    engine.setAction(result.id, result.raw);
    if (result.error) engine.recordError(result.id, result.timedOut ? 'timeouts' : 'errors', result.error);
    if (!result.error) engine.recordExecution(result.id, result.executionMs);
  }

  algorithmHashes(): Record<string, string> {
    return Object.fromEntries([...this.slots.entries()].map(([id, slot]) => [id, createHash('sha256').update(slot.source).digest('hex')]));
  }

  stop(): void {
    this.stopped = true;
    for (const slot of this.slots.values()) {
      this.clearPending(slot);
      void slot.worker.terminate();
    }
    this.slots.clear();
  }
}

export function defaultAction(): TankAction {
  return { ...DEFAULT_ACTION };
}
