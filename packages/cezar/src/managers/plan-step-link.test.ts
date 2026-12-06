import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { managerRecordCommandSchema, type ManagerPlan } from '@open-mercato/cezar-contract';
import type { AgentRunner, AgentSession, RunnerId } from '../core/agent-runner.ts';
import { workspaceConfigPath } from '../paths.ts';
import type { RunRecord } from '../runs/store.ts';
import { defaultWorkspaceConfig } from '../workspace/config.ts';
import { ManagerEngine } from './engine.ts';
import { planStepOf, ProjectManagerRecords } from './records.ts';
import type { ManagerProjectSource } from './snapshot.ts';
import { ManagerStore } from './store.ts';

const previous = process.env.CEZ_HOME;
let home: string;
let root: string;
let dataDir: string;
let runs: RunRecord[];
let requests: Array<{ path: string; body?: { task?: string } }>;
let engines: ManagerEngine[];
let nextRun: string;

// A turn that ends at once: follow-up turns after a settlement need a runner, not a model.
const runner = {
  backend: 'claude',
  startSession: () => ({ result: Promise.resolve({ text: '', toolCalls: [], tokensUsed: 0 }), sendMessage: () => false,
    end: () => undefined, interrupt: () => undefined, open: true }) as unknown as AgentSession,
  run: () => { throw new Error('unused'); },
  interrupt: async () => undefined,
} as unknown as AgentRunner;

const later = (seconds: number) => new Date(Date.now() + seconds * 1000).toISOString();
const plan = (status: string, extra = '') =>
  `# Weekly report\nStatus: ${status}\n${extra}\n## Goal and success\nThe client gets a report.\n\n## Steps\n- [ ] s1: Build it\n- [ ] s2: Ship it\n`;
const writePlan = (id: string, text: string) => {
  mkdirSync(join(dataDir, 'plans'), { recursive: true });
  writeFileSync(join(dataDir, 'plans', `${id}.md`), text);
};
const stepOf = (stepId: string, planId = 'a') => new ProjectManagerRecords(dataDir).list().plans
  .find((item) => item.id === planId)?.steps.find((step) => step.id === stepId);
const onDisk = (): ManagerPlan[] => JSON.parse(readFileSync(join(dataDir, 'manager-records', 'records.json'), 'utf8')).plans;

const makeEngine = () => {
  const source: ManagerProjectSource = { id: 'alpha', name: 'alpha', root, available: true, runs: () => runs, automationFailures: () => [] };
  const engine = new ManagerEngine({
    store: new ManagerStore(() => undefined),
    emit: () => undefined,
    projects: async () => [source],
    github: { list: async () => ({ available: true, issues: [], prs: [] }), refStatus: async () => ({ available: true, prs: {}, issues: {}, recheckAfterMs: null }) },
    defaultRunner: async (): Promise<RunnerId> => 'claude',
    accountError: async () => null,
    costVisible: () => true,
    runnerFor: () => runner,
    retryDelayMs: 0,
    request: async (path, init) => {
      requests.push({ path, ...(typeof init?.body === 'string' ? { body: JSON.parse(init.body) } : {}) });
      if (path.startsWith('/api/v1/models?')) return Response.json({ models: [] });
      if (path.endsWith('/runs')) return Response.json({ id: nextRun }, { status: 201 });
      if (path.endsWith('/cancel')) return Response.json({ cancelled: true });
      return Response.json({ ok: true });
    },
  });
  engines.push(engine);
  return engine;
};

const lead = async (engine: ManagerEngine) => {
  const created = await engine.create({ instructions: 'Lead', projects: ['alpha'], autonomous: true, cronMinutes: 0 });
  if ('error' in created) throw new Error(created.error);
  return created.id;
};

