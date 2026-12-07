import { z } from 'zod';
import { idSchema, isoDate } from './common';

export const fileSchema = z.object({
  id: idSchema,
  workspaceId: idSchema,
  pageId: idSchema.nullable(),
  filename: z.string(),
  mime: z.string(),
  size: z.number().int(),
  createdAt: isoDate,
  /** Short-lived signed URL usable in <img src> without an Authorization header. */
  url: z.string(),
});
export type FileInfo = z.infer<typeof fileSchema>;

export const fileUrlResponse = z.object({ url: z.string(), expiresAt: isoDate });
