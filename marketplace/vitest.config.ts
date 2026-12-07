import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Another engine (POS_TEST_ENGINE) makes a database and its tables for every shop a test starts, so its timeouts are longer.
  test: {
    include: ['tests/**/*.test.ts'],
    testTimeout: process.env.POS_TEST_ENGINE && process.env.POS_TEST_ENGINE !== 'sqlite' ? 120_000 : 30_000,
    hookTimeout: 120_000,
  },
});
