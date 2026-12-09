import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { managerNoteSchema, managerPlanSchema, managerRecordCommandSchema, managerRecordsSchema, type ManagerPlan } from '@open-mercato/cezar-contract';
import { z } from 'zod';
import { workspaceConfigPath } from '../paths.ts';
import { defaultWorkspaceConfig } from '../workspace/config.ts';
import { managerRecordsDir, overlayPlanFiles, planFileOwner, resolvePlanFileOwner } from './plan-files.ts';
import { readPlanMode } from './plan-mode.ts';
import { ProjectManagerRecords } from './records.ts';
import { ManagerStore } from './store.ts';

const ownerId = 'shop-manager';
const actor = { type: 'manager', managerId: ownerId } as const;
const previous = process.env.CEZ_HOME;
let home: string;
let root: string;
let dataDir: string;

const plan = (status: string, steps = '- [ ] build: Build the report. Done when: it renders.\n- [ ] publish: Publish it') =>
  `# Weekly sales report\nStatus: ${status}\n\n## Approval\nClient said go.\n\n## Goal and success\nThe client gets a weekly report.\n\n## Prerequisites\n- SALES_TOKEN - verified by a test call\n\n## Steps\n${steps}\n\n## Decisions\n- 2026-12-05: weekly, not daily (client)\n`;
const writePlan = (id: string, text: string) => {
  mkdirSync(join(dataDir, 'plans'), { recursive: true });
  writeFileSync(join(dataDir, 'plans', `${id}.md`), text);
};
const writeNote = (id: string, text: string) => {
  mkdirSync(join(dataDir, 'notes'), { recursive: true });
  writeFileSync(join(dataDir, 'notes', `${id}.md`), text);
};
const recordsOnDisk = () => JSON.parse(readFileSync(join(dataDir, 'manager-records', 'records.json'), 'utf8'));
const apply = (records: ProjectManagerRecords, input: unknown, readWrite?: () => Promise<string | null>) =>
  records.apply(ownerId, managerRecordCommandSchema.parse(input), actor, () => true, undefined, readWrite);

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'cezar-plan-files-home-'));
  root = realpathSync(mkdtempSync(join(tmpdir(), 'cezar-plan-files-root-')));
  dataDir = join(root, '.ai', 'cezar');
  mkdirSync(dataDir, { recursive: true });
  process.env.CEZ_HOME = home;
  writeFileSync(workspaceConfigPath(), JSON.stringify({ ...defaultWorkspaceConfig(),
    projects: [{ id: 'shop', root, name: 'shop', addedAt: '', lastOpenedAt: '', source: 'local' }] }));
  const now = new Date().toISOString();
  new ManagerStore(() => {}).mutate(() => [{ id: ownerId, name: 'Shop', instructions: '', avatar: 0, projects: ['shop'],
    autonomous: true, cronMinutes: 15, jobs: [], createdAt: now, updatedAt: now }]);
});
afterEach(() => {
  if (previous === undefined) delete process.env.CEZ_HOME;
  else process.env.CEZ_HOME = previous;
  rmSync(home, { recursive: true, force: true });
  rmSync(root, { recursive: true, force: true });
});

it('resolves the owner only for an active, autonomous, single-project manager with write access', () => {
  expect(resolvePlanFileOwner(root)).toBe(ownerId);
  expect(resolvePlanFileOwner(join(root, 'elsewhere'))).toBeUndefined();
  new ManagerStore(() => {}).mutate(managers => managers.map(manager => ({ ...manager, inactive: { since: new Date().toISOString() } })));
  expect(resolvePlanFileOwner(root)).toBeUndefined();
  new ManagerStore(() => {}).mutate(managers => managers.map(({ inactive: _, ...manager }) => ({ ...manager, access: 'read' as const })));
  expect(resolvePlanFileOwner(root)).toBeUndefined();
});

