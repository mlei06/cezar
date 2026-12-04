import type { ManagerMessage } from '@open-mercato/cezar-contract';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { ManagerStore } from './store.ts';
import { ClaudeWakeInbox } from './claude-wake.ts';

const clean: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of clean.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function project() {
  const dir = mkdtempSync(join(tmpdir(), 'cez-wake-'));
  clean.push(dir);
  vi.stubEnv('CEZ_HOME', dir);
  const store = new ManagerStore();
  const id = randomUUID();
  const binding = 'claude:fixture:';
  const generation = binding + randomUUID();
  const session = randomUUID();
  const now = new Date().toISOString();
  store.mutate(() => [{ id, name: 'Sales', instructions: '', avatar: 0, projects: ['sales'], runner: 'claude',
    autonomous: true, cronMinutes: 0, jobs: [], createdAt: now, updatedAt: now }]);
  store.updateState(id, state => ({ ...state, followups: ['first', 'second'].map(ledger => ({ ledger, line: 'Check ' + ledger })),
    terminalWake: { id: randomUUID(), generation, status: 'queued', text: 'Check first', ledgers: ['first'] } }));
  return { id, binding, generation, session, store, inbox: new ClaudeWakeInbox(id, generation) };
}

it('keeps a held worker report private and requires a completed, acknowledged turn to retire that report', () => {
  const { id, session, store, inbox } = project();
  const first = inbox.offer(store, session)!;
  expect(inbox.consume(store, session, first, 'read', false)).toBeUndefined();
  const ticket = inbox.offer(store, session)!;
  expect(ticket).not.toBe(first);
  expect(inbox.consume(store, session, first, 'read', true)).toBeUndefined();
  expect(inbox.consume(store, session, ticket, 'ack', true)).toBeUndefined();
  expect(inbox.consume(store, session, ticket, 'read', true)?.text).toContain('Check first');
  expect(inbox.consume(store, session, ticket, 'ack', true)).toEqual({ ready: true });
  expect(store.state(id).followups).toHaveLength(2);
  const publish = vi.fn();
  inbox.finish(store, session, 'Verified it.', publish);
  inbox.finish(store, session, 'Repeated stop', publish);
  expect(publish).toHaveBeenCalledTimes(1);
  expect(store.state(id).followups.map(row => row.ledger)).toEqual(['second']);
});

it('retires a worker wake handled in a keyboard turn without repeating the client answer', () => {
  const { id, session, store, inbox } = project();
  const ticket = inbox.offer(store, session)!;
  inbox.consume(store, session, ticket, 'read', true);
  inbox.consume(store, session, ticket, 'ack', true);
  const text = 'Your report is ready.';
  const reply: Extract<ManagerMessage, { kind: 'assistant' }> = { kind: 'assistant', turn: 'chat', streaming: false, commands: [], id: 'terminal:' + session + ':' + randomUUID(),
    text, at: new Date().toISOString(), seq: store.nextSeq(id) };
  store.persistMessage(id, reply);
  inbox.finish(store, session, text, item => { store.persistMessage(id, item); }, reply);
  expect(store.messages(id)).toEqual([reply]);
  expect(store.state(id).followups.map(row => row.ledger)).toEqual(['second']);
});

it.each([false, true])('reopens a queued ticket and retains an ambiguous receipt after a crash (read=%s)', read => {
  const { id, binding, session, store, inbox } = project();
  const old = inbox.offer(store, session)!;
  if (read) inbox.consume(store, session, old, 'read', true);
  const next = new ClaudeWakeInbox(id, binding + randomUUID());
  next.recover(store, binding);
  expect(store.state(id).terminalWake?.status).toBe(read ? 'uncertain' : 'queued');
  expect(next.consume(store, session, old, 'read', true)).toBeUndefined();
  expect(!!next.offer(store, session)).toBe(!read);
  expect(store.state(id).followups).toHaveLength(2);
});
