import { randomUUID } from 'node:crypto';
import { chmod, lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { ManagerStore } from './store.ts';
import { terminalProject } from './terminal-cli.ts';
import { ClaudeScreen, type ClaudeBridgeRequest } from './claude-screen.ts';

let temp: string | undefined;
let active: ClaudeScreen | undefined;
afterEach(async () => {
  await active?.close();
  active = undefined;
  vi.unstubAllEnvs();
  if (temp) await rm(temp, { recursive: true, force: true });
});

it('requires the current Claude account, foreground session, launch capability and presented receipt', async () => {
  temp = await mkdtemp(join(tmpdir(), 'cez-claude-inbox-'));
  const home = join(temp, 'cezar');
  const root = join(temp, 'sales');
  await Promise.all([mkdir(home), mkdir(root)]);
  vi.stubEnv('CEZ_HOME', home);
  const endpoint = join(temp, 'endpoints.json');
  const bin = join(temp, 'claude');
  await writeFile(bin, '#!/bin/sh\n[ "$1" = agents ] && [ "$2" = --json ] && cat "$CLAUDE_CONFIG_DIR/endpoints.json"\n');
  await chmod(bin, 0o700);
  vi.stubEnv('CEZ_CLAUDE_BIN', bin);
  const session = randomUUID();
  const replacement = randomUUID();
  const foreground = (sessionId: string, pid = 19) => writeFile(endpoint, JSON.stringify([
    { kind: 'background', sessionId: randomUUID(), cwd: root }, { kind: 'interactive', sessionId, pid, cwd: root },
  ]));
  await foreground(session);
  await writeFile(join(home, 'config.json'), JSON.stringify({ projects: [{ id: 'sales', name: 'Sales', root }] }));
  const store = new ManagerStore();
  const id = randomUUID();
  const now = new Date().toISOString();
  store.mutate(() => [{ id, name: 'Sales', instructions: 'Check sales', avatar: 0, projects: ['sales'], runner: 'claude', model: 'sonnet', effort: 'high',
    autonomous: true, cronMinutes: 0, jobs: [], createdAt: now, updatedAt: now }]);
  const project = await terminalProject(root);
  if (!project) throw new Error('Fixture project was not registered');
  const { screen, program } = await ClaudeScreen.open(project, { CLAUDE_CONFIG_DIR: temp }, 'http://127.0.0.1:1', () => 19, () => {});
  active = screen;
  expect(program.args.slice(-4)).toEqual(['--model', 'sonnet', '--effort', 'high']);
  // Claude walks above a worker worktree, so manager skills come from a session plugin, not the project root.
  const plugin = program.args[program.args.indexOf('--plugin-dir') + 1]!;
  expect(plugin).toBe(join(project.dir, 'terminal', 'claude-plugin'));
  expect(JSON.parse(await readFile(join(plugin, '.claude-plugin', 'plugin.json'), 'utf8'))).toHaveProperty('name', 'cezar-manager');
  expect((await lstat(join(plugin, 'skills', 'client-intake'))).isSymbolicLink()).toBe(true);
  expect(await readFile(join(plugin, 'skills', 'client-intake', 'SKILL.md'), 'utf8')).toContain('name: client-intake');
  await expect(lstat(join(plugin, 'skills', 'manage-harness'))).rejects.toThrow();
  const generation = screen.generation;
  const token = await readFile(join(project.dir, 'terminal', generation + '-claude-token'), 'utf8');
  const call = (input: ClaudeBridgeRequest, capability = token) => screen.handle(input, capability, store, m => { store.persistMessage(id, m); });
  const original = { session, generation };
  expect(await call({ action: 'register', ...original }, 'unrelated')).toBeUndefined();
  await rm(endpoint);
  expect(await call({ action: 'register', ...original })).toEqual({ ready: false });
  expect(await call({ action: 'tool', ...original })).toBeUndefined();
  await foreground(session, 42);
  expect(await call({ action: 'register', ...original })).toBeUndefined();
  await foreground(session);
  expect(await call({ action: 'register', ...original })).toHaveProperty('text', expect.stringContaining('Check sales'));
  const sessionDir = join(temp, 'sessions');
  await mkdir(sessionDir, { recursive: true });
  const activityPath = join(sessionDir, '19.json');
  const record = { kind: 'interactive', pid: 19, sessionId: session, cwd: root, status: 'idle' };
  expect(screen.activity()).toBe('unknown');
  for (const different of [{ sessionId: randomUUID() }, { kind: 'worker' }, { pid: 20 }, { cwd: home }, { status: 'unrecognized' }]) {
    await writeFile(activityPath, JSON.stringify({ ...record, ...different }));
    expect(screen.activity()).toBe('unknown');
  }
  await writeFile(activityPath, JSON.stringify({ ...record, status: 'busy' }));
  expect(screen.activity()).toBe('busy');
  await writeFile(activityPath, JSON.stringify(record));
  expect(screen.activity()).toBe('idle');
  const userId = randomUUID();
  store.persistMessage(id, { id: userId, seq: store.nextSeq(id), kind: 'user', text: 'Approved private brief', at: now,
    terminalDelivery: { status: 'queued', generation: screen.deliveryGeneration } });
  const ring = (sid: string) => call({ action: 'wait', generation, session: sid, watcher: randomUUID(), start: true });
  const first = await ring(session);
  expect(first).toEqual({ ticket: expect.any(String) });
  const firstTicket = first!.ticket!;
  expect(await call({ action: 'ack', ...original, ticket: firstTicket })).toBeUndefined();
  await foreground(replacement);
  const next = { session: replacement, generation };
  expect(await call({ action: 'register', ...next })).toHaveProperty('text');
  const second = await ring(replacement);
  const ticket = second!.ticket!;
  expect(ticket).not.toBe(firstTicket);
  expect(await call({ action: 'read', ...original, ticket: firstTicket })).toBeUndefined();
  expect(await call({ action: 'read', ...next, ticket: firstTicket })).toBeUndefined();
  await foreground(replacement, 42);
  expect(await call({ action: 'read', ...next, ticket })).toBeUndefined();
  await foreground(replacement);
  expect(JSON.parse((await call({ action: 'read', ...next, ticket }))!.text!)).toMatchObject({ id: userId, text: 'Approved private brief' });
  expect(await call({ action: 'ack', ...next, ticket })).toEqual({ ready: true });
  expect(await call({ action: 'ack', ...next, ticket })).toEqual({ ready: true });
  expect(await ring(replacement)).toEqual({ ready: false });
  await call({ action: 'stop', ...next, text: 'Delivered.' });
  expect(store.messages(id).map(m => m.kind)).toEqual(['user', 'assistant']);
  expect(store.message(id, userId)).toMatchObject({ terminalDelivery: { status: 'delivered' } });
  const interrupted = randomUUID();
  store.persistMessage(id, { id: interrupted, seq: store.nextSeq(id), kind: 'user', text: 'Prepare the release', at: now,
    terminalDelivery: { status: 'queued', generation: screen.deliveryGeneration } });
  const beforeReset = (await ring(replacement))!.ticket!;
  expect(await call({ action: 'read', ...next, ticket: beforeReset })).toHaveProperty('text');
  const fresh = randomUUID();
  await foreground(fresh);
  await call({ action: 'register', session: fresh, generation });
  expect(store.message(id, interrupted)).toMatchObject({ terminalDelivery: { status: 'uncertain' } });
  await call({ action: 'register', session: fresh, generation });
  expect(store.state(id).followups).toEqual([{ ledger: 'client-recovery:' + interrupted, line: `Client message ${interrupted} has unconfirmed delivery.` }]);
  expect(await ring(fresh)).toEqual({ ready: false });
  expect(await call({ action: 'ack', session: fresh, generation, ticket: beforeReset })).toBeUndefined();

  await call({ action: 'stop', session: fresh, generation, text: '' });
  const lastId = randomUUID();
  store.persistMessage(id, { id: lastId, seq: store.nextSeq(id), kind: 'user', text: 'Publish the order', at: now,
    terminalDelivery: { status: 'queued', generation: screen.deliveryGeneration } });
  const lastTicket = (await ring(fresh))!.ticket!;
  expect(await call({ action: 'read', session: fresh, generation, ticket: lastTicket })).toHaveProperty('text');
  await screen.close();
  vi.stubEnv('CEZ_AGENT_MODELS_LOCKED', '1');
  const reopened = await ClaudeScreen.open(project, { CLAUDE_CONFIG_DIR: temp }, 'http://127.0.0.1:1', () => 19, () => {});
  active = reopened.screen;
  expect(reopened.program.args).not.toContain('--model');
  expect(reopened.program.args).not.toContain('--effort');
  const nextGeneration = active.generation;
  const nextToken = await readFile(join(project.dir, 'terminal', nextGeneration + '-claude-token'), 'utf8');
  const resumed = (input: ClaudeBridgeRequest) => reopened.screen.handle(input, nextToken, store, m => { store.persistMessage(id, m); });
  // Claude's SessionStart watcher may poll before its registration hook finishes.
  expect(await resumed({ action: 'wait', generation: nextGeneration, session: fresh, watcher: randomUUID(), start: true }))
    .toEqual({ ready: false });
  expect(store.message(id, lastId)).toMatchObject({ terminalDelivery: { status: 'accepted', receiptId: lastTicket } });
  expect(await resumed({ action: 'register', session: fresh, generation: nextGeneration })).toHaveProperty('text');
  expect(store.message(id, lastId)).toMatchObject({ terminalDelivery: { status: 'uncertain', receiptId: lastTicket } });

});
