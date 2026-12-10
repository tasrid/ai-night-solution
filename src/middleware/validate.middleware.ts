import { Request, Response, NextFunction } from 'express';
import {
  DecideValidationError,
  validateEventPayloadStructure,
} from '../validators/decide.validator';

export function handleJsonParseError(
  err: unknown,
  _req: Request,
  res: Response,
  next: NextFunction
): void {
  if (
    typeof err === 'object' &&
    err !== null &&
    'type' in err &&
    (err as { type?: unknown }).type === 'entity.parse.failed'
  ) {
    res.status(400).json({ error: 'MALFORMED_JSON' });
    return;
  }
  next(err);
}

export function validateDecideRequest(
  req: Request,
  _res: Response,
  next: NextFunction
): void {
  try {
    validateEventPayloadStructure(req.body);
    next();
  } catch (err) {
    if (err instanceof DecideValidationError) {
      next(err);
      return;
    }
    next(err);
  }
}
