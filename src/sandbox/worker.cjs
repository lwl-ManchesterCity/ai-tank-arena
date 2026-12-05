const vm = require('node:vm');
const { parentPort } = require('node:worker_threads');

let context;
let decide;

parentPort.on('message', (message) => {
  if (message.type === 'init') {
    try {
      const sandbox = { module: { exports: {} }, console: undefined };
      context = vm.createContext(sandbox, { codeGeneration: { strings: false, wasm: false } });
      new vm.Script(message.source, { filename: message.filename }).runInContext(context, { timeout: 100 });
      const candidate = typeof context.decide === 'function' ? context.decide : context.module.exports?.decide;
      if (typeof candidate !== 'function') throw new Error('bot must define decide(observation)');
      decide = candidate;
      parentPort.postMessage({ type: 'ready', requestId: message.requestId });
    } catch (error) {
      parentPort.postMessage({ type: 'error', requestId: message.requestId, error: String(error) });
    }
    return;
  }
  if (message.type === 'decide') {
    const started = performance.now();
    try {
      const value = decide(message.observation);
      parentPort.postMessage({ type: 'result', requestId: message.requestId, value, executionMs: performance.now() - started });
    } catch (error) {
      parentPort.postMessage({ type: 'error', requestId: message.requestId, error: String(error), executionMs: performance.now() - started });
    }
  }
});
