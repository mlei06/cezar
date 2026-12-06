import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import {
  managerRecordsSchema, type ManagerNote, type ManagerPlan, type ManagerRecordActor,
  type ManagerRecordCommand, type ManagerRecords,
} from '@open-mercato/cezar-contract';
import { childrenOf } from '../dispatch/engine.ts';
import type { RunRecord } from '../runs/store.ts';
import { FILE_ID } from './plan-file.ts';
import { overlayPlanFiles, planFileRoot, resolvePlanFileOwner, type PlanFileProblem } from './plan-files.ts';
import { LifecycleConflictError, withLifecycleFileLock } from '../worktree-lifecycle/store.ts';
import { atomicWriteJsonSync } from '../workspace/config.ts';

export class ManagerRecordError extends Error {
  constructor(message: string, readonly status: 400 | 403 | 404 | 409) {
    super(message);
  }
}

function includeDispatchedWorkers(tasks: Set<string>, runs: RunRecord[]): void {
  for (const run of runs) {
    if (run.dispatch && tasks.has(run.dispatch.rootRunId)) tasks.add(run.id);
  }
  // Set iteration includes children added during the walk.
  for (const id of tasks) for (const child of childrenOf(runs, id)) tasks.add(child.id);
}

// An older writer strips unknown fields. Its closed status and free-form history action
// survive an unrelated edit, including the client's choice about workers already running.
const withdrawAndFinish = 'withdraw-plan-finish-in-flight';

// A release before draft plans and awaiting-verification steps rejects the whole file on either value. A draft is
// stored as blocked on this exact blocker, so an older cockpit holds it rather than delivering it. An awaiting step is
// stored in progress with a marker an older writer drops, which leaves it in progress as a rollback does.
const draftBlocker = 'Draft plan: not approved by the client yet.';
const awaitingMarker = 'awaitingVerification';

function planForDisk(plan: ManagerPlan): ManagerPlan {
  const steps = plan.steps.map((step) => (step.state === 'awaiting-verification' ? { ...step, state: 'in-progress' as const, [awaitingMarker]: true } : step));
  if (plan.status === 'draft') return { ...plan, steps, status: 'blocked', blocker: draftBlocker };
  if (plan.status !== 'withdrawn') return { ...plan, steps };
  const history = [...plan.history];
  const last = history.at(-1);
  if (last && plan.finishInFlight) history[history.length - 1] = { ...last, action: withdrawAndFinish };
  return { ...plan, steps, status: 'done', history };
}

/** `raw` is the same plan as stored, before the schema dropped the step markers. */
function restorePlan(plan: ManagerPlan, raw: unknown): ManagerPlan {
  const rawSteps = z.object({ steps: z.array(z.object({ [awaitingMarker]: z.literal(true).optional() }).loose()) }).loose().safeParse(raw);
  const steps = plan.steps.map((step, index) => (step.state === 'in-progress' && rawSteps.success && rawSteps.data.steps[index]?.[awaitingMarker]
    ? { ...step, state: 'awaiting-verification' as const } : step));
  if (plan.status === 'blocked' && plan.blocker === draftBlocker) {
    const { blocker: _, ...draft } = plan;
    return { ...draft, steps, status: 'draft' };
  }
  return restoreWithdrawal({ ...plan, steps });
}

function restoreWithdrawal(plan: ManagerPlan): ManagerPlan {
  const last = plan.history.at(-1);
  if (plan.status !== 'done' || !last || (last.action !== 'withdraw-plan' && last.action !== withdrawAndFinish)) return plan;
  return { ...plan, status: 'withdrawn', ...(last.action === withdrawAndFinish ? { finishInFlight: true } : {}),
    history: [...plan.history.slice(0, -1), { ...last, action: 'withdraw-plan' }] };
}

function noteForDisk(note: ManagerNote): ManagerNote {
  const [created, ...changes] = note.history;
  if (!note.requestId || created?.action !== 'create-note') return note;
  return { ...note, history: [{ ...created, detail: note.requestId }, ...changes] };
}

function restoreNoteRequest(note: ManagerNote): ManagerNote {
  const [created, ...changes] = note.history;
  if (created?.action !== 'create-note' || !created.detail) return note;
  const { detail: requestId, ...entry } = created;
  return { ...note, requestId, history: [entry, ...changes] };
}