it('scopedTerminalOwner and resolvePlanFileOwner accept the main project of a multi-project manager', () => {
  const other = realpathSync(mkdtempSync(join(tmpdir(), 'cezar-plan-files-other-')));
  try {
    writeFileSync(workspaceConfigPath(), JSON.stringify({ ...defaultWorkspaceConfig(), projects: [
      { id: 'shop', root, name: 'shop', addedAt: '', lastOpenedAt: '', source: 'local' },
      { id: 'warehouse', root: other, name: 'warehouse', addedAt: '', lastOpenedAt: '', source: 'local' }] }));
    new ManagerStore(() => {}).mutate(managers => managers.map(manager => ({ ...manager, projects: ['shop', 'warehouse'] })));
    expect(resolvePlanFileOwner(root)).toBe(ownerId);
    expect(resolvePlanFileOwner(other)).toBeUndefined();
    new ManagerStore(() => {}).mutate(managers => managers.map(manager => ({ ...manager, projects: ['warehouse', 'shop'] })));
    expect(resolvePlanFileOwner(root)).toBeUndefined();
    expect(resolvePlanFileOwner(other)).toBe(ownerId);
  } finally { rmSync(other, { recursive: true, force: true }); }
});

it('overlays a new draft file as a draft plan', () => {
  writePlan('weekly-report', plan('draft'));
  const { plans } = new ProjectManagerRecords(dataDir).list(ownerId);
  expect(plans).toHaveLength(1);
  expect(plans[0]).toMatchObject({
    id: 'weekly-report', managerId: ownerId, status: 'draft', revision: 0, file: 'plans/weekly-report.md',
    objective: 'Weekly sales report', acceptance: 'The client gets a weekly report.', nextAction: 'Build the report',
    prerequisites: ['SALES_TOKEN - verified by a test call'], decisions: ['2026-12-05: weekly, not daily (client)'],
  });
  expect(plans[0]?.steps.map(step => [step.id, step.title, step.state])).toEqual([['build', 'Build the report', 'pending'], ['publish', 'Publish it', 'pending']]);
  // list() never writes.
  expect(() => recordsOnDisk()).toThrow();
});

it('approval reads as active and a blocked record stays blocked', async () => {
  writePlan('weekly-report', plan('approved'));
  const records = new ProjectManagerRecords(dataDir);
  expect(records.list().plans[0]?.status).toBe('active');
  await records.syncFiles();
  await apply(records, { action: 'wait-for-credential', id: 'weekly-report', revision: 1, name: 'SALES_TOKEN' }, async () => null);
  expect(records.list().plans[0]).toMatchObject({ status: 'blocked', credentialWait: { name: 'SALES_TOKEN' } });
  writePlan('weekly-report', plan('approved').replace('weekly report.', 'weekly report by Monday.'));
  expect(records.list().plans[0]).toMatchObject({ status: 'blocked', acceptance: 'The client gets a weekly report by Monday.' });
});

it('checked boxes read as done steps', () => {
  writePlan('weekly-report', plan('approved', '- [x] build: Build the report\n- [ ] publish: Publish it'));
  const records = new ProjectManagerRecords(dataDir);
  const [current] = records.list().plans;
  expect(current?.steps[0]).toMatchObject({ state: 'done', evidence: 'Checked in plans/weekly-report.md' });
  expect(current?.nextAction).toBe('Publish it');
  writePlan('weekly-report', plan('approved', '- [x] build: Build the report\n- [X] publish: Publish it'));
  expect(records.list().plans[0]?.nextAction).toBe('Verify delivery');
});

it('done and withdrawn map to the record statuses', () => {
  writePlan('finished', plan('done', '- [x] build: Build the report'));
  writePlan('dropped', plan('withdrawn').replace('Status: withdrawn', 'Status: withdrawn\nFinish running work: yes'));
  const plans = new ProjectManagerRecords(dataDir).list().plans;
  expect(plans.find(item => item.id === 'finished')?.status).toBe('done');
  expect(plans.find(item => item.id === 'dropped')).toMatchObject({ status: 'withdrawn', finishInFlight: true });
});

