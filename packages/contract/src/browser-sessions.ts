import { z } from 'zod';

export const projectBrowserUrlSchema = z.url({ protocol: /^https?$/ }).max(4096)
  .regex(/^https?:\/\/[^/?#\\@\s]+(?:[/?#]|$)/i, 'Use an HTTP or HTTPS URL without embedded credentials.');

export const projectBrowserCreateSchema = z.object({
  name: z.string().trim().min(1).max(80),
  url: projectBrowserUrlSchema.optional(),
}).strict();

export const projectBrowserNavigateSchema = z.object({ url: projectBrowserUrlSchema }).strict();
export const projectBrowserSessionParamsSchema = z.object({ sessionId: z.uuid() });

export const projectBrowserSessionSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  url: z.string(),
  startedAt: z.string(),
});

export type ProjectBrowserSession = z.infer<typeof projectBrowserSessionSchema>;
