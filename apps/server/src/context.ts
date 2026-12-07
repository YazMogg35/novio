import { createDb, type Database } from '@novio/db';
import { Redis } from 'ioredis';
import type { Config } from './config';
import { Queue } from 'bullmq';
import { parseMasterKey, SecretBox } from './lib/crypto';
import { NullMailer, QueueMailer, SmtpMailer, type Mailer } from './lib/mail';
import { createStorage, type Storage } from './lib/storage';
import { TokenService } from './lib/tokens';

export interface AppContext {
  config: Config;
  db: Database;
  redis: Redis;
  storage: Storage;
  tokens: TokenService;
  secrets: SecretBox;
  /** Queued mailer for request handlers (no-op when SMTP is not configured). */
  mailer: Mailer;
  /** Direct SMTP access (worker, admin test e-mail); null when SMTP is not configured. */
  smtp: SmtpMailer | null;
  queue: Queue;
  close: () => Promise<void>;
}

export const QUEUE_NAME = 'novio';

export function createContext(config: Config): AppContext {
  const dbHandle = createDb(config.DATABASE_URL);
  const redis = new Redis(config.REDIS_URL, { maxRetriesPerRequest: 3, lazyConnect: false });
  const queue = new Queue(QUEUE_NAME, {
    connection: redis.duplicate({ maxRetriesPerRequest: null }),
  });
  return {
    config,
    db: dbHandle.db,
    redis,
    storage: createStorage(config),
    tokens: new TokenService(config.JWT_SECRET, config.ACCESS_TOKEN_TTL),
    secrets: new SecretBox(parseMasterKey(config.MASTER_KEY)),
    mailer: config.mailEnabled ? new QueueMailer(queue) : new NullMailer(),
    smtp: config.mailEnabled ? new SmtpMailer(config) : null,
    queue,
    close: async () => {
      await queue.close();
      await dbHandle.close();
      redis.disconnect();
    },
  };
}
