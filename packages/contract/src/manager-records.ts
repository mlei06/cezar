import { z } from 'zod';
import { secretNameSchema } from './secrets.ts';

const id = z.string().min(1).max(200);
const title = z.string().trim().min(1).max(300);
const description = z.string().trim().min(1).max(12_000);
const stepState = z.enum(['pending', 'in-progress', 'blocked', 'awaiting-verification', 'done']);
const step = z.object({
  id,
  title,
  dependsOn: z.array(id).max(100).default([]),
  taskIds: z.array(id).max(100).default([]),
  state: stepState.default('pending'),
  evidence: description.optional(),
});

const actor = z.discriminatedUnion('type', [
  z.object({ type: z.literal('owner') }),
  z.object({ type: z.literal('manager'), managerId: id }),
]);
const revision = z.number().int().positive();
const history = z.array(z.object({ at: z.string(), actor, action: z.string(), detail: description.optional() }));
const decisions = z.array(description).max(100);
const planFields = z.object({
  objective: title,
  acceptance: description,
  prerequisites: z.array(description).max(100).default([]),
  decisions: decisions.default([]),
  nextAction: title,
  steps: z.array(step).min(1).max(100),
});
// `file` is the plan or note's markdown path under the data dir; optional so records written before files existed still parse.
// A file that has not been synced yet reads as revision 0; commands still need a written revision.
const record = z.object({ id, managerId: id, revision: z.number().int().nonnegative(), history, file: z.string().min(1).max(300).optional() });
export const managerPlanSchema = record.extend(planFields.shape).extend({
  status: z.enum(['draft', 'active', 'blocked', 'done', 'withdrawn']),
  blocker: title.optional(),
  connectionRetry: z.object({ id: z.uuid(), at: z.iso.datetime(), attempt: z.int().positive() }).optional(),
  credentialWait: z.object({ name: secretNameSchema, id: z.uuid(), previousWrite: z.string().nullable() }).optional(),
  completionEvidence: description.optional(),
  finishInFlight: z.literal(true).optional(),
});
const noteFields = z.object({ requestId: id.optional(), title, body: description, planId: id.optional(), evidence: z.array(description).max(30).default([]) });
export const managerNoteSchema = record.extend(noteFields.shape).extend({
  acknowledged: z.object({ at: z.string(), actor }).optional(),
  resolved: z.object({ at: z.string(), actor }).optional(),
});
export const managerRecordsSchema = z.object({ plans: z.array(managerPlanSchema), notes: z.array(managerNoteSchema) });
export const managerWorkspaceRecordsSchema = z.object({
  projects: z.array(managerRecordsSchema.extend({ projectId: id })),
  /** The Workspace manager's own plans and notes, from its records folder; absent for any other manager. */
  home: managerRecordsSchema.optional(),
});
export const managerRecordCommandSchema = z.discriminatedUnion('action', [
  planFields.extend({ action: z.literal('create-plan') }),
  z.object({
    action: z.literal('update-plan'), id, revision, objective: title.optional(), acceptance: description.optional(), nextAction: title.optional(),
    status: z.enum(['active', 'blocked']).optional(), blocker: title.optional(),
    decision: description.optional(), addSteps: z.array(step).max(100).optional(),
  }),
  z.object({
    action: z.literal('update-step'), id, revision, stepId: id, state: stepState.optional(),
    taskIds: z.array(id).max(100).optional(), evidence: description.optional(),
  }),
  z.object({
    action: z.literal('withdraw-plan'), id, revision, instruction: description,
    finishInFlight: z.boolean({ error: 'Set finishInFlight to true when the client lets running workers finish, or false to stop them.' }),
  }),
  z.object({ action: z.literal('retry-connection'), id, revision }),
  z.object({ action: z.literal('wait-for-credential'), id, revision, name: secretNameSchema }),
  z.object({ action: z.literal('complete-plan'), id, revision, evidence: description }),
  noteFields.extend({ action: z.literal('create-note') }),
  z.object({ action: z.literal('acknowledge-note'), id, revision, ownerRequestMessageId: id.optional() }),
  z.object({ action: z.literal('resolve-note'), id, revision }),
]);
export const managerProjectRecordCommandSchema = z.object({ projectId: id, command: managerRecordCommandSchema });
export type ManagerRecordActor = z.infer<typeof actor>;
export type ManagerPlan = z.infer<typeof managerPlanSchema>;
export type ManagerNote = z.infer<typeof managerNoteSchema>;
export type ManagerRecords = z.infer<typeof managerRecordsSchema>;
export type ManagerRecordCommand = z.infer<typeof managerRecordCommandSchema>;
