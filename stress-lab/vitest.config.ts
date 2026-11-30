import { defineConfig } from 'vitest/config';

// `unit`: pure logic, fast. `run`: a small REAL chain (HQ, a branch, two tills) started as processes: slow, needs the other projects installed.
export default defineConfig({
  test: {
    projects: [
      { test: { name: 'unit', include: ['tests/unit/**/*.test.ts'] } },
      { test: { name: 'run', include: ['tests/run/**/*.test.ts'], testTimeout: 300_000, hookTimeout: 300_000, fileParallelism: false } },
    ],
  },
});
