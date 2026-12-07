import type { NextFunction, Request, Response } from 'express';
import { z, type ZodSchema } from 'zod';
import { ApiError } from '../utils/ApiError';

type Part = 'body' | 'query' | 'params';

/** Validate+coerce a request part against a Zod schema, replacing it with the parsed value. */
function validate(part: Part, schema: ZodSchema) {
  return (req: Request, _res: Response, next: NextFunction) => {
    const result = schema.safeParse(req[part]);
    if (!result.success) {
      return next(
        ApiError.badRequest('Validation failed', result.error.flatten().fieldErrors),
      );
    }
    // query/params are read-only getters in some setups; assign defensively.
    if (part === 'body') req.body = result.data;
    else Object.assign(req[part], result.data);
    next();
  };
}

export const validateBody = (schema: ZodSchema) => validate('body', schema);
export const validateQuery = (schema: ZodSchema) => validate('query', schema);
export const validateParams = (schema: ZodSchema) => validate('params', schema);

/**
 * Boolean query/body flag. Unlike `z.coerce.boolean()` (which turns the string "false" into `true`,
 * since any non-empty string is truthy), only "true"/"1"/"yes"/"on" mean true and
 * "false"/"0"/"no"/"off"/"" mean false. Anything else is a validation error.
 */
export const boolFlag = () =>
  z.preprocess((v) => {
    if (typeof v === 'boolean' || v === undefined) return v;
    const s = String(v).trim().toLowerCase();
    if (['true', '1', 'yes', 'on'].includes(s)) return true;
    if (['false', '0', 'no', 'off', ''].includes(s)) return false;
    return v;
  }, z.boolean().optional());