it.each([false, true])('a synced withdrawal reads back as withdrawn and does not churn (finish in flight %s)', async finish => {
  writePlan('dropped', plan('withdrawn').replace('Status: withdrawn', `Status: withdrawn\nFinish running work: ${finish ? 'yes' : 'no'}`));
  const records = new ProjectManagerRecords(dataDir);
  await records.syncFiles();
  await records.syncFiles();
  rmSync(join(dataDir, 'plans'), { recursive: true });
  const [read] = records.list().plans;
  expect(read).toMatchObject({ status: 'withdrawn', revision: 1 });
  expect(read?.finishInFlight).toBe(finish || undefined);
});

it('syncFiles reports every withdrawn file plan on each sync, inside the lock', async () => {
  writePlan('dropped', plan('approved'));
  const records = new ProjectManagerRecords(dataDir);
  expect((await records.syncFiles()).withdrawn).toEqual([]);
  writePlan('dropped', plan('withdrawn').replace('Status: withdrawn', 'Status: withdrawn\nFinish running work: yes'));
  const seen: unknown[] = [];
  expect(await records.syncFiles(async plans => { seen.push(...plans.map(item => [item.id, item.finishInFlight])); }))
    .toEqual({ problems: [], withdrawn: ['dropped'] });
  expect(seen).toEqual([['dropped', true]]);
  // Level-triggered: a sync elsewhere may have stored the withdrawal without cancelling.
  expect((await records.syncFiles()).withdrawn).toEqual(['dropped']);
});

it('linkStep links a run and marks the step on a file-backed plan, never past a checked box', async () => {
  writePlan('a', plan('approved'));
  const records = new ProjectManagerRecords(dataDir);
  await records.linkStep(ownerId, 'a', 'build', 'run-1', 'in-progress');
  expect(recordsOnDisk().plans[0].steps[0]).toMatchObject({ taskIds: ['run-1'], state: 'in-progress' });
  await records.linkStep(ownerId, 'a', 'build', 'run-1', 'awaiting-verification');
  expect(records.list().plans[0]).toMatchObject({ revision: 3, steps: [{ taskIds: ['run-1'], state: 'awaiting-verification' }, {}] });
  writePlan('a', plan('approved', '- [x] build: Build the report\n- [ ] publish: Publish it'));
  await records.linkStep(ownerId, 'a', 'build', 'run-1', 'blocked');
  expect(recordsOnDisk().plans[0].steps[0]).toMatchObject({ taskIds: ['run-1'], state: 'done' });
  // A settlement that beat the start link keeps its state.
  await records.linkStep(ownerId, 'a', 'publish', 'run-2', 'awaiting-verification');
  await records.linkStep(ownerId, 'a', 'publish', 'run-2', 'in-progress');
  expect(records.list().plans[0]?.steps[1]).toMatchObject({ taskIds: ['run-2'], state: 'awaiting-verification' });
  await records.linkStep(ownerId, 'a', 'missing', 'run-1', 'blocked');
  await records.linkStep('someone-else', 'a', 'publish', 'run-1', 'blocked');
  expect(records.list().plans[0]?.steps[1]).toMatchObject({ taskIds: ['run-2'], state: 'awaiting-verification' });
});

it('syncFiles writes overlaid plans with a file-sync history entry', async () => {
  writePlan('weekly-report', plan('draft'));
  const records = new ProjectManagerRecords(dataDir);
  expect((await records.syncFiles()).problems).toEqual([]);
  const [written] = records.list().plans;
  expect(written).toMatchObject({ id: 'weekly-report', revision: 1, status: 'draft', file: 'plans/weekly-report.md' });
  expect(written?.history.map(entry => entry.action)).toEqual(['file-sync']);
  await records.syncFiles();
  expect(recordsOnDisk().plans[0].revision).toBe(1);
  writePlan('weekly-report', plan('approved'));
  await records.syncFiles();
  expect(recordsOnDisk().plans[0]).toMatchObject({ revision: 2, status: 'active' });
});

