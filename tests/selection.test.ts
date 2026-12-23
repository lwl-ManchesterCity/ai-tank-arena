import { describe, expect, it } from 'vitest';
import { Arena } from '../src/server/arena';
import type { ServerMessage } from '../src/shared/types';

describe('participant selection', () => {
  it('exposes the catalog and rejects invalid or unavailable participants', async () => {
    const arena = new Arena();
    try {
      const messages: ServerMessage[] = [];
      await arena.attach({ send: (message) => messages.push(message) });
      const state = messages[0];
      expect(state.type).toBe('state');
      if (state.type !== 'state') throw new Error('missing state');
      expect(state.state.availableBots?.find((bot) => bot.id === 'minimax')).toBeDefined();
      expect(state.state.availableBots?.find((bot) => bot.id === 'step5')?.available).toBe(true);
      expect(state.state.availableBots?.find((bot) => bot.id === 'glm4')?.available).toBe(true);
      await expect(arena.command({ type: 'start', botIds: ['gpt', 'grok', 'qwen'] })).rejects.toThrow('4');
      await expect(arena.command({ type: 'start', botIds: ['gpt', 'gpt', 'qwen', 'grok'] })).rejects.toThrow('4');
      await expect(arena.command({ type: 'start', botIds: ['gpt', 'grok', 'qwen', 'missing'] })).rejects.toThrow('不存在');
    } finally { arena.close(); }
  });
  it('starts with selected models in the requested order', async () => {
    const arena = new Arena();
    try {
      const ids = ['qwen', 'glm4', 'gpt', 'deepseek'];
      await arena.command({ type: 'start', botIds: ids, seed: 123 });
      expect(arena.engine.tanks.map((tank) => tank.id)).toEqual(ids);
    } finally { arena.close(); }
  });
});