/** Parse `records.json` as written, restoring what is encoded for older releases. Throws on a file the schema rejects. */
export function recordsFromDisk(raw: unknown): ManagerRecords {
  const data = managerRecordsSchema.parse(raw);
  const rawPlans = (raw as { plans: unknown[] }).plans;
  return { plans: data.plans.map((plan, index) => restorePlan(plan, rawPlans[index])), notes: data.notes.map(restoreNoteRequest) };
}

// Key order differs between a parsed record and a derived one; compare values only.
const canonical = (value: unknown): string => JSON.stringify(value, (_, item: unknown) =>
  item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : item);

/** A task request ID `<plan-id>.<step-id>` names that plan step (spec 2026-12-05, section 4). An optional
 *  `.<suffix>` (`.2`, `.3`) names another task on the same step, since a request ID starts one task only. */
export function planStepOf(requestId: string | undefined): { planId: string; stepId: string } | undefined {
  const [planId, stepId, suffix, ...rest] = requestId?.split('.') ?? [];
  if (planId === undefined || stepId === undefined || rest.length || (suffix !== undefined && !/^[a-z0-9-]{1,40}$/.test(suffix))) return undefined;
  return FILE_ID.test(planId) && FILE_ID.test(stepId) ? { planId, stepId } : undefined;
}

export interface PlanFileSync { problems: PlanFileProblem[]; withdrawn: string[] }

const fileEdit = (planId: string) => `This plan is a file: edit plans/${planId}.md instead.`;

export class ProjectManagerRecords {
  private readonly path: string;
  constructor(private readonly dataDir: string) {
    this.path = join(dataDir, 'manager-records', 'records.json');
  }

  /** The records with the owner's plan and note files applied, read-only. */
  private overlay(data: ManagerRecords): { data: ManagerRecords; problems: PlanFileProblem[]; ownerId?: string } {
    const root = planFileRoot(this.dataDir);
    // Skip the registry read for projects that have never had a plan or note file.
    const used = existsSync(join(this.dataDir, 'plans')) || existsSync(join(this.dataDir, 'notes'))
      || data.plans.some((plan) => plan.file !== undefined) || data.notes.some((note) => note.file !== undefined);
    const ownerId = root && used ? resolvePlanFileOwner(root) : undefined;
    if (!ownerId) return { data, problems: [] };
    return { ...overlayPlanFiles(this.dataDir, ownerId, data), ownerId };
  }

  /** Call inside the records lock: writes the overlay, bumping each changed record with a `file-sync` entry. */
  private syncLocked(): { data: ManagerRecords; problems: PlanFileProblem[]; ownerId?: string } {
    const before = this.read();
    const result = this.overlay(before);
    const { data, ownerId } = result;
    if (!ownerId) return result;
    const at = new Date().toISOString();
    let changed = false;
    const stamp = (after: (ManagerPlan | ManagerNote)[], prior: (ManagerPlan | ManagerNote)[]) => {
      for (const record of after) {
        const old = prior.find((item) => item.id === record.id && item.managerId === record.managerId);
        if (old && canonical(old) === canonical(record)) continue;
        record.revision++;
        // A withdrawal is stored as `done` and recognised by its last action, so it must stay `withdraw-plan`.
        const action = 'status' in record && record.status === 'withdrawn' ? 'withdraw-plan' : 'file-sync';
        record.history.push({ at, actor: { type: 'manager', managerId: ownerId }, action, ...(record.file ? { detail: record.file } : {}) });
        changed = true;
      }
    };
    stamp(data.plans, before.plans);
    stamp(data.notes, before.notes);
    if (changed) this.write(data);
    return result;
  }

  /** Plan and note files that could not be applied, or whose written record has lost its file. */
  planFileProblems(): PlanFileProblem[] {
    return this.overlay(this.read()).problems;
  }

  /** Write the files' state into `records.json`. Missing files are reported, never treated as deletions.
   *  `withdrawn` names every withdrawn file-backed plan, on every sync: any locked sync may have written the
   *  withdrawal, so cancellation is level-triggered. `afterWithdraw` runs for them inside the lock. */
  async syncFiles(afterWithdraw?: (plans: ManagerPlan[]) => Promise<void>): Promise<PlanFileSync> {
    return this.locked(async () => {
      const { data, problems, ownerId } = this.syncLocked();
      const withdrawn = data.plans.filter((plan) => plan.status === 'withdrawn' && plan.file !== undefined && plan.managerId === ownerId);
      if (withdrawn.length) await afterWithdraw?.(withdrawn);
      return { problems, withdrawn: withdrawn.map((plan) => plan.id) };
    });
  }