it('the file wins on shown fields', async () => {
  writePlan('a', plan('approved'));
  const records = new ProjectManagerRecords(dataDir);
  await records.syncFiles();
  await expect(apply(records, { action: 'update-plan', id: 'a', revision: 1, objective: 'Something else' }))
    .rejects.toMatchObject({ status: 409, message: expect.stringContaining('edit plans/a.md') });
  await expect(apply(records, { action: 'update-step', id: 'a', revision: 1, stepId: 'build', state: 'done', evidence: 'Done' }))
    .rejects.toMatchObject({ status: 409, message: expect.stringContaining('edit plans/a.md') });
  await expect(apply(records, { action: 'complete-plan', id: 'a', revision: 1, evidence: 'Done' })).rejects.toMatchObject({ status: 409 });
  await expect(apply(records, { action: 'withdraw-plan', id: 'a', revision: 1, instruction: 'Stop', finishInFlight: false })).rejects.toMatchObject({ status: 409 });
  const linked = await apply(records, { action: 'update-step', id: 'a', revision: 1, stepId: 'build', taskIds: ['task-1'] });
  expect(linked).toMatchObject({ revision: 2 });
  const waiting = await apply(records, { action: 'wait-for-credential', id: 'a', revision: 2, name: 'SALES_TOKEN' }, async () => null);
  expect(waiting).toMatchObject({ status: 'blocked', revision: 3 });
  expect(records.list().plans[0]?.steps[0]?.taskIds).toEqual(['task-1']);
  await expect(apply(records, { action: 'update-plan', id: 'a', revision: 3, status: 'active', nextAction: 'Go' })).rejects.toMatchObject({ status: 409 });
  // Resuming only clears Cezar's wait; the file already says approved.
  expect(await apply(records, { action: 'update-plan', id: 'a', revision: 3, status: 'active' })).toMatchObject({ status: 'active', revision: 4 });
  expect(records.list().plans[0]?.credentialWait).toBeUndefined();
});

it('JSON-only plans keep their commands, including awaiting-verification', async () => {
  const records = new ProjectManagerRecords(dataDir);
  const created = await apply(records, { action: 'create-plan', objective: 'Legacy', acceptance: 'Works', nextAction: 'Build',
    steps: [{ id: 'build', title: 'Build' }] });
  expect(created).toMatchObject({ status: 'active', revision: 1 });
  expect(await apply(records, { action: 'update-step', id: created.id, revision: 1, stepId: 'build', state: 'awaiting-verification' }))
    .toMatchObject({ revision: 2 });
});

it('note files become notes and keep read receipts', async () => {
  writePlan('weekly-report', plan('approved'));
  writeNote('token-expired', '# The sales token expired\nPlan: weekly-report\n\nPlease rotate SALES_TOKEN.\n');
  const records = new ProjectManagerRecords(dataDir);
  expect(records.list().notes[0]).toMatchObject({ id: 'token-expired', title: 'The sales token expired', planId: 'weekly-report',
    body: 'Please rotate SALES_TOKEN.', file: 'notes/token-expired.md', revision: 0 });
  await records.syncFiles();
  await records.apply(ownerId, managerRecordCommandSchema.parse({ action: 'acknowledge-note', id: 'token-expired', revision: 1 }),
    { type: 'owner' }, () => true);
  writeNote('token-expired', '# The sales token expired\n\nPlease rotate SALES_TOKEN today.\n');
  const [note] = records.list().notes;
  expect(note).toMatchObject({ body: 'Please rotate SALES_TOKEN today.', acknowledged: { actor: { type: 'owner' } } });
  expect(note?.planId).toBeUndefined();
});

