import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

const shared = (p: string) => fileURLToPath(new URL('./shared/src/' + p, import.meta.url));
const alias = {
  '@pos/shared/money': shared('money.ts'),
  '@pos/shared/pricing': shared('pricing.ts'),
  '@pos/shared/barcode': shared('barcode.ts'),
  '@pos/shared/receipt': shared('receipt.ts'),
  '@pos/shared/translit': shared('translit.ts'),
};

// The branch server's own tests. (The tests that need HQ as well are in cloud-hq/tests/system.)
export default defineConfig({
  resolve: { alias },
  test: {
    projects: [
      { extends: true, test: { name: 'db', include: ['tests/db/**/*.test.ts'], testTimeout: 30_000, hookTimeout: 90_000 } }, // a server engine makes a database and its 500 statements in a hook
      { extends: true, test: { name: 'unit', include: ['tests/unit/**/*.test.ts'] } },
      {
        extends: true,
        test: { name: 'integration', include: ['tests/integration/**/*.test.ts'], testTimeout: 60_000, hookTimeout: 180_000 },
      },
      { extends: true, test: { name: 'migration', include: ['tests/migration/**/*.test.ts'], testTimeout: 600_000, hookTimeout: 600_000 } },
    ],
  },
});
