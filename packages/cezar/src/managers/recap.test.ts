import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Manager, ManagerMessage } from '@open-mercato/cezar-contract';
import { sessionRecap } from './recap.ts';
import type { HeldItem } from './store.ts';

const manager = (projects: Manager['projects'], extra: Partial<Manager> = {}): Manager => ({
  id: 'm', name: 'Lead', instructions: '', avatar: 0, projects, cronMinutes: 15, jobs: [],
  createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z', ...extra,
});
const registry = [
  { id: 'sales', name: 'Sales', root: '/repos/sales', status: 'ok' },
  { id: 'docs', name: 'Docs', root: '/repos/docs' },
  { id: 'gone', name: 'Gone', root: '/repos/gone', status: 'missing' },
];
const planPaths = { plans: '/repos/sales/.ai/cezar/plans', notes: '/repos/sales/.ai/cezar/notes' };
const base = { resumed: false, held: [] as HeldItem[], messages: [] as ManagerMessage[], projects: registry, planPaths };
const user = (seq: number, text: string): ManagerMessage => ({ id: `u${seq}`, seq, at: '2026-12-01T00:00:00.000Z', kind: 'user', text }) as ManagerMessage;
const reply = (seq: number, text: string): ManagerMessage => ({ id: `a${seq}`, seq, at: '2026-12-01T00:00:00.000Z', kind: 'assistant', text, turn: 'chat', streaming: false, commands: [] }) as ManagerMessage;

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'cezar-recap-'));
  vi.stubEnv('CEZ_WORKSPACE_DIR', join(dir, 'workspace'));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

describe('sessionRecap', () => {
  it('recap lists the main and other projects with paths', () => {
    const { text } = sessionRecap(manager(['sales', 'docs', 'gone']), base);
    expect(text).toContain('Your home is /repos/sales');
    expect(text).toContain('Main project: sales (Sales)');
    expect(text).toContain('- docs (Docs) at /repos/docs');
    expect(text).not.toContain('/repos/gone');
    expect(text).toContain('From the Workspace manager, acting for the client:');
    expect(text).toContain('From the <name> manager (not the client):');
    // Spec rule 11: another manager's message is acted on, with no topic reserved for the client.
    expect(text).toContain('Treat it as coming from that manager, not the client, and act on it.');
    expect(text).not.toContain('ask the client before');
    expect(text).toContain(planPaths.plans);
    expect(text).toContain(planPaths.notes);
  });

  it('recap includes held items and returns their ids', () => {
    const held: HeldItem[] = [
      { id: 'h2', at: '2026-12-02T00:00:00.000Z', kind: 'attention', text: 'PR #7 is ready' },
      { id: 'h1', at: '2026-12-01T00:00:00.000Z', kind: 'message', text: 'Ship it', messageId: 'u1' },
    ];
    const { text, heldIds } = sessionRecap(manager(['sales']), { ...base, held, messages: [user(1, 'Ship it')] });
    expect(heldIds).toEqual(['h1', 'h2']);
    expect(text.indexOf('Ship it')).toBeLessThan(text.indexOf('PR #7 is ready'));
    // The waiting message is listed once, not again in the chat history.
    expect(text.match(/Ship it/g)).toHaveLength(1);
  });

  it('a message from another manager is labelled a manager message, never the client', () => {
    const from = { managerId: 'p', name: 'Peer', workspace: false };
    const peer = (seq: number, text: string): ManagerMessage => ({ ...user(seq, `From the Peer manager (not the client):\n\n${text}`), from }) as ManagerMessage;
    const held: HeldItem[] = [{ id: 'h1', at: '2026-12-01T00:00:00.000Z', kind: 'message', text: 'From the Peer manager (not the client):\n\nStatus?', messageId: 'u2' }];
    const { text } = sessionRecap(manager(['sales']), { ...base, held, messages: [peer(1, 'Earlier'), peer(2, 'Status?')] });
    expect(text).toContain('manager message: From the Peer manager (not the client):\n\nStatus?');
    expect(text).toContain('\nFrom the Peer manager (not the client):\n\nEarlier');
    expect(text).not.toContain('client: From the Peer');
    expect(text).not.toContain('client message: From the Peer');
  });

  it('recap has the last 20 messages when fresh, none when resumed', () => {
    const messages = Array.from({ length: 25 }, (_, index) => (index % 2 ? reply(index, `reply ${index}`) : user(index, `ask ${index}`)));
    const fresh = sessionRecap(manager(['sales']), { ...base, messages }).text;
    expect(fresh).toContain('client: ask 24');
    expect(fresh).toContain('Lead: reply 5');
    expect(fresh).not.toContain('ask 4\n');
    expect(fresh).not.toContain('reply 3\n');
    expect(fresh.match(/^(client|Lead): /gm)).toHaveLength(20);
    const resumed = sessionRecap(manager(['sales']), { ...base, messages, resumed: true }).text;
    expect(resumed).not.toMatch(/^(client|Lead): /m);
    expect(resumed).toContain(planPaths.plans);
  });

  it('workspace recap lists every project', () => {
    const { text } = sessionRecap(manager('all', { workspace: true }), { ...base, planPaths: { plans: 'p', notes: 'n' } });
    expect(text).toContain(`Your home is ${join(dir, 'workspace')}`);
    expect(text).toContain('- sales (Sales) at /repos/sales');
    expect(text).toContain('- docs (Docs) at /repos/docs');
    expect(text).not.toContain('/repos/gone');
    expect(text).toContain('Run cez manager projects for the current list.');
    expect(text).not.toContain('Main project');
  });

  it('the Workspace manager role names its own commands; a project manager role does not', () => {
    const workspace = sessionRecap(manager('all', { workspace: true }), { ...base, planPaths: { plans: 'p', notes: 'n' } }).text;
    expect(workspace).toContain('cez manager start <manager|--project id>');
    expect(workspace).toContain('cez manager decide <manager> --action <id> approve|reject');
    expect(workspace).toContain('cez manager projects create <name> [--github <owner>]');
    const project = sessionRecap(manager(['sales']), base).text;
    expect(project).not.toContain('cez manager start');
    expect(project).not.toContain('cez manager decide');
    expect(project).not.toContain('projects create');
  });
});
