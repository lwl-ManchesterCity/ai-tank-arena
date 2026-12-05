import { defineConfig } from 'vitest/config';

export default defineConfig({
  server: { host: '127.0.0.1', port: 5177, strictPort: true },
  build: { target: 'es2022' },
  test: { include: ['tests/**/*.test.ts'], testTimeout: 10000, pool: 'forks', poolOptions: { forks: { singleFork: true } } },
});
