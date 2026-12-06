// Overlay the manager's plan and note files (spec 2026-12-05, section 4) on its JSON records.
// The file is authoritative for what it shows; the record keeps Cezar-only state.
import { readdirSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import {
  managerAccessOf, managerNoteSchema, managerPlanSchema,
  type ManagerNote, type ManagerPlan, type ManagerRecords,
} from '@open-mercato/cezar-contract';
import { readWorkspaceConfigSync } from '../workspace/config.ts';
import { parseNoteFile, parsePlanFile, type ParsedNoteFile, type ParsedPlanFile } from './plan-file.ts';
import { ManagerStore } from './store.ts';

export interface PlanFileProblem { file: string; error: string }

const MISSING = 'the file is missing; its last written record stays until the file is restored';

/** The project root of a `<root>/.ai/cezar` data dir; other layouts have no plan files. */
export function planFileRoot(dataDir: string): string | undefined {
  return basename(dataDir) === 'cezar' && basename(dirname(dataDir)) === '.ai' ? dirname(dirname(dataDir)) : undefined;
}

/** `scopedTerminalOwner`'s eligibility rule without the live-owner check, read synchronously. */
export function resolvePlanFileOwner(root: string): string | undefined {
  let real: string;
  try { real = realpathSync(root); } catch { return; }
  const projects = readWorkspaceConfigSync()?.projects.filter((project) => project.root === real) ?? [];
  const project = projects.length === 1 ? projects[0] : undefined;
  if (!project) return;
  // A no-op warning keeps this read free of side effects; `list()` calls it.
  const managers = new ManagerStore(() => {}).list()
    .filter((manager) => manager.projects !== 'all' && manager.projects.length === 1 && manager.projects[0] === project.id);
  const manager = managers.length === 1 ? managers[0] : undefined;
  if (!manager || manager.inactive || !manager.autonomous || managerAccessOf(manager, project.id) !== 'write') return;
  return manager.id;
}

// Only regular files directly in the folder: a symlink or subfolder is never followed.
function markdownFiles(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith('.md')).map((entry) => entry.name).sort();
  } catch {
    return [];
  }
}

function planFromFile(parsed: ParsedPlanFile, existing: ManagerPlan | undefined, ownerId: string): ManagerPlan {
  const file = `plans/${parsed.id}.md`;
  const prior = new Map((existing?.steps ?? []).map((step) => [step.id, step]));
  const steps = parsed.steps.map(({ id, title, checked }): ManagerPlan['steps'][number] => {
    const before = prior.get(id);
    const taskIds = before?.taskIds ?? [];
    if (checked) {
      return { id, title, dependsOn: [], taskIds, state: 'done', evidence: before?.state === 'done' && before.evidence ? before.evidence : `Checked in ${file}` };
    }
    // An unchecked box reopens a done step; Cezar's own states (awaiting-verification) stay.
    if (!before || before.state === 'done') return { id, title, dependsOn: [], taskIds, state: 'pending' };
    return { id, title, dependsOn: [], taskIds, state: before.state, ...(before.evidence ? { evidence: before.evidence } : {}) };
  });
  const status: ManagerPlan['status'] = parsed.status === 'approved'
    ? (existing?.status === 'blocked' ? 'blocked' : 'active')
    : parsed.status;
  const plan: ManagerPlan = {
    ...(existing ?? { id: parsed.id, managerId: ownerId, revision: 0, history: [] }),
    file, status, objective: parsed.title, acceptance: parsed.goal, prerequisites: parsed.prerequisites,
    decisions: parsed.decisions, steps, nextAction: steps.find((step) => step.state !== 'done')?.title ?? 'Verify delivery',
  };
  if (status !== 'blocked') { delete plan.blocker; delete plan.credentialWait; }
  if (status !== 'active') delete plan.connectionRetry;
  if (status === 'withdrawn' && parsed.finishInFlight) plan.finishInFlight = true;
  else delete plan.finishInFlight;
  if (status === 'done') plan.completionEvidence ??= `Marked done in ${file}`;
  else delete plan.completionEvidence;
  return plan;
}

function noteFromFile(parsed: ParsedNoteFile, existing: ManagerNote | undefined, ownerId: string): ManagerNote {
  const note: ManagerNote = {
    ...(existing ?? { id: parsed.id, managerId: ownerId, revision: 0, history: [], evidence: [] }),
    file: `notes/${parsed.id}.md`, title: parsed.title, body: parsed.body,
  };
  if (parsed.planId) note.planId = parsed.planId;
  else delete note.planId;
  return note;
}

function overlayFolder<T extends ManagerPlan | ManagerNote>(
  dataDir: string, folder: 'plans' | 'notes', records: T[], ownerId: string, problems: PlanFileProblem[],
  derive: (text: string, name: string, existing: T | undefined) => T | { error: string },
): void {
  const present = new Set<string>();
  for (const name of markdownFiles(join(dataDir, folder))) {
    const file = `${folder}/${name}`;
    const id = name.slice(0, -3);
    present.add(id);
    let text: string;
    try { text = readFileSync(join(dataDir, folder, name), 'utf8'); }
    catch (error) { problems.push({ file, error: `the file could not be read (${(error as NodeJS.ErrnoException).code ?? 'error'})` }); continue; }
    const index = records.findIndex((record) => record.id === id);
    const existing = index >= 0 ? records[index] : undefined;
    if (existing && existing.managerId !== ownerId) {
      problems.push({ file, error: 'another manager already has a record with this ID' });
      continue;
    }
    const result = derive(text, name, existing);
    if ('error' in result) { problems.push({ file, error: result.error }); continue; }
    if (index >= 0) records[index] = result;
    else records.push(result);
  }
  // The stored `file` value is only a flag: the path is always derived from the ID.
  // A closed plan or resolved note needs nothing more from its file, so deleting it is not a problem.
  const closed = (record: T) => ('status' in record ? record.status === 'done' || record.status === 'withdrawn' : !!record.resolved);
  for (const record of records) {
    if (record.managerId === ownerId && record.file !== undefined && !present.has(record.id) && !closed(record)) {
      problems.push({ file: `${folder}/${record.id}.md`, error: MISSING });
    }
  }
}

// The derived record must still be one the records schema accepts, or the last good one stays.
function checked<T>(schema: { safeParse(value: unknown): { success: boolean; error?: { issues: { message: string }[] } } }, record: T & { revision: number }): T | { error: string } {
  const result = schema.safeParse({ ...record, revision: Math.max(1, record.revision) });
  return result.success ? record : { error: result.error?.issues[0]?.message ?? 'the file does not fit a record' };
}

/** Records with the owner's plan and note files applied. Reads files, writes nothing, never mutates `data`. */
export function overlayPlanFiles(dataDir: string, ownerId: string, data: ManagerRecords): { data: ManagerRecords; problems: PlanFileProblem[] } {
  const out = structuredClone(data);
  const problems: PlanFileProblem[] = [];
  overlayFolder(dataDir, 'plans', out.plans, ownerId, problems, (text, name, existing) => {
    const parsed = parsePlanFile(text, name);
    return 'error' in parsed ? parsed : checked(managerPlanSchema, planFromFile(parsed, existing, ownerId));
  });
  overlayFolder(dataDir, 'notes', out.notes, ownerId, problems, (text, name, existing) => {
    const parsed = parseNoteFile(text, name);
    return 'error' in parsed ? parsed : checked(managerNoteSchema, noteFromFile(parsed, existing, ownerId));
  });
  return { data: out, problems };
}
