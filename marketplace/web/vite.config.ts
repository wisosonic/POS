import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// The storefront lives under a path on the HQ domain for now (https://<domain>/shop/) and at the root of its own sub-domain later: the base is the only
// thing that changes (VITE_BASE=/ npm run build). In development Vite serves it on 5175 and forwards /shop/api to the program (docs/22 §7).
const base = process.env.VITE_BASE ?? '/shop/';
const market = process.env.MARKET_URL ?? 'http://127.0.0.1:4002';

export default defineConfig({
  base,
  plugins: [react()],
  server: {
    port: 5175,
    strictPort: true,
    proxy: { [`${base}api`]: { target: market, changeOrigin: false, rewrite: (p) => p.slice(base.length - 1) } },
  },
  build: { sourcemap: false },
});
