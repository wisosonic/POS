import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// In development Vite serves the screen on 5175 and forwards /api to the lab backend; in production the backend serves the built files itself.
const lab = process.env.LAB_URL ?? 'http://127.0.0.1:4500';

export default defineConfig({
  plugins: [react()],
  server: { port: 5175, strictPort: true, proxy: { '/api': { target: lab, changeOrigin: false } } },
  build: { sourcemap: false },
});
