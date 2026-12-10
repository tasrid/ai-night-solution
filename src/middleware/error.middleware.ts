import { NextFunction, Request, Response } from 'express';
import { DecideValidationError } from '../validators/decide.validator';
import { logger } from '../utils/logger';

export function errorMiddleware(
  err: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction
): void {
  if (err instanceof DecideValidationError) {
    res.status(err.httpStatus).json({ error: err.code });
    return;
  }

  logger.error('Unhandled error in request pipeline', {
    error: err instanceof Error ? err.message : String(err),
  });

  res.status(500).json({ error: 'INTERNAL_SERVER_ERROR' });
}