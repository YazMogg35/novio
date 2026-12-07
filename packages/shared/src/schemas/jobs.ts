import { z } from 'zod';
import { idSchema, isoDate } from './common';

export const jobType = z.enum(['import', 'export', 'meeting']);
export const jobStatus = z.enum(['queued', 'running', 'done', 'failed']);

export const importReportSchema = z.object({
  pagesCreated: z.number().int(),
  filesUploaded: z.number().int(),
  rootPages: z.array(z.object({ id: idSchema, title: z.string() })),
  warnings: z.array(z.object({ file: z.string(), message: z.string() })),
  errors: z.array(z.object({ file: z.string(), message: z.string() })),
  skipped: z.array(z.object({ path: z.string(), reason: z.string() })),
});
export type ImportReport = z.infer<typeof importReportSchema>;

export const exportResultSchema = z.object({
  filename: z.string(),
  size: z.number().int(),
  pages: z.number().int(),
  files: z.number().int(),
});
export type ExportResult = z.infer<typeof exportResultSchema>;

export const meetingResultSchema = z.object({
  pageId: idSchema,
  /** Length of the recording in seconds. */
  seconds: z.number().int(),
  summarized: z.boolean(),
});
export type MeetingResult = z.infer<typeof meetingResultSchema>;

export const jobSchema = z.object({
  id: idSchema,
  workspaceId: idSchema,
  type: jobType,
  status: jobStatus,
  progress: z.number().int(),
  total: z.number().int(),
  /** Import report, export summary or meeting result, once done. */
  result: z.union([importReportSchema, exportResultSchema, meetingResultSchema]).nullable(),
  error: z.string().nullable(),
  createdAt: isoDate,
  finishedAt: isoDate.nullable(),
});
export type Job = z.infer<typeof jobSchema>;

export const exportPageBody = z.object({ includeSubpages: z.boolean().default(true) });
