import type { RequestHandler } from 'express';
import type { ZodTypeAny } from 'zod';
import { HttpError } from './errorHandler';

interface Schemas {
  body?: ZodTypeAny;
  params?: ZodTypeAny;
  query?: ZodTypeAny;
}

/**
 * Parses the request with Zod and replaces it with the parsed value. Unknown
 * keys are stripped, which is how a `role` sent at signup is ignored.
 */
export function validate(schemas: Schemas): RequestHandler {
  return (req, _res, next) => {
    for (const part of ['params', 'query', 'body'] as const) {
      const schema = schemas[part];
      if (!schema) continue;
      const result = schema.safeParse(req[part] ?? {});
      if (!result.success) {
        next(
          new HttpError(400, 'validation_error', 'Invalid request', {
            where: part,
            issues: result.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
          }),
        );
        return;
      }
      (req as unknown as Record<string, unknown>)[part] = result.data;
    }
    next();
  };
}
