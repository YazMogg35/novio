import { runMigrations } from '@novio/db/migrate';
import { buildApp } from './app';
import { createCollabServer } from './collab/server';
import { loadConfig } from './config';
import { createContext } from './context';
import { startWorker } from './worker/index';

type Mode = 'api' | 'collab' | 'worker' | 'migrate' | 'dev';

const mode = (process.argv[2] ?? 'api') as Mode;
const config = loadConfig();
const migrationsFolder = process.env.MIGRATIONS_DIR;

const shutdownHandlers: (() => Promise<unknown>)[] = [];
const onShutdown = (fn: () => Promise<unknown>) => shutdownHandlers.push(fn);

async function shutdown(signal: string) {
  console.log(`[novio] ${signal} reçu, arrêt…`);
  for (const fn of shutdownHandlers.reverse())
    await fn().catch((err: unknown) => console.error(err));
  process.exit(0);
}
process.once('SIGTERM', () => void shutdown('SIGTERM'));
process.once('SIGINT', () => void shutdown('SIGINT'));

async function startApi() {
  if (config.MIGRATE_ON_START) {
    await runMigrations(config.DATABASE_URL, migrationsFolder);
    console.log('[novio] migrations appliquées');
  }
  const ctx = createContext(config);
  const app = await buildApp(ctx);
  onShutdown(() => ctx.close());
  onShutdown(() => app.close());
  await app.listen({ host: config.HOST, port: config.PORT });
}

async function startCollab() {
  const ctx = createContext(config);
  const server = createCollabServer(ctx);
  onShutdown(() => ctx.close());
  onShutdown(() => server.destroy());
  await server.listen();
  console.log(`[novio] collab à l'écoute sur ${config.HOST}:${config.COLLAB_PORT}`);
}

async function startWorkerProcess() {
  const ctx = createContext(config);
  const { worker, health } = await startWorker(ctx);
  onShutdown(() => ctx.close());
  onShutdown(() => worker.close());
  onShutdown(async () => health.close());
  console.log('[novio] worker démarré');
}

switch (mode) {
  case 'api':
    await startApi();
    break;
  case 'collab':
    await startCollab();
    break;
  case 'worker':
    await startWorkerProcess();
    break;
  case 'migrate':
    await runMigrations(config.DATABASE_URL, migrationsFolder);
    console.log('[novio] migrations appliquées');
    process.exit(0);
    break;
  case 'dev':
    await startApi();
    await startCollab();
    await startWorkerProcess();
    break;
  default:
    console.error(`Mode inconnu : ${String(mode)} (api | collab | worker | migrate | dev)`);
    process.exit(1);
}