it('a malformed file keeps the last good record and is reported', async () => {
  writePlan('weekly-report', plan('approved'));
  const records = new ProjectManagerRecords(dataDir);
  await records.syncFiles();
  writePlan('weekly-report', plan('approved').replace('Status: approved\n', ''));
  writePlan('fresh', plan('shipped'));
  expect(records.list().plans.map(item => [item.id, item.status])).toEqual([['weekly-report', 'active']]);
  const problems = records.planFileProblems();
  expect(problems).toEqual(expect.arrayContaining([
    { file: 'plans/weekly-report.md', error: expect.stringContaining('Status:') },
    { file: 'plans/fresh.md', error: expect.stringContaining('unknown status') },
  ]));
  expect((await records.syncFiles()).problems).toHaveLength(2);
  expect(recordsOnDisk().plans).toHaveLength(1);
  expect(recordsOnDisk().plans[0].revision).toBe(1);
});

it('a deleted file keeps its written record and is reported missing', async () => {
  writePlan('weekly-report', plan('approved'));
  const records = new ProjectManagerRecords(dataDir);
  await records.syncFiles();
  unlinkSync(join(dataDir, 'plans', 'weekly-report.md'));
  expect(records.list().plans[0]).toMatchObject({ id: 'weekly-report', status: 'active' });
  expect(records.planFileProblems()).toEqual([{ file: 'plans/weekly-report.md', error: expect.stringContaining('missing') }]);
  expect((await records.syncFiles()).problems).toHaveLength(1);
  expect(recordsOnDisk().plans[0]).toMatchObject({ status: 'active', revision: 1 });
});

it('a deleted closed plan or resolved note is not reported missing', async () => {
  writePlan('weekly-report', plan('done', '- [x] build: Build the report.\n- [x] publish: Publish it'));
  writePlan('old-idea', plan('withdrawn'));
  writeNote('hello', '# Hello\n\nA note.\n');
  writeNote('open-one', '# Still open\n\nA note.\n');
  const records = new ProjectManagerRecords(dataDir);
  await records.syncFiles();
  const note = records.list().notes.find((item) => item.id === 'hello')!;
  await apply(records, { action: 'resolve-note', id: 'hello', revision: note.revision });
  for (const file of ['plans/weekly-report.md', 'plans/old-idea.md', 'notes/hello.md', 'notes/open-one.md']) unlinkSync(join(dataDir, file));
  expect(records.planFileProblems()).toEqual([{ file: 'notes/open-one.md', error: expect.stringContaining('missing') }]);
});

it('two concurrent syncFiles write one record', async () => {
  writePlan('weekly-report', plan('approved'));
  writeNote('hello', '# Hello\n\nA note.\n');
  await Promise.all([new ProjectManagerRecords(dataDir).syncFiles(), new ProjectManagerRecords(dataDir).syncFiles()]);
  const disk = recordsOnDisk();
  expect(disk.plans.map((item: ManagerPlan) => [item.id, item.revision, item.history.length])).toEqual([['weekly-report', 1, 1]]);
  expect(disk.notes.map((item: ManagerPlan) => [item.id, item.revision])).toEqual([['hello', 1]]);
});

it('rollback leaves records the previous schema parses', async () => {
  writePlan('weekly-report', plan('approved'));
  writePlan('idea', plan('draft'));
  writeNote('hello', '# Hello\n\nA note.\n');
  const records = new ProjectManagerRecords(dataDir);
  await records.syncFiles();
  // A settled task marks its step awaiting verification in the record only.
  const disk = recordsOnDisk();
  disk.plans.find((item: ManagerPlan) => item.id === 'weekly-report').steps[0].state = 'awaiting-verification';
  writeFileSync(join(dataDir, 'manager-records', 'records.json'), JSON.stringify(disk));
  await records.prepareRollback();
  const after = recordsOnDisk();
  expect(after.plans.map((item: ManagerPlan) => item.id)).toEqual(['weekly-report']);
  expect(after.plans[0].steps[0].state).toBe('in-progress');
  const raw = JSON.stringify(after);
  expect(raw).not.toContain('"file"');
  expect(raw).not.toContain('awaiting-verification');
  expect(raw).not.toContain('"draft"');
  expect(managerRecordsSchema.parse(after).notes).toHaveLength(1);
});

