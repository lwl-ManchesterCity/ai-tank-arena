import deepseekSource from '../../bots/deepseek/bot.js?raw';
import gptSource from '../../bots/gpt/bot.js?raw';
import grokSource from '../../bots/grok/bot.js?raw';
import qwenSource from '../../bots/qwen/bot.js?raw';
import minimaxSource from '../../bots/minimax/bot.js?raw';
import step5Source from '../../bots/step5/bot.js?raw';
import glm4Source from '../../bots/glm4/bot.js?raw';
import geminiSource from '../../bots/gemini/bot.js?raw';

export const BROWSER_BOT_SOURCES: Record<string, string> = {
  deepseek: deepseekSource,
  gpt: gptSource,
  grok: grokSource,
  qwen: qwenSource,
  minimax: minimaxSource,
  step5: step5Source,
  glm4: glm4Source,
  gemini: geminiSource,
};
