import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

const CORRELATION_HEADER = 'x-correlation-id';
const REQUEST_ID_HEADER = 'x-request-id';
const SAFE_ID_REGEX = /^[a-zA-Z0-9._-]{8,64}$/;

const correlationStorage = new AsyncLocalStorage<string>();

export function sanitizeCorrelationId(raw: unknown): string {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (SAFE_ID_REGEX.test(trimmed)) {
      return trimmed;
    }
  }
  return randomUUID();
}

export function getCorrelationId(): string | undefined {
  return correlationStorage.getStore();
}

export function runWithCorrelationId<T>(correlationId: string, fn: () => T): T {
  return correlationStorage.run(correlationId, fn);
}

export function extractOrCreateCorrelationId(req: Request): string {
  const existing = (req as { id?: unknown }).id;
  if (typeof existing === 'string' && existing.length > 0) {
    return existing;
  }
  const headerVal = req.headers[CORRELATION_HEADER] ?? req.headers[REQUEST_ID_HEADER];
  const raw = Array.isArray(headerVal) ? headerVal[0] : headerVal;
  const id = sanitizeCorrelationId(raw);
  (req as { id?: string }).id = id;
  return id;
}

export function correlationMiddleware(req: Request, res: Response, next: NextFunction): void {
  const correlationId = extractOrCreateCorrelationId(req);
  res.setHeader(CORRELATION_HEADER, correlationId);
  correlationStorage.run(correlationId, () => {
    next();
  });
}
