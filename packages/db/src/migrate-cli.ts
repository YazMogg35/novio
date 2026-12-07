import { runMigrations } from './migrate';

const url = process.env.DATABASE_URL ?? 'postgres://novio:novio@127.0.0.1:55432/novio';
await runMigrations(url);
console.log('Migrations applied');
