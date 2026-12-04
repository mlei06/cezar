import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  managerRecordsSchema, type ManagerNote, type ManagerPlan, type ManagerRecordActor,
  type ManagerRecordCommand, type ManagerRecords,
} from '@open-mercato/cezar-contract';
import { childrenOf } from '../dispatch/engine.ts';
import type { RunRecord } from '../runs/store.ts';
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

function planForDisk(plan: ManagerPlan): ManagerPlan {
  if (plan.status !== 'withdrawn') return plan;
  const history = [...plan.history];
  const last = history.at(-1);
  if (last && plan.finishInFlight) history[history.length - 1] = { ...last, action: withdrawAndFinish };
  return { ...plan, status: 'done', history };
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

export class ProjectManagerRecords {
  private readonly path: string;
  constructor(dataDir: string) {
    this.path = join(dataDir, 'manager-records', 'records.json');
  }

  private read(): ManagerRecords {
    try {
      const data = managerRecordsSchema.parse(JSON.parse(readFileSync(this.path, 'utf8')));
      return { plans: data.plans.map(restoreWithdrawal), notes: data.notes.map(restoreNoteRequest) };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { plans: [], notes: [] };
      throw error;
    }
  }

  /** Rewrite any first-generation withdrawal literals before a previous release opens this project. */
  async prepareRollback(): Promise<void> {
    await withLifecycleFileLock(`${this.path}.lock`, async () => {
      const data = this.read();
      const retry = data.plans.find(plan => plan.connectionRetry);
      if (retry) throw new ManagerRecordError(`Plan ${retry.id} has a scheduled connection retry. Finish or withdraw it before rollback.`, 409);
      const waiting = data.plans.find(plan => plan.status === 'blocked' && plan.credentialWait);
      if (waiting) throw new ManagerRecordError(
        `Plan ${waiting.id} is waiting for a project credential. Resolve or withdraw it before rolling back this project.`, 409);
      if (data.plans.length || data.notes.length) this.write(data);
    });
  }

  private write(data: ManagerRecords): void {
    atomicWriteJsonSync(this.path, { plans: data.plans.map(planForDisk), notes: data.notes.map(noteForDisk) });
  }

  list(managerId?: string): ManagerRecords {
    const data = this.read();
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
        const data = this.read();
        let previousWrite: string | null = null;
        if (command.action === 'wait-for-credential') {
          if (!readCredentialWrite) throw new ManagerRecordError('Project vault is unavailable', 409);
          previousWrite = await readCredentialWrite(command.name);
        }
        const result = applyRecord(data, managerId, command, actor, taskExists, previousWrite);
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

function applyRecord(
  data: ManagerRecords,
  managerId: string,
  command: ManagerRecordCommand,
  actor: ManagerRecordActor,
  taskExists: (id: string) => boolean,
  previousWrite: string | null,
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
