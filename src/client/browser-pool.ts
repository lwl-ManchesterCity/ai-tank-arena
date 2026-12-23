import { DECISION_TIMEOUT_MS, DEFAULT_ACTION } from '../shared/constants';
import type { BotDefinition, Observation } from '../shared/types';
import type { MatchEngine } from '../engine/match';
import { BROWSER_BOT_SOURCES } from './bot-sources';

export interface BrowserDecisionResult {
  id: string;
  tick: number;
  raw: unknown;
  valid: boolean;
  executionMs: number;
  error?: string;
  timedOut?: boolean;
}

interface PendingDecision {
  resolve: (result: BrowserDecisionResult) => void;
  timer: number;
  requestId: number;
  tick: number;
}

interface WorkerSlot {
  worker: Worker;
  blobUrl: string;
  source: string;
  pending?: PendingDecision;
  sequence: number;
  ready: boolean;
  readyWaiters: Array<() => void>;
}

function buildWorkerScript(source: string): string {
  // Shadow network/loader globals inside the isolated Web Worker before compiling the bot.
  return `
let decideFn = null;
self.onmessage = (event) => {
  const msg = event.data;
  if (msg.type === 'init') {
    try {
      const module = { exports: {} };
      const factory = new Function(
        'module', 'exports', 'fetch', 'XMLHttpRequest', 'WebSocket', 'importScripts', 'console',
        ${JSON.stringify(source)} + '\\n;return typeof decide === "function" ? decide : (module.exports && module.exports.decide);'
      );
      const candidate = factory(module, module.exports, undefined, undefined, undefined, undefined, undefined);
      if (typeof candidate !== 'function') throw new Error('bot must define decide(observation)');
      decideFn = candidate;
      self.postMessage({ type: 'ready', requestId: msg.requestId });
    } catch (error) {
      self.postMessage({ type: 'error', requestId: msg.requestId, error: String(error) });
    }
    return;
  }
  if (msg.type === 'decide') {
    const started = performance.now();
    try {
      const value = decideFn(msg.observation);
      self.postMessage({ type: 'result', requestId: msg.requestId, value, executionMs: performance.now() - started });
    } catch (error) {
      self.postMessage({ type: 'error', requestId: msg.requestId, error: String(error), executionMs: performance.now() - started });
    }
  }
};
`;
}

export class BrowserSandboxPool {
  private readonly slots = new Map<string, WorkerSlot>();
  private stopped = false;

  static async load(bots: BotDefinition[]): Promise<BrowserSandboxPool> {
    const pool = new BrowserSandboxPool();
    for (const bot of bots) {
      const source = BROWSER_BOT_SOURCES[bot.id];
      if (!source) throw new Error(`Missing browser bot source for ${bot.id}`);
      pool.slots.set(bot.id, pool.createSlot(bot.id, source));
    }
    await pool.waitReady();
    return pool;
  }

  private createSlot(id: string, source: string): WorkerSlot {
    const blob = new Blob([buildWorkerScript(source)], { type: 'application/javascript' });
    const blobUrl = URL.createObjectURL(blob);
    const worker = new Worker(blobUrl);
    const slot: WorkerSlot = { worker, blobUrl, source, sequence: 0, ready: false, readyWaiters: [] };
    const notifyReady = () => {
      for (const resolve of slot.readyWaiters.splice(0)) resolve();
    };

    worker.onmessage = (event) => {
      if (this.stopped || this.slots.get(id) !== slot) return;
      const message = event.data;
      if (message.type === 'ready') {
        slot.ready = true;
        notifyReady();
        return;
      }
      if (message.type === 'error' && message.requestId === -1) {
        notifyReady();
        this.restart(id, slot);
        return;
      }
      const pending = slot.pending;
      if (!pending || message.requestId !== pending.requestId) return;
      this.clearPending(slot);
      pending.resolve({
        id,
        tick: pending.tick,
        raw: message.type === 'result' ? message.value : { ...DEFAULT_ACTION },
        valid: message.type === 'result',
        executionMs: Number(message.executionMs) || 0,
        error: message.error,
      });
    };

    worker.onerror = (event) => {
      const pending = slot.pending;
      if (pending) {
        this.clearPending(slot);
        pending.resolve({
          id, tick: pending.tick, raw: { ...DEFAULT_ACTION }, valid: false, executionMs: 0, error: event.message || 'Worker error',
        });
      }
      if (!this.stopped) this.restart(id, slot);
    };

    worker.postMessage({ type: 'init', requestId: -1 });
    return slot;
  }

  waitReady(timeoutMs = 800): Promise<void> {
    const pending = [...this.slots.values()].filter((slot) => !slot.ready);
    if (!pending.length) return Promise.resolve();
    return new Promise((resolve) => {
      let remaining = pending.length;
      const done = () => {
        window.clearTimeout(timer);
        resolve();
      };
      const timer = window.setTimeout(done, timeoutMs);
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

  private clearPending(slot: WorkerSlot): void {
    if (!slot.pending) return;
    window.clearTimeout(slot.pending.timer);
    slot.pending = undefined;
  }

  private restart(id: string, slot: WorkerSlot): void {
    if (this.stopped || this.slots.get(id) !== slot) return;
    this.clearPending(slot);
    slot.worker.terminate();
    URL.revokeObjectURL(slot.blobUrl);
    this.slots.set(id, this.createSlot(id, slot.source));
  }

  decide(id: string, observation: Observation): Promise<BrowserDecisionResult> {
    const slot = this.slots.get(id);
    if (!slot || this.stopped) return Promise.resolve(this.failure(id, observation.tick, 'Algorithm worker unavailable'));
    if (!slot.ready || slot.pending) return Promise.resolve(this.failure(id, observation.tick, 'Previous decision is still running'));
    return new Promise((resolve) => {
      const requestId = ++slot.sequence;
      const timer = window.setTimeout(() => {
        if (slot.pending?.requestId !== requestId) return;
        this.clearPending(slot);
        resolve(this.failure(id, observation.tick, 'Decision timed out', true));
        this.restart(id, slot);
      }, DECISION_TIMEOUT_MS);
      slot.pending = { resolve, timer, requestId, tick: observation.tick };
      slot.worker.postMessage({ type: 'decide', observation, requestId });
    });
  }

  private failure(id: string, tick: number, error: string, timedOut = false): BrowserDecisionResult {
    return { id, tick, raw: { ...DEFAULT_ACTION }, valid: false, executionMs: 0, error, timedOut };
  }

  applyResult(engine: MatchEngine, result: BrowserDecisionResult): void {
    engine.setAction(result.id, result.raw);
    if (result.error) engine.recordError(result.id, result.timedOut ? 'timeouts' : 'errors', result.error);
    if (!result.error) engine.recordExecution(result.id, result.executionMs);
  }

  stop(): void {
    this.stopped = true;
    for (const slot of this.slots.values()) {
      this.clearPending(slot);
      slot.worker.terminate();
      URL.revokeObjectURL(slot.blobUrl);
    }
    this.slots.clear();
  }
}
