import 'dotenv/config';
import { createApp } from './app';
import { getEnv } from './config/env';
import { prisma } from './utils/prisma';
import { logger } from './utils/logger';

async function startServer(): Promise<void> {
  const env = getEnv();
  const app = createApp();

  const server = app.listen(env.PORT, () => {
    logger.info('Night Watch engine listening', {
      port: env.PORT,
      env: env.NODE_ENV,
    });
  });

  const shutdown = async (signal: string) => {
    logger.info('Shutting down Night Watch engine', { signal });
    server.close(async () => {
      try {
        await prisma.$disconnect();
      } catch (err) {
        logger.error('Error disconnecting Prisma client', {
          error: err instanceof Error ? err.message : String(err),
        });
      }
      process.exit(0);
    });
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

void startServer();