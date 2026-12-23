import { TICK_RATE } from '../shared/constants';
import { hydrateReplayFrame, type CompactReplay } from '../shared/replay';
import type { MatchResult, PublicState } from '../shared/types';
import { interpolateState } from './interpolation';
import type { BattleRenderer } from './renderer';

export interface ReplayIndexItem {
  id: string;
  title: string;
  subtitle: string;
  file: string;
  mode: 'ffa' | 'duel';
  ruleset: 'standard' | 'strategy';
  durationSeconds: number;
  winnerName: string;
  tanks: Array<{ id: string; name: string; color: string }>;
}

export class StaticReplayPlayer {
  private index: ReplayIndexItem[] = [];
  private cache = new Map<string, CompactReplay>();
  private replay: CompactReplay | null = null;
  private frameIndex = 0;
  private playing = false;
  private speed = 1;
  private lastRaf = 0;
  private frameProgress = 0;
  private rafId: number | null = null;
  private prevState: PublicState | null = null;
  private currState: PublicState | null = null;

  constructor(
    private readonly renderer: BattleRenderer,
    private readonly callbacks: {
      onIndexLoaded: (items: ReplayIndexItem[], activeId: string) => void;
      onState: (state: PublicState, frameIndex: number, totalFrames: number) => void;
      onResult: (result: MatchResult) => void;
      onPlayStateChange: (playing: boolean) => void;
    },
  ) {}

  async init(): Promise<void> {
    const res = await fetch('./showcase/replays/index.json');
    if (!res.ok) throw new Error('Unable to load showcase replay index');
    const data = (await res.json()) as { replays: ReplayIndexItem[] };
    this.index = data.replays ?? [];
    if (!this.index.length) return;
    this.callbacks.onIndexLoaded(this.index, this.index[0].id);
    await this.selectReplay(this.index[0].id, true);
  }

  async selectReplay(id: string, autoPlay = true): Promise<void> {
    const entry = this.index.find((item) => item.id === id);
    if (!entry) return;
    this.pause();
    let loaded = this.cache.get(id);
    if (!loaded) {
      const res = await fetch(`./showcase/${entry.file}`);
      if (!res.ok) throw new Error(`Unable to load replay ${id}`);
      loaded = (await res.json()) as CompactReplay;
      this.cache.set(id, loaded);
    }
    this.replay = loaded;
    this.frameIndex = 0;
    this.frameProgress = 0;
    this.prevState = null;
    this.currState = hydrateReplayFrame(loaded, 0, this.speed, autoPlay ? 'running' : 'idle');
    this.callbacks.onIndexLoaded(this.index, id);
    this.callbacks.onResult(loaded.result);
    this.emitFrame();
    if (autoPlay) this.play();
  }

  play(): void {
    if (!this.replay) return;
    if (this.frameIndex >= this.replay.frames.length - 1) {
      this.frameIndex = 0;
      this.frameProgress = 0;
      this.prevState = null;
    }
    this.playing = true;
    this.lastRaf = performance.now();
    this.callbacks.onPlayStateChange(true);
    if (this.rafId === null) this.rafId = requestAnimationFrame((now) => this.loop(now));
  }

  pause(): void {
    this.playing = false;
    this.callbacks.onPlayStateChange(false);
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.replay && this.currState) {
      this.currState = hydrateReplayFrame(this.replay, this.frameIndex, this.speed, 'paused');
      this.emitFrame();
    }
  }

  togglePlay(): void {
    if (this.playing) this.pause();
    else this.play();
  }

  restart(): void {
    if (!this.replay) return;
    this.frameIndex = 0;
    this.frameProgress = 0;
    this.prevState = null;
    this.play();
  }

  setSpeed(next: number): void {
    this.speed = next;
    if (this.replay) {
      this.currState = hydrateReplayFrame(this.replay, this.frameIndex, this.speed, this.playing ? 'running' : 'paused');
      this.emitFrame();
    }
  }

  seek(frameIndex: number): void {
    if (!this.replay) return;
    this.frameIndex = Math.max(0, Math.min(this.replay.frames.length - 1, Math.round(frameIndex)));
    this.frameProgress = 0;
    this.prevState = null;
    this.currState = hydrateReplayFrame(this.replay, this.frameIndex, this.speed, this.playing ? 'running' : 'paused');
    this.emitFrame();
  }

  seekToTick(targetTick: number, autoPlay = true): void {
    if (!this.replay) return;
    const clamped = Math.max(0, targetTick);
    let idx = 0;
    for (let i = 0; i < this.replay.frames.length; i++) {
      if (this.replay.frames[i].t <= clamped) idx = i;
      else break;
    }
    this.frameIndex = idx;
    this.frameProgress = 0;
    this.prevState = null;
    this.currState = hydrateReplayFrame(this.replay, this.frameIndex, this.speed, autoPlay ? 'running' : 'paused');
    this.emitFrame();
    if (autoPlay && !this.playing) this.play();
  }

  getAllKeyEvents(): CompactReplay['events'] {
    if (!this.replay) return [];
    return this.replay.events.filter((ev) => ev.type !== 'shot');
  }

  redrawCurrent(): void {
    if (this.currState) this.renderer.draw(this.currState);
  }

  private emitFrame(): void {
    if (!this.replay || !this.currState) return;
    this.renderer.draw(this.currState);
    this.callbacks.onState(this.currState, this.frameIndex, this.replay.frames.length);
  }

  private loop(now: number): void {
    this.rafId = null;
    if (!this.playing || !this.replay) return;
    const dtMs = Math.min(100, now - this.lastRaf);
    this.lastRaf = now;
    const stepMs = (1000 / TICK_RATE) * this.replay.sampleStep / Math.max(1, this.speed);
    this.frameProgress += dtMs / stepMs;

    let advanced = false;
    while (this.frameProgress >= 1 && this.frameIndex < this.replay.frames.length - 1) {
      this.frameProgress -= 1;
      this.prevState = this.currState;
      this.frameIndex++;
      this.currState = hydrateReplayFrame(this.replay, this.frameIndex, this.speed, 'running');
      advanced = true;
    }

    if (this.frameIndex >= this.replay.frames.length - 1) {
      this.playing = false;
      this.frameProgress = 0;
      this.currState = hydrateReplayFrame(this.replay, this.frameIndex, this.speed, 'finished');
      this.callbacks.onPlayStateChange(false);
      this.emitFrame();
      return;
    }

    if (this.currState) {
      const drawn = this.prevState
        ? interpolateState(this.prevState, this.currState, this.frameProgress, this.replay.sampleStep)
        : this.currState;
      this.renderer.draw(drawn);
      if (advanced) this.callbacks.onState(this.currState, this.frameIndex, this.replay.frames.length);
    }

    if (this.playing) this.rafId = requestAnimationFrame((next) => this.loop(next));
  }
}
