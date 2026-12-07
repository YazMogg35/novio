import { z } from 'zod';
import { idSchema, isoDate } from './common';

export const searchQuery = z.object({
  q: z.string().trim().max(200),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export const searchResultSchema = z.object({
  id: idSchema,
  parentId: idSchema.nullable(),
  title: z.string(),
  icon: z.string().nullable(),
  updatedAt: isoDate,
  /** Content excerpt; matches are wrapped in «« and »» markers (never HTML). */
  snippet: z.string(),
});
export type SearchResult = z.infer<typeof searchResultSchema>;