it('records.json stays readable by the previous release, and drafts and awaiting checks survive a round trip', async () => {
  writePlan('weekly-report', plan('approved'));
  writePlan('idea', plan('draft'));
  const records = new ProjectManagerRecords(dataDir);
  await records.syncFiles();
  await records.linkStep(ownerId, 'weekly-report', 'build', 'run-1', 'awaiting-verification');
  // The schema before draft plans and awaiting-verification steps (the release before 32b37b5d).
  const step = managerPlanSchema.shape.steps.element.extend({ state: z.enum(['pending', 'in-progress', 'blocked', 'done']).default('pending') });
  const previousSchema = z.object({
    plans: z.array(managerPlanSchema.extend({ revision: z.number().int().positive(), status: z.enum(['active', 'blocked', 'done', 'withdrawn']), steps: z.array(step).min(1).max(100) })),
    notes: z.array(managerNoteSchema.extend({ revision: z.number().int().positive() })),
  });
  const old = previousSchema.parse(recordsOnDisk());
  // An older cockpit holds a draft as blocked rather than delivering it.
  expect(old.plans.map((item) => [item.id, item.status, item.steps[0]?.state])).toEqual([['idea', 'blocked', 'pending'], ['weekly-report', 'active', 'in-progress']]);
  for (const id of ['weekly-report', 'idea']) unlinkSync(join(dataDir, 'plans', `${id}.md`));
  const stored = new ProjectManagerRecords(dataDir).list().plans;
  expect(stored.map((item) => [item.id, item.status, item.steps[0]?.state])).toEqual([['idea', 'draft', 'pending'], ['weekly-report', 'active', 'awaiting-verification']]);
  expect(stored[0]?.blocker).toBeUndefined();
  expect(readPlanMode(dataDir, ownerId).approved).toEqual(['weekly-report']);
});

it('overlayPlanFiles leaves other managers and the input untouched', () => {
  writePlan('weekly-report', plan('approved'));
  const data = { plans: [], notes: [] };
  const { data: overlaid, problems } = overlayPlanFiles(dataDir, ownerId, data);
  expect(problems).toEqual([]);
  expect(overlaid.plans).toHaveLength(1);
  expect(data.plans).toHaveLength(0);
});

it('managerRecordsDir: the Workspace manager keeps its plan files under its own state, any other manager in its project', () => {
  expect(managerRecordsDir({ id: 'ws', workspace: true }, dataDir)).toBe(join(home, 'managers', 'ws', 'records'));
  expect(managerRecordsDir({ id: ownerId }, dataDir)).toBe(dataDir);
});

it('the Workspace manager owns the plan files in its records folder, which the records and hook mode readers see', () => {
  const now = new Date().toISOString();
  new ManagerStore(() => {}).mutate((managers) => [...managers, { id: 'ws', name: 'Workspace', instructions: '', avatar: 1, projects: 'all',
    workspace: true, autonomous: true, cronMinutes: 15, jobs: [], createdAt: now, updatedAt: now }]);
  const workspaceDir = managerRecordsDir({ id: 'ws', workspace: true })!;
  mkdirSync(join(workspaceDir, 'plans'), { recursive: true });
  writeFileSync(join(workspaceDir, 'plans', 'onboard.md'), plan('approved'));
  expect(planFileOwner(workspaceDir)).toBe('ws');
  expect(planFileOwner(dataDir)).toBe(ownerId);
  // A project manager's own id in the managers folder is not a records owner.
  expect(planFileOwner(join(home, 'managers', ownerId, 'records'))).toBeUndefined();
  expect(new ProjectManagerRecords(workspaceDir).list('ws').plans).toMatchObject([{ id: 'onboard', file: 'plans/onboard.md', managerId: 'ws', status: 'active' }]);
  expect(readPlanMode(workspaceDir, 'ws')).toMatchObject({ approved: ['onboard'], jsonOnly: [] });
});