  /** Cezar's own step marking: a linked task and its settled state. Bypasses the file-edit refusal, which is for
   *  the manager's JSON commands. A closed plan, unknown step or checked (done) step's state is left alone. */
  async linkStep(managerId: string, planId: string, stepId: string, runId: string,
    state: 'in-progress' | 'awaiting-verification' | 'blocked'): Promise<void> {
    await this.locked(async () => {
      const { data } = this.syncLocked();
      const plan = data.plans.find((item) => item.id === planId && item.managerId === managerId);
      const step = plan?.steps.find((item) => item.id === stepId);
      if (!plan || !step || plan.status === 'done' || plan.status === 'withdrawn') return;
      const linked = step.taskIds.includes(runId);
      const link = !linked && step.taskIds.length < 100;
      // A settlement that arrived before the start link wins; a checked step stays done.
      const next = step.state === 'done' || (state === 'in-progress' && linked) ? step.state : state;
      if (!link && next === step.state) return;
      if (link) step.taskIds.push(runId);
      step.state = next;
      plan.revision++;
      plan.history.push({ at: new Date().toISOString(), actor: { type: 'manager', managerId }, action: 'link-task', detail: `${stepId}: ${runId}` });
      this.write(data);
    });
  }

  private async locked<T>(action: () => Promise<T>): Promise<T> {
    try {
      return await withLifecycleFileLock(`${this.path}.lock`, action);
    } catch (error) {
      if (error instanceof LifecycleConflictError) throw new ManagerRecordError('Project records are busy. Retry the change.', 409);
      throw error;
    }
  }

  private read(): ManagerRecords {
    try {
      return recordsFromDisk(JSON.parse(readFileSync(this.path, 'utf8')));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { plans: [], notes: [] };
      throw error;
    }
  }

  /** Rewrite what a previous release cannot parse before it opens this project: withdrawal literals,
   *  draft plans, awaiting-verification steps and file links. */
  async prepareRollback(): Promise<void> {
    await withLifecycleFileLock(`${this.path}.lock`, async () => {
      const synced = this.syncLocked().data;
      const retry = synced.plans.find(plan => plan.connectionRetry);
      if (retry) throw new ManagerRecordError(`Plan ${retry.id} has a scheduled connection retry. Finish or withdraw it before rollback.`, 409);
      const waiting = synced.plans.find(plan => plan.status === 'blocked' && plan.credentialWait);
      if (waiting) throw new ManagerRecordError(
        `Plan ${waiting.id} is waiting for a project credential. Resolve or withdraw it before rolling back this project.`, 409);
      const data: ManagerRecords = {
        plans: synced.plans.filter((plan) => plan.status !== 'draft').map(({ file: _, ...plan }) => ({
          ...plan, steps: plan.steps.map((step) => (step.state === 'awaiting-verification' ? { ...step, state: 'in-progress' as const } : step)),
        })),
        notes: synced.notes.map(({ file: _, ...note }) => note),
      };
      if (data.plans.length || data.notes.length || synced.plans.length) this.write(data);
    });
  }

  private write(data: ManagerRecords): void {
    atomicWriteJsonSync(this.path, { plans: data.plans.map(planForDisk), notes: data.notes.map(noteForDisk) });
  }

  list(managerId?: string): ManagerRecords {
    const data = this.overlay(this.read()).data;
    if (!managerId) return data;
    return {
      plans: data.plans.filter((plan) => plan.managerId === managerId),
      notes: data.notes.filter((note) => note.managerId === managerId),
    };
  }

  withdrawnTasks(managerId: string, runs: RunRecord[] = []): Set<string> {
    const withdrawn = new Set<string>();
    const ongoing = new Set<string>();
    for (const plan of this.list(managerId).plans) {
      if (plan.status === 'done') continue;
      const tasks = plan.status === 'withdrawn' ? withdrawn : ongoing;
      for (const step of plan.steps) for (const id of step.taskIds) tasks.add(id);
    }
    if (!withdrawn.size) return withdrawn;
    includeDispatchedWorkers(ongoing, runs);
    includeDispatchedWorkers(withdrawn, runs);
    for (const id of ongoing) withdrawn.delete(id);
    return withdrawn;
  }

