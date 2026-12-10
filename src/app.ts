import express, { Express } from 'express';
import { healthRouter } from './routes/health.routes';
import { decideRouter } from './routes/decide.routes';
import { errorMiddleware } from './middleware/error.middleware';
import { handleJsonParseError } from './middleware/validate.middleware';

export function createApp(): Express {
  const app = express();

  app.disable('x-powered-by');
  app.use(express.json({ limit: '2mb' }));
  app.use(handleJsonParseError);

  app.use(healthRouter);
  app.use(decideRouter);

  app.use(errorMiddleware);

  return app;
}