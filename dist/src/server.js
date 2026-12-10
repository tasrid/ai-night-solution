"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
require("dotenv/config");
const app_1 = require("./app");
const env_1 = require("./config/env");
const prisma_1 = require("./utils/prisma");
const logger_1 = require("./utils/logger");
async function startServer() {
    const env = (0, env_1.getEnv)();
    const app = (0, app_1.createApp)();
    const server = app.listen(env.PORT, () => {
        logger_1.logger.info('Night Watch engine listening', {
            port: env.PORT,
            env: env.NODE_ENV,
        });
    });
    const shutdown = async (signal) => {
        logger_1.logger.info('Shutting down Night Watch engine', { signal });
        server.close(async () => {
            try {
                await prisma_1.prisma.$disconnect();
            }
            catch (err) {
                logger_1.logger.error('Error disconnecting Prisma client', {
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