const worker = (id: string, over: Partial<RunRecord> = {}): RunRecord => ({
  id: 'new-run', title: 'Build it', status: 'running', workflow: 'quick-task', createdAt: later(0), steps: [], tokensUsed: 0,
  startedByManager: { id, name: 'Lead', requestId: 'a.s1' }, ...over,
}) as RunRecord;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'cezar-step-link-home-'));
  root = realpathSync(mkdtempSync(join(tmpdir(), 'cezar-step-link-root-')));
  dataDir = join(root, '.ai', 'cezar');
  mkdirSync(dataDir, { recursive: true });
  process.env.CEZ_HOME = home;
  writeFileSync(workspaceConfigPath(), JSON.stringify({ ...defaultWorkspaceConfig(),
    projects: [{ id: 'alpha', root, name: 'alpha', addedAt: '', lastOpenedAt: '', source: 'local' }] }));
  runs = [];
  requests = [];
  engines = [];
  nextRun = 'new-run';
});
afterEach(async () => {
  await Promise.all(engines.map((engine) => engine.shutdown()));
  if (previous === undefined) delete process.env.CEZ_HOME;
  else process.env.CEZ_HOME = previous;
  rmSync(home, { recursive: true, force: true });
  rmSync(root, { recursive: true, force: true });
});

it('a request ID names a plan step', () => {
  expect(planStepOf('crit-search.build-report')).toEqual({ planId: 'crit-search', stepId: 'build-report' });
  expect(planStepOf('monthly-summary')).toBeUndefined();
  expect(planStepOf('6f1c2d3e-4b5a-4c7d-8e9f-0a1b2c3d4e5f')).toBeUndefined();
  expect(planStepOf(undefined)).toBeUndefined();
  expect(planStepOf('a.b.c')).toEqual({ planId: 'a', stepId: 'b' });
  expect(planStepOf('crit-search.build-report.2')).toEqual({ planId: 'crit-search', stepId: 'build-report' });
  expect(planStepOf('a.b.c.d')).toBeUndefined();
  expect(planStepOf('a.b.')).toBeUndefined();
  expect(planStepOf('a.b.Retry')).toBeUndefined();
  expect(planStepOf(`a.b.${'x'.repeat(41)}`)).toBeUndefined();
  expect(planStepOf('Plan.step')).toBeUndefined();
  expect(planStepOf('plan.')).toBeUndefined();
});

it('a numbered request ID starts a second task on the same step', async () => {
  writePlan('a', plan('approved'));
  const engine = makeEngine();
  const id = await lead(engine);
  nextRun = 'first-run';
  expect(await engine.createTask(id, { projectId: 'alpha', requestId: 'a.s1', task: 'Build the report' })).toMatchObject({ runId: 'first-run' });
  nextRun = 'second-run';
  expect(await engine.createTask(id, { projectId: 'alpha', requestId: 'a.s1.2', task: 'Build the report again' })).toMatchObject({ runId: 'second-run' });
  expect(stepOf('s1')).toMatchObject({ taskIds: ['first-run', 'second-run'], state: 'in-progress' });
});

it('starting a task links it to the step', async () => {
  writePlan('a', plan('approved'));
  const engine = makeEngine();
  const id = await lead(engine);
  expect(await engine.createTask(id, { projectId: 'alpha', requestId: 'a.s1', task: 'Build the report' })).toMatchObject({ runId: 'new-run' });
  expect(stepOf('s1')).toMatchObject({ taskIds: ['new-run'], state: 'in-progress' });
  expect(stepOf('s2')).toMatchObject({ taskIds: [], state: 'pending' });
  expect(onDisk()[0]?.history.at(-1)).toMatchObject({ action: 'link-task', detail: 's1: new-run' });
});

it('the worker brief carries the plan path', async () => {
  writePlan('a', plan('approved'));
  const engine = makeEngine();
  const id = await lead(engine);
  await engine.createTask(id, { projectId: 'alpha', requestId: 'a.s1', task: 'Build the report' });
  const task = requests.find((call) => call.path.endsWith('/runs'))?.body?.task;
  expect(task?.startsWith('Build the report')).toBe(true);
  expect(task?.endsWith(`Plan: \`${join(dataDir, 'plans', 'a.md')}\`. Your step is \`s1\`. Read the plan first.`)).toBe(true);
});

