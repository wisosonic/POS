import { buildApp } from './app';
import { markAbandoned, stopLeftoversOnce } from './store';

// The stress lab backend: `npm start` (or run.bat). It listens on 127.0.0.1 only. See docs/20-stress-lab.md.
const port = Number(process.env.PORT ?? 4500);

const left = stopLeftoversOnce();
if (left > 0) console.warn(`stopped ${left} program(s) left running by an earlier lab`);
const abandoned = markAbandoned();
if (abandoned > 0) console.warn(`${abandoned} run(s) were still marked as running when the lab last closed: marked as failed`);

const app = await buildApp();
await app.listen({ host: '127.0.0.1', port });
console.log(`The stress lab is on http://127.0.0.1:${port}`);

let closing = false;
const shutdown = async (signal: string) => {
  if (closing) return;
  closing = true;
  console.log(`${signal}: stopping the chain that is running, if any`);
  await app.runs.shutdown();
  await app.close();
  process.exit(0);
};
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