  /** Cancel and recovery both operate on the dispatch tree. A live plan sharing any part keeps it running. */
  withdrawnWorkers(runs: RunRecord[], planId?: string): Set<string> {
    const plans = this.read().plans;
    const withdrawn = plans.filter(plan => plan.status === 'withdrawn' && (!planId || plan.id === planId));
    if (!withdrawn.length) return new Set();
    const byId = new Map(runs.map(run => [run.id, run]));
    const tree = (id: string) => byId.get(id)?.dispatch?.rootRunId ?? id;
    const shared = new Set(plans.filter(plan => plan.status === 'active' || plan.status === 'blocked')
      .flatMap(plan => plan.steps.flatMap(step => step.taskIds.map(tree))));
    const owned = new Set<string>();
    for (const plan of withdrawn) {
      for (const id of plan.steps.flatMap(step => step.taskIds)) {
        if (byId.get(id)?.startedByManager?.id === plan.managerId && !shared.has(tree(id))) owned.add(id);
      }
    }
    includeDispatchedWorkers(owned, runs);
    return owned;
  }

  async withCurrentPlanWait(planId: string, waitId: string, enqueue: () => void): Promise<void> {
    await withLifecycleFileLock(`${this.path}.lock`, async () => {
      const plan = this.read().plans.find(plan => plan.id === planId);
      if ((plan?.status === 'blocked' && plan.credentialWait?.id === waitId)
        || (plan?.status === 'active' && plan.connectionRetry?.id === waitId)) enqueue();
    });
  }

  async apply(
    managerId: string, command: ManagerRecordCommand, actor: ManagerRecordActor, taskExists: (id: string) => boolean,
    afterWrite?: (record: ManagerPlan | ManagerNote) => Promise<void>,
    readCredentialWrite?: (name: string) => Promise<string | null>,
  ): Promise<ManagerPlan | ManagerNote> {
    try {
      return await withLifecycleFileLock(`${this.path}.lock`, async () => {
        const { data, ownerId } = this.syncLocked();
        let previousWrite: string | null = null;
        if (command.action === 'wait-for-credential') {
          if (!readCredentialWrite) throw new ManagerRecordError('Project vault is unavailable', 409);
          previousWrite = await readCredentialWrite(command.name);
        }
        const result = applyRecord(data, managerId, command, actor, taskExists, previousWrite, ownerId);
        this.write(data);
        await afterWrite?.(result);
        return result;
      });
    } catch (error) {
      if (error instanceof LifecycleConflictError) throw new ManagerRecordError('Project records are busy. Retry the change.', 409);
      throw error;
    }
  }
}

function validateSteps(plan: ManagerPlan): void {
  const steps = new Map(plan.steps.map((step) => [step.id, step]));
  if (plan.steps.length > 100 || steps.size !== plan.steps.length) throw new ManagerRecordError('Steps must have unique IDs and a plan may have up to 100 steps', 400);
  const visited = new Set<string>();
  const visiting = new Set<string>();
  const visit = (id: string): void => {
    if (visiting.has(id)) throw new ManagerRecordError('Step dependencies form a cycle', 400);
    if (visited.has(id)) return;
    const step = steps.get(id);
    if (!step) throw new ManagerRecordError(`Unknown dependency: ${id}`, 400);
    visiting.add(id);
    step.dependsOn.forEach(visit);
    visiting.delete(id);
    visited.add(id);
  };
  for (const step of plan.steps) {
    visit(step.id);
    if (step.state === 'done' && (!step.evidence || step.dependsOn.some((id) => steps.get(id)?.state !== 'done'))) {
      throw new ManagerRecordError('Completed steps need evidence and completed dependencies', 409);
    }
  }
}

// Waits, retries and task links are Cezar's; resuming a blocked plan only clears a Cezar wait.
function editsFileFields(command: ManagerRecordCommand, plan: ManagerPlan): boolean {
  if (command.action === 'update-step') return command.state !== undefined || command.evidence !== undefined;
  if (command.action === 'update-plan') {
    const { action: _, id: __, revision: ___, status, ...fields } = command;
    return !(plan.status === 'blocked' && status === 'active' && Object.values(fields).every((value) => value === undefined));
  }
  return command.action === 'complete-plan' || command.action === 'withdraw-plan';
}