it('a plain request ID gets no plan line and links nothing', async () => {
  writePlan('a', plan('approved'));
  const engine = makeEngine();
  const id = await lead(engine);
  await engine.createTask(id, { projectId: 'alpha', requestId: 'monthly-summary', task: 'Build the report' });
  expect(requests.find((call) => call.path.endsWith('/runs'))?.body?.task).toBe('Build the report');
  expect(stepOf('s1')).toMatchObject({ taskIds: [], state: 'pending' });
});

it('a retried request ID does not link twice', async () => {
  writePlan('a', plan('approved'));
  const engine = makeEngine();
  const id = await lead(engine);
  const input = { projectId: 'alpha', requestId: 'a.s1', task: 'Build the report' };
  await engine.createTask(id, input);
  const revision = onDisk()[0]?.revision;
  expect(await engine.createTask(id, input)).toMatchObject({ runId: 'new-run' });
  expect(stepOf('s1')?.taskIds).toEqual(['new-run']);
  expect(onDisk()[0]?.revision).toBe(revision);
  expect(requests.filter((call) => call.path.endsWith('/runs'))).toHaveLength(1);
});

it.each([
  ['done', 'awaiting-verification', { status: 'done' }],
  ['review', 'awaiting-verification', { status: 'review' }],
  ['failed', 'blocked', { status: 'failed', error: 'Tests failed' }],
  ['cancelled', 'blocked', { status: 'cancelled' }],
] as const)('a %s settlement moves the step to %s, never done', async (_, state, over) => {
  writePlan('a', plan('approved'));
  const engine = makeEngine();
  const id = await lead(engine);
  await engine.createTask(id, { projectId: 'alpha', requestId: 'a.s1', task: 'Build the report' });
  engine.taskChanged('alpha', dataDir, worker(id, { ...over, finishedAt: later(1) }), () => undefined);
  await vi.waitFor(() => expect(stepOf('s1')?.state).toBe(state));
  expect(stepOf('s1')?.taskIds).toEqual(['new-run']);
});

it('a budget event blocks the step', async () => {
  writePlan('a', plan('approved'));
  const engine = makeEngine();
  const id = await lead(engine);
  await engine.createTask(id, { projectId: 'alpha', requestId: 'a.s1', task: 'Build the report' });
  engine.taskChanged('alpha', dataDir, worker(id, { budgetExceeded: [{ metric: 'usd', limit: 5, multiple: 1, value: 5.2, at: later(1) }] } as Partial<RunRecord>), () => undefined);
  await vi.waitFor(() => expect(stepOf('s1')?.state).toBe('blocked'));
});

it('a task needing the client changes nothing, and a checked step stays done', async () => {
  writePlan('a', plan('approved'));
  const engine = makeEngine();
  const id = await lead(engine);
  await engine.createTask(id, { projectId: 'alpha', requestId: 'a.s1', task: 'Build the report' });
  const revision = onDisk()[0]?.revision;
  engine.taskChanged('alpha', dataDir, worker(id, { status: 'waiting', waitingSince: later(1) } as Partial<RunRecord>), () => undefined);
  await vi.waitFor(() => expect(engine.inFlight()).toBe(0));
  expect(stepOf('s1')?.state).toBe('in-progress');
  expect(onDisk()[0]?.revision).toBe(revision);
  writePlan('a', plan('approved').replace('- [ ] s1', '- [x] s1'));
  engine.taskChanged('alpha', dataDir, worker(id, { status: 'done', finishedAt: later(2) }), () => undefined);
  await vi.waitFor(() => expect(onDisk()[0]?.history.at(-1)?.action).toBe('file-sync'));
  // The settlement after the sync finds the step checked: it never leaves done.
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(stepOf('s1')?.state).toBe('done');
});

