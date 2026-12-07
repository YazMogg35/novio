import { z } from 'zod';

export const idSchema = z.uuid();
export const isoDate = z.string();

export const idParams = z.object({ id: idSchema });
export type IdParams = z.infer<typeof idParams>;

export const errorResponse = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    details: z.unknown().optional(),
  }),
});
export type ErrorResponse = z.infer<typeof errorResponse>;

export const okResponse = z.object({ ok: z.literal(true) });
