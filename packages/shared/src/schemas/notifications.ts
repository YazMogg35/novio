import { z } from 'zod';
import { idSchema, isoDate } from './common';

export const notificationType = z.enum(['mention', 'share']);

export const notificationSchema = z.object({
  id: idSchema,
  type: notificationType,
  workspaceId: idSchema,
  page: z.object({ id: idSchema, title: z.string(), icon: z.string().nullable() }).nullable(),
  actor: z.object({ id: idSchema, name: z.string() }).nullable(),
  read: z.boolean(),
  createdAt: isoDate,
});
export type Notification = z.infer<typeof notificationSchema>;

export const notificationsResponse = z.object({
  unread: z.number().int(),
  items: z.array(notificationSchema),
});
export type NotificationsResponse = z.infer<typeof notificationsResponse>;

export const notificationsQuery = z.object({ workspaceId: idSchema });
export const markReadBody = z.object({
  workspaceId: idSchema,
  /** Omitted = mark everything as read. */
  ids: z.array(idSchema).max(200).optional(),
});
