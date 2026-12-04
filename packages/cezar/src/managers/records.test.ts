import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { managerPlanSchema, managerRecordCommandSchema } from '@open-mercato/cezar-contract';

import { boundedManagerRecords, managerRecordPointers, ProjectManagerRecords } from './records.ts';

const manager = { type: 'manager', managerId: 'manager-a' } as const;
const owner = { type: 'owner' } as const;
let directory: string;
let store: ProjectManagerRecords;
const apply = (input: unknown, actor = manager as typeof manager | typeof owner) =>
  store.apply(manager.managerId, managerRecordCommandSchema.parse(input), actor, (id) => id === 'task-1');

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'cezar-manager-records-'));
  store = new ProjectManagerRecords(directory);
});
afterEach(() => rmSync(directory, { recursive: true, force: true }));

describe('project manager records', () => {
  it('bounds recovery context in bytes and keeps room for later records that fit', () => {
    const large = '計'.repeat(600);
    const digest = boundedManagerRecords([large, large, 'next pending plan']);
    expect(digest).toEqual({ included: [large, 'next pending plan'], omitted: 1 });
  });

  it('reopens a multi-step plan with linked tasks and keeps it in context until explicit completion', async () => {
    const plan = await apply({
      action: 'create-plan', objective: 'Rehearse the release', acceptance: 'Record browser evidence', nextAction: 'Verify',
      steps: [{ id: 'verify', title: 'Verify', taskIds: ['task-1'] }, { id: 'review', title: 'Review', dependsOn: ['verify'] }],
    });
    await expect(apply({ action: 'update-step', id: plan.id, revision: 1, stepId: 'review', state: 'done', evidence: 'Approved' })).rejects.toMatchObject({ status: 409 });
    await apply({ action: 'update-step', id: plan.id, revision: 1, stepId: 'verify', state: 'done', evidence: 'Screenshots attached' });
    store = new ProjectManagerRecords(directory);
    expect(store.list('manager-a').plans[0]?.steps[0]?.taskIds).toEqual(['task-1']);
    expect(store.list('manager-b').plans).toEqual([]);
    await apply({ action: 'update-step', id: plan.id, revision: 2, stepId: 'review', state: 'done', evidence: 'Approved' });
    expect(managerRecordPointers('project', store.list()).join('\n')).toContain('2/2');
    await apply({ action: 'complete-plan', id: plan.id, revision: 3, evidence: 'Acceptance checks verified' });
    expect(managerRecordPointers('project', store.list())).toEqual([]);
    expect(store.list().plans[0]?.history).toHaveLength(4);
  });

  it('revises the active criteria and retains the client instruction when the objective is withdrawn', async () => {
    const fields = { objective: 'Daily sales', acceptance: 'Totals for every store', nextAction: 'Verify report',
      steps: [{ id: 'report', title: 'Compile totals', taskIds: ['task-1'] }] };
    const plan = await apply({ action: 'create-plan', ...fields });
    const decision = 'Only report the Pine store.';
    const revised = await apply({ action: 'update-plan', id: plan.id, revision: 1, decision, acceptance: 'Pine total only' });
    expect(revised).toMatchObject({ revision: 2, status: 'active', acceptance: 'Pine total only', decisions: [decision] });
    expect(store.withdrawnTasks(manager.managerId).size).toBe(0);

    const instruction = 'We no longer need the sales report.';
    const withdraw = { action: 'withdraw-plan', id: plan.id, revision: 2, instruction, finishInFlight: false };
    await apply(withdraw);
    store = new ProjectManagerRecords(directory);
    const closed = await apply(withdraw);
    expect(closed).toMatchObject({ revision: 3, status: 'withdrawn' });
    expect(closed.history.at(-1)).toMatchObject({ actor: manager, detail: instruction });
    expect(managerRecordPointers('project', store.list())).toEqual([]);
    expect([...store.withdrawnTasks(manager.managerId)]).toEqual(['task-1']);
    expect(store.withdrawnTasks('another-manager').size).toBe(0);
    await expect(apply({ action: 'update-plan', id: plan.id, revision: 3, status: 'active' })).rejects.toMatchObject({ status: 409 });
    await apply({ action: 'create-plan', ...fields, objective: 'Weekly sales' });
    expect(store.withdrawnTasks(manager.managerId).size).toBe(0);
  });

  it.each([false, true])('keeps a withdrawal closed across a writer that drops new fields (finish in flight %s)', async finishInFlight => {
    const plan = await apply({ action: 'create-plan', objective: 'Sales', acceptance: 'Review', nextAction: 'Collect',
      steps: [{ id: 'report', title: 'Compile', taskIds: ['task-1'] }] });
    const withdrawn = await apply({ action: 'withdraw-plan', id: plan.id, revision: 1, instruction: 'Stop', finishInFlight });
    const path = join(directory, 'manager-records', 'records.json');
    const saved = JSON.parse(readFileSync(path, 'utf8'));
    expect(saved.plans[0].status).toBe('done');
    delete saved.plans[0].finishInFlight;
    writeFileSync(path, JSON.stringify(saved));
    expect(store.list().plans).toEqual([withdrawn]);

    // Convert a records file created by the release that wrote the withdrawn literal directly.
    writeFileSync(path, JSON.stringify({ plans: [withdrawn], notes: [] }));
    await store.prepareRollback();
    expect(JSON.parse(readFileSync(path, 'utf8')).plans[0].status).toBe('done');
    expect(store.list().plans).toEqual([withdrawn]);
  });

  it('keeps a retry across reopen, backs off on failure and drops it when the brief changes', async () => {
    const plan = await apply({ action: 'create-plan', objective: 'Sales', acceptance: 'Published', nextAction: 'Check supplier',
      steps: [{ id: 'report', title: 'Publish' }] });
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const start = Date.parse('2026-12-04T12:00:00Z');
      vi.setSystemTime(start);
      const arm = (revision: number) => apply({ action: 'retry-connection', id: plan.id, revision });
      const pending = await arm(1);
      expect(pending).toMatchObject({ status: 'active', revision: 2, connectionRetry: { attempt: 1, at: new Date(start + 30_000).toISOString() } });
      expect(await arm(2)).toEqual(pending);
      expect(new ProjectManagerRecords(directory).list().plans).toEqual([pending]);
      await expect(store.prepareRollback()).rejects.toMatchObject({ status: 409 });
      vi.setSystemTime(start + 30_000);
      expect(await arm(2)).toMatchObject({ revision: 3, connectionRetry: { attempt: 2, at: new Date(start + 90_000).toISOString() } });
      await apply({ action: 'update-plan', id: plan.id, revision: 3, objective: 'Publish local totals only' });
      expect(store.list().plans[0]).not.toHaveProperty('connectionRetry');
      await store.prepareRollback();
    } finally { vi.useRealTimers(); }
  });

  it('retains a project credential subscription when a rollback is requested', async () => {
    const plan = await apply({ action: 'create-plan', objective: 'Totals', acceptance: 'Check', nextAction: 'Read supplier',
      steps: [{ id: 'read', title: 'Read' }] });
    await store.apply(manager.managerId, { action: 'wait-for-credential', id: plan.id, revision: 1, name: 'SUPPLIER' },
      manager, () => true, undefined, async () => null);
    const waiting = store.list();
    await expect(store.prepareRollback()).rejects.toMatchObject({ status: 409 });
    expect(store.list()).toEqual(waiting);
    await apply({ action: 'withdraw-plan', id: plan.id, revision: 2, instruction: 'Cancel', finishInFlight: false });
    await store.prepareRollback();
    expect(store.list().plans[0]?.status).toBe('withdrawn');
  });

  it('rejects cycles and serializes concurrent writes against the expected revision', async () => {
    const input = { action: 'create-plan', objective: 'Rehearse', acceptance: 'Verify', nextAction: 'Verify' };
    await expect(apply({ ...input, steps: [{ id: 'verify', title: 'Verify', dependsOn: ['verify'] }] })).rejects.toMatchObject({ status: 400 });
    const plan = managerPlanSchema.parse(await apply({ ...input, steps: [{ id: 'verify', title: 'Verify' }] }));
    const writes = await Promise.allSettled(['Inspect', 'Rehearse'].map((decision) =>
      apply({ action: 'update-plan', id: plan.id, revision: plan.revision, decision })));
    expect(writes.filter((write) => write.status === 'fulfilled')).toHaveLength(1);
    expect(store.list().plans[0]?.decisions).toHaveLength(1);
  });

  it('replays note creation after a restart without losing the client acknowledgement', async () => {
    const command = { action: 'create-note', title: 'Report timing', body: 'Sales arrive tomorrow morning.', requestId: 'sales:daily' };
    const note = await apply(command);
    await apply({ action: 'acknowledge-note', id: note.id, revision: 1 }, owner);
    store = new ProjectManagerRecords(directory);
    expect(await apply(command)).toMatchObject({ id: note.id, revision: 2, acknowledged: { actor: owner } });
    await expect(apply({ ...command, body: 'Sales arrive next week.' })).rejects.toMatchObject({ status: 409 });
    expect(store.list().notes).toHaveLength(1);
  });

  it('keeps acknowledged notes in context until resolution and deduplicates acknowledgements', async () => {
    const note = await apply({ action: 'create-note', title: 'Rehearsal verified', body: 'Browser screenshots saved' });
    const command = { action: 'acknowledge-note', id: note.id, revision: 1 };
    await apply(command, owner);
    const duplicate = await apply(command, owner);
    expect(duplicate.revision).toBe(2);
    expect(duplicate.history).toHaveLength(2);
    expect(managerRecordPointers('project', store.list()).join('\n')).toContain('"acknowledged":true');
    await apply({ action: 'resolve-note', id: note.id, revision: 2 });
    expect(managerRecordPointers('project', store.list())).toEqual([]);
    expect(store.list().notes).toHaveLength(1);
  });
});