function applyRecord(
  data: ManagerRecords,
  managerId: string,
  command: ManagerRecordCommand,
  actor: ManagerRecordActor,
  taskExists: (id: string) => boolean,
  previousWrite: string | null,
  fileOwner?: string,
): ManagerPlan | ManagerNote {
  const links = command.action === 'create-plan' ? command.steps.flatMap((step) => step.taskIds)
    : command.action === 'update-plan' ? command.addSteps?.flatMap((step) => step.taskIds)
    : command.action === 'update-step' ? command.taskIds : undefined;
  if (links?.some((id) => !taskExists(id))) {
    throw new ManagerRecordError('A linked task was not found in this project', 404);
  }
  const at = new Date().toISOString();
  const entry = { at, actor, action: command.action };
  const initial = { id: randomUUID(), managerId, revision: 1, history: [entry] };
  if (command.action === 'create-plan') {
    const { action: _, ...fields } = command;
    const plan: ManagerPlan = { ...initial, ...fields, status: 'active' };
    validateSteps(plan);
    data.plans.push(plan);
    return plan;
  }
  if (command.action === 'create-note') {
    const { action: _, ...fields } = command;
    const prior = fields.requestId && data.notes.find((note) => note.managerId === managerId && note.requestId === fields.requestId);
    if (prior) {
      if (prior.title !== fields.title || prior.body !== fields.body || prior.planId !== fields.planId
        || JSON.stringify(prior.evidence) !== JSON.stringify(fields.evidence)) {
        throw new ManagerRecordError('This request ID was already used for a different note', 409);
      }
      return prior;
    }
    if (fields.planId && !data.plans.some((plan) => plan.id === fields.planId && plan.managerId === managerId)) {
      throw new ManagerRecordError('Plan not found', 404);
    }
    const note: ManagerNote = { ...initial, ...fields };
    data.notes.push(note);
    return note;
  }
  if (command.action === 'acknowledge-note' || command.action === 'resolve-note') {
    const note = data.notes.find((item) => item.id === command.id && item.managerId === managerId);
    if (!note) throw new ManagerRecordError('Note not found', 404);
    const field = command.action === 'acknowledge-note' ? 'acknowledged' : 'resolved';
    if (note[field]) return note;
    if (note.revision !== command.revision) throw new ManagerRecordError('Note changed, reload it before updating', 409);
    note[field] = { at, actor };
    note.history.push({
      ...entry,
      ...(command.action === 'acknowledge-note' && command.ownerRequestMessageId
        ? { detail: `Owner message ${command.ownerRequestMessageId}` } : {}),
    });
    note.revision++;
    return note;
  }
  const plan = data.plans.find((item) => item.id === command.id && item.managerId === managerId);
  if (!plan) throw new ManagerRecordError('Plan not found', 404);
  if (plan.file !== undefined && plan.managerId === fileOwner && editsFileFields(command, plan)) {
    throw new ManagerRecordError(fileEdit(plan.id), 409);
  }
  if (plan.status === 'withdrawn' && command.action === 'withdraw-plan' && plan.history.at(-1)?.detail === command.instruction
    && Boolean(plan.finishInFlight) === command.finishInFlight) return plan;
  if (command.action === 'wait-for-credential' && plan.status === 'blocked' && plan.credentialWait?.name === command.name
    && plan.credentialWait.previousWrite === previousWrite) return plan;
  if (command.action === 'retry-connection' && plan.connectionRetry && plan.status === 'active'
    && ((plan.history.at(-1)?.action === command.action && command.revision === plan.revision - 1)
      || (command.revision === plan.revision && Date.parse(plan.connectionRetry.at) > Date.parse(at)))) return plan;
  if (plan.revision !== command.revision || plan.status === 'done' || plan.status === 'withdrawn') throw new ManagerRecordError('Plan changed or is closed', 409);
  if (command.action === 'update-plan') {
    if (command.objective !== undefined || command.acceptance !== undefined || command.status || command.blocker) delete plan.connectionRetry;
    if (command.objective !== undefined) plan.objective = command.objective;
    if (command.acceptance !== undefined) plan.acceptance = command.acceptance;
    if (command.nextAction !== undefined) plan.nextAction = command.nextAction;
    if (command.status !== undefined) plan.status = command.status;
    if (command.blocker !== undefined) plan.blocker = command.blocker;
    if (plan.status === 'blocked' && !plan.blocker) throw new ManagerRecordError('A blocked plan needs a blocker', 400);
    if (command.status === 'active' || command.blocker !== undefined) delete plan.credentialWait;
    if (plan.status === 'active') delete plan.blocker;
    if (command.decision) {
      if (plan.decisions.length >= 100) throw new ManagerRecordError('Plan decision limit reached', 409);
      plan.decisions.push(command.decision);
    }
    if (command.addSteps) plan.steps.push(...command.addSteps);
  } else if (command.action === 'update-step') {
    const step = plan.steps.find((item) => item.id === command.stepId);
    if (!step) throw new ManagerRecordError('Plan step not found', 404);
    if (command.state !== undefined) step.state = command.state;
    if (command.taskIds !== undefined) step.taskIds = command.taskIds;
    if (command.evidence !== undefined) step.evidence = command.evidence;
  } else if (command.action === 'retry-connection') {
    if (plan.status !== 'active') throw new ManagerRecordError('Schedule a connection retry on an active plan.', 409);
    const attempt = (plan.connectionRetry?.attempt ?? 0) + 1;
    const delay = Math.min(30_000 * 2 ** (attempt - 1), 15 * 60_000);
    plan.connectionRetry = { id: randomUUID(), at: new Date(Date.parse(at) + delay).toISOString(), attempt };
  } else if (command.action === 'wait-for-credential') {
    delete plan.connectionRetry;
    plan.status = 'blocked';
    plan.blocker = `Waiting for a project vault update to ${command.name}`;
    plan.credentialWait = { name: command.name, id: randomUUID(), previousWrite };
  } else if (command.action === 'withdraw-plan') {
    plan.status = 'withdrawn';
    if (command.finishInFlight) plan.finishInFlight = true;
    delete plan.blocker;
  } else {
    if (plan.steps.some((step) => step.state !== 'done')) throw new ManagerRecordError('Complete all plan steps first', 409);
    plan.status = 'done';
    plan.completionEvidence = command.evidence;
    delete plan.blocker;
  }
  if (plan.status === 'withdrawn' || plan.status === 'done') {
    delete plan.credentialWait;
    delete plan.connectionRetry;
  }
  validateSteps(plan);
  plan.history.push({
    ...entry,
    ...(command.action === 'update-plan' && command.decision ? { detail: command.decision } : {}),
    ...(command.action === 'update-step' ? { detail: command.stepId } : {}),
    ...(command.action === 'withdraw-plan' ? { detail: command.instruction } : {}),
    ...(command.action === 'complete-plan' ? { detail: command.evidence } : {}),
  });
  plan.revision++;
  return plan;
}

