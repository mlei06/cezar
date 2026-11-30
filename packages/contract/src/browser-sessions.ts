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
  controller: z.string().nullable().optional(),
  activeTabId: z.uuid().nullable().optional(),
});

export type ProjectBrowserSession = z.infer<typeof projectBrowserSessionSchema>;

const selector = z.string().min(1).max(1000);
export const projectBrowserActionSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('inspect') }),
  z.strictObject({ kind: z.literal('tabs') }),
  z.strictObject({ kind: z.literal('new-tab'), url: projectBrowserUrlSchema.optional() }),
  z.strictObject({ kind: z.literal('select-tab'), tabId: z.uuid() }),
  z.strictObject({ kind: z.literal('pointer'), x: z.number().min(0).max(1), y: z.number().min(0).max(1), tabId: z.uuid() }),
  z.strictObject({ kind: z.literal('key'), key: z.enum(['Enter', 'Tab', 'Shift+Tab', 'Escape', 'Backspace', 'Delete', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown', 'ControlOrMeta+A']), tabId: z.uuid() }),
  z.strictObject({ kind: z.literal('text'), text: z.string().min(1).max(20_000), tabId: z.uuid() }),
  z.strictObject({ kind: z.literal('click'), selector }),
  z.strictObject({ kind: z.literal('type'), selector, text: z.string().max(20_000) }),
]);
export type ProjectBrowserCreateInput = z.infer<typeof projectBrowserCreateSchema>;
export type ProjectBrowserAction = z.infer<typeof projectBrowserActionSchema>;

export const projectBrowserControlSchema = z.strictObject({ taskId: z.uuid().nullable() });