it('a file withdrawal with "Finish running work: no" cancels the plan\'s running worker; with "yes" it keeps it', async () => {
  writePlan('a', plan('approved'));
  writePlan('b', plan('approved'));
  const engine = makeEngine();
  const id = await lead(engine);
  nextRun = 'run-a';
  await engine.createTask(id, { projectId: 'alpha', requestId: 'a.s1', task: 'Build the report' });
  nextRun = 'run-b';
  await engine.createTask(id, { projectId: 'alpha', requestId: 'b.s1', task: 'Build the other report' });
  runs = [worker(id, { id: 'run-a' }), worker(id, { id: 'run-b', startedByManager: { id, name: 'Lead', requestId: 'b.s1' } })];
  writePlan('a', plan('withdrawn', 'Finish running work: no\n'));
  writePlan('b', plan('withdrawn', 'Finish running work: yes\n'));
  const note = await engine.changeRecord(id, 'alpha', managerRecordCommandSchema.parse({ action: 'create-note', title: 'Reports dropped', body: 'The client dropped both reports.' }));
  expect(note).not.toHaveProperty('error');
  expect(requests.filter((call) => call.path.endsWith('/cancel')).map((call) => call.path)).toEqual(['/api/v1/p/alpha/runs/run-a/cancel']);
  expect(new ProjectManagerRecords(dataDir).list().plans.map((item) => item.status)).toEqual(['withdrawn', 'withdrawn']);
});

it('a file withdrawal stored by another writer still cancels at the next engine sync', async () => {
  writePlan('a', plan('approved'));
  const engine = makeEngine();
  const id = await lead(engine);
  await engine.createTask(id, { projectId: 'alpha', requestId: 'a.s1', task: 'Build the report' });
  runs = [worker(id)];
  writePlan('a', plan('withdrawn', 'Finish running work: no\n'));
  // The owner's note route calls `apply` directly; its sync writes the withdrawal with no cancellation.
  const records = new ProjectManagerRecords(dataDir);
  const note = await records.apply(id, managerRecordCommandSchema.parse({ action: 'create-note', title: 'Dropped', body: 'The client dropped it.' }),
    { type: 'owner' }, () => true);
  await records.apply(id, managerRecordCommandSchema.parse({ action: 'acknowledge-note', id: note.id, revision: 1 }), { type: 'owner' }, () => true);
  expect(onDisk()[0]?.history.at(-1)?.action).toBe('withdraw-plan');
  expect(requests.filter((call) => call.path.endsWith('/cancel'))).toEqual([]);
  await engine.changeRecord(id, 'alpha', managerRecordCommandSchema.parse({ action: 'create-note', title: 'Later', body: 'Another note.' }));
  expect(requests.filter((call) => call.path.endsWith('/cancel')).map((call) => call.path)).toEqual(['/api/v1/p/alpha/runs/new-run/cancel']);
});

it('a file withdrawal on an idle project cancels at the next terminal turn end', async () => {
  writePlan('a', plan('approved'));
  const engine = makeEngine();
  const id = await lead(engine);
  await engine.createTask(id, { projectId: 'alpha', requestId: 'a.s1', task: 'Build the report' });
  runs = [worker(id)];
  writePlan('a', plan('withdrawn', 'Finish running work: no\n'));
  // A hook process syncs the files but cannot cancel; no task event follows on an idle project.
  await new ProjectManagerRecords(dataDir).syncFiles();
  expect(requests.filter((call) => call.path.endsWith('/cancel'))).toEqual([]);
  engine.terminalChanged(id);
  await vi.waitFor(() => expect(requests.filter((call) => call.path.endsWith('/cancel')).map((call) => call.path))
    .toEqual(['/api/v1/p/alpha/runs/new-run/cancel']));
});