export function boundedManagerRecords(pointers: readonly string[]) {
  const included: string[] = [];
  let bytes = 0;
  // Reserve space in the existing 3 KiB context allowance for its heading and lookup command.
  for (const pointer of pointers) {
    const size = Buffer.byteLength(pointer) + 1;
    if (bytes + size > 3 * 1024 - 256) continue;
    included.push(pointer);
    bytes += size;
  }
  return { included, omitted: pointers.length - included.length };
}

export function managerRecordPointers(projectId: string, data: ManagerRecords): string[] {
  const plans = data.plans.filter((plan) => plan.status === 'active' || plan.status === 'blocked').map((plan) => ({
    projectId, plan: plan.id, revision: plan.revision, objective: plan.objective.slice(0, 160), status: plan.status,
    nextAction: plan.nextAction?.slice(0, 200), blocker: plan.blocker?.slice(0, 160),
    retryAt: plan.connectionRetry?.at,
    progress: `${plan.steps.filter((step) => step.state === 'done').length}/${plan.steps.length}`,
  }));
  const notes = data.notes.filter((note) => !note.resolved).map((note) => ({
    projectId, note: note.id, revision: note.revision, title: note.title.slice(0, 160),
    acknowledged: Boolean(note.acknowledged),
  }));
  return [...plans, ...notes].map((record) => JSON.stringify(record));
}
