import { afterEach, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { WebSocket, WebSocketServer } from 'ws';
import { Arena } from '../src/server/arena';
import { runDeterministicMatch } from '../src/server/match-runner';
import { BOTS } from '../src/shared/constants';
import type { MatchResult, ServerMessage } from '../src/shared/types';

function withoutTimings(result: MatchResult) {
  return {
    ...result,
    stats: Object.fromEntries(Object.entries(result.stats).map(([id, stats]) => [id, { ...stats, totalExecutionMs: 0, averageExecutionMs: 0 }])),
  };
}

describe('match integration', () => {
  it('completes a full four-bot match in isolated Workers', async () => {
    const result = await runDeterministicMatch(BOTS, 20261203);
    expect(result.ticks).toBeGreaterThan(1);
    expect(result.ticks).toBeLessThanOrEqual(2700);
    expect(result.botIds).toHaveLength(4);
    expect(result.winnerId).not.toBeNull();
    expect(result.stats[BOTS[0].id].decisions).toBe(result.ticks);
    expect(result.stats[BOTS[1].id].decisions).toBe(result.ticks);
    expect(result.stats[BOTS[2].id].decisions).toBe(result.ticks);
    expect(result.stats[BOTS[3].id].decisions).toBe(result.ticks);
    expect(Object.values(result.stats).reduce((sum, stats) => sum + stats.errors + stats.timeouts, 0)).toBe(0);
  }, 30000);

  it('reproduces the same result with the same seed and algorithms', async () => {
    const first = await runDeterministicMatch(BOTS, 777);
    const second = await runDeterministicMatch(BOTS, 777);
    expect(withoutTimings(second)).toEqual(withoutTimings(first));
  }, 60000);

  it('completes a two-bot duel', async () => {
    const result = await runDeterministicMatch(BOTS, 12, 'duel');
    expect(result.botIds).toEqual([BOTS[0].id, BOTS[1].id]);
    expect(result.winnerId).not.toBeNull();
  }, 30000);
});

describe('WebSocket integration', () => {
  let server: Server | undefined;
  let wss: WebSocketServer | undefined;
  let arena: Arena | undefined;
  let client: WebSocket | undefined;

  afterEach(async () => {
    client?.close();
    arena?.close();
    await new Promise<void>((resolve) => wss?.close(() => resolve()) ?? resolve());
    await new Promise<void>((resolve) => server?.close(() => resolve()) ?? resolve());
  });

  it('streams running state and accepts start, pause, resume, speed, and reset', async () => {
    arena = new Arena();
    server = createServer();
    wss = new WebSocketServer({ server, path: '/ws' });
    wss.on('connection', (socket) => {
      void arena!.attach({ send: (message) => socket.send(JSON.stringify(message)) });
      socket.on('message', (data) => void arena!.command(JSON.parse(data.toString())));
    });
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    client = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const messages: ServerMessage[] = [];
    client.on('message', (data) => messages.push(JSON.parse(data.toString())));
    await new Promise<void>((resolve) => client!.once('open', resolve));
    await new Promise((resolve) => setTimeout(resolve, 50));
    client.send(JSON.stringify({ type: 'start', seed: 55 }));
    await new Promise((resolve) => setTimeout(resolve, 250));
    client.send(JSON.stringify({ type: 'pause' }));
    await new Promise((resolve) => setTimeout(resolve, 80));
    client.send(JSON.stringify({ type: 'resume' }));
    await new Promise((resolve) => setTimeout(resolve, 100));
    client.send(JSON.stringify({ type: 'speed', speed: 4 }));
    await new Promise((resolve) => setTimeout(resolve, 80));
    client.send(JSON.stringify({ type: 'reset' }));
    await new Promise((resolve) => setTimeout(resolve, 80));
    const states = messages.filter((message): message is Extract<ServerMessage, { type: 'state' }> => message.type === 'state').map((message) => message.state);
    expect(states[0].status).toBe('idle');
    expect(states.some((state) => state.status === 'running' && state.tick > 0)).toBe(true);
    expect(states.some((state) => state.status === 'paused')).toBe(true);
    expect(states.some((state) => state.speed === 4)).toBe(true);
    expect(states.at(-1)?.status).toBe('idle');
    expect(states.at(-1)?.tick).toBe(0);
    expect(states[0].tanks).toHaveLength(4);
  });
});
