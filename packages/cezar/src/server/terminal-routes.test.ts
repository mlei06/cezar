import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { serve, type ServerType } from '@hono/node-server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ManagerEngine } from '../managers/engine.ts';
import { hookCommand } from '../managers/terminal-hook.ts';
import { runClaudeHook } from '../managers/claude-bridge.ts';
import * as codexDaemon from '../managers/codex-terminal.ts';
import * as codexConnection from '../managers/codex-terminal-launch.ts';
import { claimTerminalOwner, liveTerminalOwner, managerLeaseHeld } from '../managers/terminal-owner.ts';
import { codexSessionStart } from '../managers/codex-adopt.ts';
import { runTerminalCommand } from '../managers/terminal-cli.ts';
import { ManagerStore } from '../managers/store.ts';
import { RunStore } from '../runs/store.ts';
import type { RunManager } from '../workflows/run.ts';
import { createApp, type ServerDeps } from './server.ts';
import { apiRequest } from './loopback-request.testkit.ts';
import type { PtyBinding, PtyProcess, PtySpawnOptions } from './terminal/pty-module.ts';
import { TerminalSessions } from './terminal/sessions.ts';

/**
 * The workspace terminal's HTTP surface (spec `.ai/specs/2026-10-07-task-workspace.md` §6).
 *
 * Every case drives a FAKE pty through the injected registry: a suite that forked real shells
 * would leave processes behind on a CI box, and the shell is not what these assertions are
 * about — the policy gate, the run/session ownership check, and the cursor contract are.
 */

class FakePty implements PtyProcess {
  readonly pid = 777;
  written: string[] = [];
  resized: Array<[number, number]> = [];
  killed = 0;
  private data?: (chunk: string) => void;
  private exited?: (event: { exitCode: number }) => void;
  onData(listener: (chunk: string) => void) { this.data = listener; return { dispose: () => {} }; }
  onExit(listener: (event: { exitCode: number }) => void) { this.exited = listener; return { dispose: () => {} }; }
  exit() { this.exited?.({ exitCode: 0 }); }
  write(data: string) { this.written.push(data); }
  resize(cols: number, rows: number) { this.resized.push([cols, rows]); }
  kill() { this.killed += 1; }
  emit(chunk: string) { this.data?.(chunk); }
}

describe('the workspace terminal routes', () => {
  let repoRoot: string;
  let worktree: string;
  let store: RunStore;
  let sessions: TerminalSessions;
  let createSessions: () => TerminalSessions;
  let ptys: FakePty[];
  let spawned: PtySpawnOptions[];
  let commands: Array<{ file: string; args: string[] }>;
  const savedRemote = process.env.CEZ_REMOTE;
  const savedTerminal = process.env.CEZ_TERMINAL;
  const savedDryRun = process.env.CEZ_DRY_RUN;

  beforeEach(() => {
    repoRoot = mkdtempSync(join(tmpdir(), 'cez-terminal-'));
    worktree = join(repoRoot, 'wt');
    mkdirSync(worktree, { recursive: true });
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
    delete process.env.CEZ_REMOTE;
    delete process.env.CEZ_TERMINAL;
    process.env.CEZ_DRY_RUN = '1';
    ptys = [];
    spawned = [];
    commands = [];
    const binding = async (): Promise<PtyBinding> => ({
      available: true,
      module: {
        spawn: (file: string, args: string[], options: PtySpawnOptions) => {
          commands.push({ file, args });
          spawned.push(options);
          const pty = new FakePty();
          ptys.push(pty);
          return pty;
        },
      },
    });
    vi.spyOn(codexDaemon, 'codexDaemonSocket').mockResolvedValue(join(repoRoot, 'daemon.sock'));
    vi.spyOn(codexConnection, 'openCodexTerminalConnection').mockResolvedValue({
      path: join(repoRoot, 'terminal.sock'), close: async () => {},
    });
    createSessions = () => new TerminalSessions(binding);
    sessions = createSessions();
  });

  afterEach(() => {
    sessions.dispose();
    vi.restoreAllMocks();
    store.flush();
    rmSync(repoRoot, { recursive: true, force: true });
    for (const [key, saved] of [
      ['CEZ_REMOTE', savedRemote],
      ['CEZ_TERMINAL', savedTerminal],
      ['CEZ_DRY_RUN', savedDryRun],
    ] as const) {
      if (saved === undefined) delete process.env[key];
      else process.env[key] = saved;
    }
  });

  const makeApp = (over: Partial<ServerDeps> = {}) =>
    createApp({
      repoRoot,
      store,
      manager: {} as RunManager,
      version: '0.0.0-test',
      terminalSessions: sessions,
      ...over,
    });

  it('answers 404 on every workspace operator route', async () => {
    const openTerminal = vi.fn(async () => false);
    const app = makeApp({ openTerminal });
    const call = (method: string, url: string) => apiRequest(app, url, {
      method, headers: { 'content-type': 'application/json' }, body: method === 'GET' || method === 'DELETE' ? undefined : '{"runner":"codex"}',
    });
    for (const [method, url] of [
      ['POST', '/api/v1/workspace/operator/open'],
      ['GET', '/api/v1/workspace/operator/terminal'],
      ['POST', '/api/v1/workspace/operator/terminal'],
      ['POST', '/api/v1/workspace/operator/terminal/s1/permissions'],
      ['GET', '/api/v1/workspace/operator/terminal/s1/output'],
      ['POST', '/api/v1/workspace/operator/terminal/s1/input'],
      ['POST', '/api/v1/workspace/operator/terminal/s1/resize'],
      ['DELETE', '/api/v1/workspace/operator/terminal/s1'],
    ] as const) {
      expect([method, url, (await call(method, url)).status]).toEqual([method, url, 404]);
    }
    expect(openTerminal).not.toHaveBeenCalled();
    expect(commands).toHaveLength(0);
  });

  it.runIf(process.platform === 'linux')('checks terminal command ownership on the cockpit host across a reset and exit', async () => {
    vi.stubEnv('CEZ_HOME', join(repoRoot, 'home'));
    let engine!: ManagerEngine;
    const app = makeApp({ onManagerEngine: created => { engine = created; } });
    try {
      const manager = await engine.create({ instructions: 'Lead', projects: ['sales'], autonomous: true, cronMinutes: 0 });
      if ('error' in manager) throw new Error(manager.error);
      const owner = claimTerminalOwner(new ManagerStore().dir(manager.id), 'sales', repoRoot, '/unused', vi.fn());
      try {
        const verify = async (threadId: string, generation = owner.generation, projectId = 'sales') => {
          const query = new URLSearchParams({ threadId, generation, projectId });
          return (await apiRequest(app, `/api/v1/workspace/managers/${manager.id}/terminal-owner?${query}`)).status;
        };
        const first = randomUUID();
        owner.bind(first);
        expect(await verify(first)).toBe(204);
        expect(await verify(first, randomUUID())).toBe(409);
        expect(await verify(first, owner.generation, 'other')).toBe(409);
        const next = randomUUID();
        owner.bind(next);
        expect(await verify(first)).toBe(409);
        expect(await verify(next)).toBe(204);
        owner.close();
        expect(await verify(next)).toBe(409);
      } finally { owner.close(); }
    } finally {
      await engine.shutdown();
      vi.unstubAllEnvs();
    }
  });

  it.runIf(process.platform === 'linux')('mirrors a terminal question as a card, hands its answer to the long poll and closes it', async () => {
    vi.stubEnv('CEZ_HOME', join(repoRoot, 'home'));
    let engine!: ManagerEngine;
    const app = makeApp({ onManagerEngine: created => { engine = created; } });
    try {
      const manager = await engine.create({ instructions: 'Lead', projects: ['sales'], autonomous: true, cronMinutes: 0 });
      if ('error' in manager) throw new Error(manager.error);
      const managers = new ManagerStore();
      const owner = claimTerminalOwner(managers.dir(manager.id), 'sales', repoRoot, '/unused', vi.fn());
      try {
        const threadId = randomUUID();
        owner.bind(threadId);
        const base = `/api/v1/workspace/managers/${manager.id}/terminal-questions`;
        const questions = [{ id: 'target', header: 'Target', question: 'Which target?', options: [{ label: 'Staging' }, { label: 'Production' }] }];
        const open = (requestId: string, generation = owner.generation) => apiRequest(app, base, { method: 'POST',
          headers: { 'content-type': 'application/json' }, body: JSON.stringify({ generation, threadId, requestId, questions }) });
        const poll = (requestId: string, generation = owner.generation) => apiRequest(app, `${base}/${requestId}/answer?generation=${generation}`);

        expect((await open('call_1', randomUUID())).status).toBe(409);
        const opened = await open('call_1');
        expect(opened.status).toBe(200);
        const { cardId } = await opened.json() as { cardId: string };
        expect(await (await open('call_1')).json()).toEqual({ cardId });
        expect(managers.message(manager.id, cardId)).toMatchObject({ nativeQuestion: true, ask: { questions } });
        expect((await poll('call_1', randomUUID())).status).toBe(409);

        const waiting = poll('call_1');
        expect(engine.answerAsk(manager.id, cardId, 'Target: Staging').ok).toBe(true);
        const answered = await waiting;
        expect(answered.status).toBe(200);
        expect(await answered.json()).toEqual({ answers: { target: { answers: ['Staging'] } } });
        expect(engine.answerOf(manager.id, 'call_1')).toEqual({ target: { answers: ['Staging'] } });
        expect(managers.message(manager.id, cardId)).toMatchObject({ askAnswer: 'Target: Staging' });
        // The answer travels through the proxy, never as a second terminal message.
        expect(managers.messages(manager.id).filter(message => message.kind === 'user').map(message => message.terminalDelivery)).toEqual([undefined]);

        const second = await (await open('call_2')).json() as { cardId: string };
        const closing = await apiRequest(app, `${base}/call_2?generation=${owner.generation}`, { method: 'DELETE' });
        expect(closing.status).toBe(200);
        expect((await poll('call_2')).status).toBe(410);
        expect(managers.message(manager.id, second.cardId)).toMatchObject({ askClosed: { reason: 'expired' } });
        expect((await poll('unknown')).status).toBe(410);
      } finally { owner.close(); }
    } finally {
      await engine.shutdown();
      vi.unstubAllEnvs();
    }
  });

  it.runIf(process.platform === 'linux')('a first local chat before any manager screen opens nothing and waits for the session', async () => {
    const home = join(repoRoot, 'home');
    vi.stubEnv('CEZ_HOME', home);
    mkdirSync(home);
    writeFileSync(join(home, 'config.json'), JSON.stringify({ projects: [{ id: 'sales', name: 'Sales', root: repoRoot }] }));
    let engine!: ManagerEngine;
    const app = makeApp({ onManagerEngine: created => { engine = created; } });
    try {
      const manager = await engine.create({ instructions: 'Lead', projects: ['sales'], autonomous: true, runner: 'codex', cronMinutes: 0 });
      if ('error' in manager) throw Error(manager.error);
      const route = '/api/v1/workspace/managers/' + manager.id;
      const send = (text: string) => apiRequest(app, route + '/messages', { method: 'POST',
        headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }) });
      const responses = await Promise.all([send('First ledger'), send('Second ledger')]);
      expect(responses.map(response => response.status)).toEqual([200, 200]);
      // Cezar never opens a manager session on its own (spec 2026-12-08-terminal-only-managers rule 6).
      expect(commands).toHaveLength(0);
      const messages = new ManagerStore().messages(manager.id).filter(row => row.kind === 'user');
      expect(messages.map(row => row.text).sort()).toEqual(['First ledger', 'Second ledger']);
      expect(messages.map(row => row.terminalDelivery)).toEqual([{ status: 'queued' }, { status: 'queued' }]);
      expect(new ManagerStore().state(manager.id).held?.map(item => item.kind)).toEqual(['message', 'message']);
      const screen = await apiRequest(app, route + '/connect-terminal', { method: 'POST',
        headers: { 'content-type': 'application/json' }, body: '{}' });
      expect(await screen.json()).toMatchObject({ kind: 'terminal', created: true });
      expect(commands).toHaveLength(1);
    } finally { ptys[0]?.exit(); await engine.shutdown(); vi.unstubAllEnvs(); }
  });

  it.runIf(process.platform === 'linux')('Start launches plain claude with --add-dir and no --settings', async () => {
    const home = join(repoRoot, 'home');
    vi.stubEnv('CEZ_HOME', home);
    vi.stubEnv('CEZ_API_URL', 'http://127.0.0.1:1');
    mkdirSync(home);
    writeFileSync(join(home, 'config.json'), JSON.stringify({ projects: [
      { id: 'sales', name: 'Sales', root: repoRoot }, { id: 'ops', name: 'Ops', root: worktree }] }));
    let engine!: ManagerEngine;
    const app = makeApp({ onManagerEngine: created => { engine = created; } });
    try {
      const manager = await engine.create({ instructions: 'Lead', projects: ['sales', 'ops'], autonomous: true, runner: 'claude', cronMinutes: 0 });
      if ('error' in manager) throw Error(manager.error);
      const screen = await apiRequest(app, '/api/v1/workspace/managers/' + manager.id + '/connect-terminal', { method: 'POST',
        headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimentalClaude: true }) });
      expect(await screen.json()).toMatchObject({ kind: 'terminal', created: true });
      expect(spawned).toHaveLength(1);
      expect(spawned[0]?.cwd).toBe(repoRoot);
      expect(commands[0]?.args).toEqual(['--add-dir', worktree]);
      expect(spawned[0]?.env.CEZ_START_TOKEN).toMatch(/^[0-9a-f]{48}$/);
      // Its hooks come from the home's folder file.
      const settings = JSON.parse(readFileSync(join(repoRoot, '.claude', 'settings.local.json'), 'utf8'));
      expect(settings.hooks.SessionStart[0].hooks[0].command).toMatch(/ manager hook claude adopt$/);
      // Closing the Start terminal republishes the summary at once, not on the next 2 s tick.
      const ended = vi.spyOn(engine, 'sessionEnded');
      ptys[0]?.exit();
      await vi.waitFor(() => expect(ended).toHaveBeenCalledWith(manager.id));
    } finally { ptys[0]?.exit(); await engine.shutdown(); vi.unstubAllEnvs(); }
  });

  it.runIf(process.platform === 'linux')('opens a local shell in its enrolled root with its native options', async () => {
    const home = join(repoRoot, 'home');
    vi.stubEnv('CEZ_HOME', home);
    mkdirSync(home);
    writeFileSync(join(home, 'config.json'), JSON.stringify({ projects: [{ id: 'sales', name: 'Sales', root: repoRoot }] }));
    let engine!: ManagerEngine;
    const app = makeApp({ onManagerEngine: created => { engine = created; } });
    const open = (fields: Record<string, unknown> = {}, headers: Record<string, string> = {}) =>
      apiRequest(app, '/api/v1/workspace/managers/connect-project-terminal', { method: 'POST',
        headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ home, root: repoRoot, codexArgs: ['-m', 'shell-model'], ...fields }) });
    try {
      const manager = await engine.create({ instructions: 'Lead', projects: ['sales'], autonomous: true, runner: 'codex', cronMinutes: 0 });
      if ('error' in manager) throw Error(manager.error);
      expect((await open({ home: worktree })).status).toBe(409);
      expect((await open({ codexArgs: ['exec', 'prompt'] })).status).toBe(400);
      expect(await (await open({ root: worktree })).json()).toEqual({ managerId: null });
      const restricted = await open({}, { 'x-cezar-manager-agent': manager.id });
      if (restricted.ok) expect(await restricted.json()).toEqual({ managerId: null });
      else expect(restricted.status).toBe(403);
      expect(commands).toHaveLength(0);
      const first = await (await open()).json();
      expect(first).toMatchObject({ managerId: manager.id, screen: { kind: 'terminal', created: true } });
      expect((await (await open()).json())).toMatchObject({ managerId: manager.id, screen: { kind: 'terminal', created: false } });
      expect(commands).toHaveLength(1);
      expect(commands[0]?.args.slice(-6)).toEqual(['-m', 'shell-model', '--sandbox', 'danger-full-access', '--ask-for-approval', 'never']);
    } finally {
      ptys[0]?.exit();
      await engine.shutdown();
      vi.unstubAllEnvs();
    }
  });

  it.runIf(process.platform === 'linux')('reserves one Codex terminal across two cockpits before the child registers', async () => {
    const home = join(repoRoot, 'home');
    vi.stubEnv('CEZ_HOME', home);
    mkdirSync(home);
    writeFileSync(join(home, 'config.json'), JSON.stringify({ projects: [{ id: 'sales', name: 'Sales', root: repoRoot }] }));
    const peerSessions = createSessions();
    const engines: ManagerEngine[] = [];
    const apps = [sessions, peerSessions].map(terminalSessions =>
      makeApp({ terminalSessions, onManagerEngine: engine => engines.push(engine) }));
    try {
      const manager = await engines[0]!.create({ instructions: 'Lead', projects: ['sales'], autonomous: true, runner: 'codex', cronMinutes: 0 });
      if ('error' in manager) throw Error(manager.error);
      const connect = async (app: typeof apps[number]) => {
        const response = await apiRequest(app, '/api/v1/workspace/managers/' + manager.id + '/connect-terminal',
          { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
        expect(response.status).toBe(200);
        return response.json() as Promise<{ kind: string; created?: boolean }>;
      };
      const results = await Promise.all(apps.map(connect));
      expect(results.filter(row => row.kind === 'terminal')).toHaveLength(1);
      expect(results.some(row => row.kind === 'waiting' || row.kind === 'external')).toBe(true);
      expect(commands).toHaveLength(1);
      const first = apps[results.findIndex(row => row.kind === 'terminal')]!;
      const second = apps[results.findIndex(row => row.kind !== 'terminal')]!;
      const send = (app: typeof first, text: string) => apiRequest(app, '/api/v1/workspace/managers/' + manager.id + '/messages',
        { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }) });
      expect((await send(first, 'East ledger')).status).toBe(200);
      expect((await send(second, 'West ledger')).status).toBe(200);
      const pending = new ManagerStore().messages(manager.id).filter(message => message.kind === 'user');
      expect(pending.map(message => [message.text, message.terminalDelivery?.status])).toEqual([
        ['East ledger', 'queued'], ['West ledger', 'queued'],
      ]);
      expect(pending[1]?.terminalDelivery?.generation).toBe(pending[0]?.terminalDelivery?.generation);
      ptys[0]!.exit();
      await vi.waitFor(() => expect(liveTerminalOwner(new ManagerStore().dir(manager.id))).toBeUndefined());
      expect(await connect(second)).toMatchObject({ kind: 'terminal', created: true });
      expect(commands).toHaveLength(2);
    } finally {
      peerSessions.dispose();
      sessions.dispose();
      await Promise.all(engines.map(engine => engine.shutdown()));
      vi.unstubAllEnvs();
    }
  });

  it.runIf(process.platform === 'linux')('opens one project owner for two screens and queues the first chat during launch', async () => {
    const home = join(repoRoot, 'home');
    vi.stubEnv('CEZ_HOME', home);
    mkdirSync(home);
    writeFileSync(join(home, 'config.json'), JSON.stringify({ projects: [{ id: 'sales', name: 'Sales', root: repoRoot }] }));
    let engine!: ManagerEngine;
    const app = makeApp({ onManagerEngine: created => { engine = created; } });
    try {
      const manager = await engine.create({ instructions: 'Lead', projects: ['sales'], autonomous: true, runner: 'codex', cronMinutes: 0 });
      if ('error' in manager) throw Error(manager.error);
      const route = '/api/v1/workspace/managers/' + manager.id;
      const connect = (body: Record<string, unknown> = {}) => apiRequest(app, route + '/connect-terminal', { method: 'POST',
        headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      expect(await (await connect({ shellRunner: 'opencode' })).json()).toEqual({ kind: 'ordinary' });
      expect(commands).toHaveLength(0);
      const previous = new ManagerStore();
      previous.updateState(manager.id, state => ({ ...state, sessionId: 'previous-chat', sessionKey: 'codex|' }));
      let startDaemon!: (path: string) => void;
      const socket = new Promise<string>(resolve => { startDaemon = resolve; });
      vi.mocked(codexDaemon.codexDaemonSocket).mockReturnValueOnce(socket);
      const opening = Promise.all([connect(), connect()]);
      try {
        await vi.waitFor(() => expect(commands).toHaveLength(1));
        expect(liveTerminalOwner(previous.dir(manager.id))).toBeUndefined();
      } finally { startDaemon(join(repoRoot, 'daemon.sock')); }
      const screens = await opening;
      const results = await Promise.all(screens.map(res => res.json() as Promise<{ created: boolean; session: { id: string } }>));
      expect(new Set(results.map(row => row.session.id)).size).toBe(1);
      expect(results.filter(row => row.created)).toHaveLength(1);
      expect(commands).toHaveLength(1);
      expect(commands[0]?.args).toEqual(['--remote', 'unix://' + join(repoRoot, 'terminal.sock'), '-C', repoRoot, '--sandbox', 'danger-full-access', '--ask-for-approval', 'never']);
      expect(spawned[0]?.cwd).toBe(repoRoot);
      expect(previous.state(manager.id).sessionId).toBe('previous-chat');
      expect((await apiRequest(app, route + '/messages', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: 'Please review the brief' }) })).status).toBe(200);
      expect(new ManagerStore().messages(manager.id).at(-1)).toMatchObject({ kind: 'user', terminalDelivery: { status: 'queued' } });
      ptys[0]?.exit();
      await vi.waitFor(() => expect(liveTerminalOwner(new ManagerStore().dir(manager.id))).toBeUndefined());
      const lease = claimTerminalOwner(new ManagerStore().dir(manager.id), 'sales', repoRoot, '/unused', vi.fn());
      try {
        lease.bind(randomUUID());
        expect(await (await connect()).json()).toEqual({ kind: 'external', generation: lease.generation });
        expect(commands).toHaveLength(1);
      } finally { lease.close(); }
    } finally { await engine.shutdown(); vi.unstubAllEnvs(); }
  });

  it.runIf(process.platform === 'linux').each(['daemon fails', 'editor exits'])('allows a fresh open when the %s during startup', async failure => {
    const home = join(repoRoot, 'home');
    vi.stubEnv('CEZ_HOME', home);
    mkdirSync(home);
    writeFileSync(join(home, 'config.json'), JSON.stringify({ projects: [{ id: 'sales', name: 'Sales', root: repoRoot }] }));
    let engine!: ManagerEngine;
    const app = makeApp({ onManagerEngine: created => { engine = created; } });
    try {
      const manager = await engine.create({ instructions: 'Lead', projects: ['sales'], autonomous: true, runner: 'codex', cronMinutes: 0 });
      if ('error' in manager) throw Error(manager.error);
      const route = '/api/v1/workspace/managers/' + manager.id;
      let finish!: () => void;
      vi.mocked(codexDaemon.codexDaemonSocket).mockReturnValueOnce(new Promise((resolve, reject) => {
        finish = () => failure === 'daemon fails' ? reject(new Error('Fixture daemon could not start')) : resolve(join(repoRoot, 'daemon.sock'));
      }));
      const connect = () => apiRequest(app, route + '/connect-terminal', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
      });
      const opening = connect();
      try {
        await vi.waitFor(() => expect(commands).toHaveLength(1));
        if (failure === 'editor exits') ptys[0]!.exit();
      } finally { finish(); }
      const refused = await opening;
      expect(refused.status).toBe(409);
      if (failure === 'daemon fails') expect(await refused.json()).toMatchObject({ error: 'Fixture daemon could not start' });
      const state = await (await apiRequest(app, route + '/native-terminal')).json() as { sessions: Array<{ exitCode: number | null }> };
      expect(state.sessions.filter(session => session.exitCode === null)).toEqual([]);
      expect(await (await connect()).json()).toMatchObject({ kind: 'terminal', created: true });
      ptys[1]!.exit();
    } finally { await engine.shutdown(); vi.unstubAllEnvs(); }
  });

  it.runIf(process.platform === 'linux')('a message for a closed Codex terminal starts nothing; the owner\'s Start resumes the same thread', async () => {
    const home = join(repoRoot, 'home');
    vi.stubEnv('CEZ_HOME', home);
    mkdirSync(home);
    writeFileSync(join(home, 'config.json'), JSON.stringify({ projects: [{ id: 'sales', name: 'Sales', root: repoRoot }] }));
    mkdirSync(join(repoRoot, '.codex'));
    writeFileSync(join(repoRoot, '.codex/hooks.json'), JSON.stringify({ hooks: { SessionStart: [
      { hooks: [{ type: 'command', command: hookCommand() }] },
    ] } }));
    let engine!: ManagerEngine;
    const app = makeApp({ onManagerEngine: created => { engine = created; } });
    try {
      const manager = await engine.create({ instructions: 'Lead', projects: ['sales'], autonomous: true, runner: 'codex', cronMinutes: 0 });
      if ('error' in manager) throw Error(manager.error);
      const records = new ManagerStore();
      const owner = claimTerminalOwner(records.dir(manager.id), 'sales', repoRoot, join(repoRoot, 'daemon.sock'), vi.fn(), { args: [] });
      const previousThread = randomUUID();
      owner.bind(previousThread, 'fixture-policy');
      owner.close();
      engine.send(manager.id, 'Finish the approved work');
      // Cezar never starts a manager session on its own (spec 2026-12-08-terminal-only-managers rule 6).
      await new Promise(resolve => setTimeout(resolve, 200));
      expect(commands).toHaveLength(0);
      const response = await apiRequest(app, '/api/v1/workspace/managers/' + manager.id + '/connect-terminal', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
      });
      expect(await response.json()).toMatchObject({ kind: 'terminal', created: true });
      expect(commands).toHaveLength(1);
      expect(commands[0]?.args.slice(-2)).toEqual(['resume', previousThread]);
      // Held for the session's recap, not queued for the closed one.
      const held = records.messages(manager.id).at(-1);
      expect(held).toMatchObject({ text: 'Finish the approved work', terminalDelivery: { status: 'queued' } });
      expect(held?.kind === 'user' && held.terminalDelivery?.generation).toBeFalsy();
      expect(records.state(manager.id).held?.map(item => item.text)).toContain('Finish the approved work');
    } finally { ptys[0]?.exit(); await engine.shutdown(); vi.unstubAllEnvs(); }
  });

  it('the Workspace shell of an opted-out Workspace manager installs no folder hooks', async () => {
    vi.stubEnv('CEZ_HOME', join(repoRoot, 'home'));
    vi.stubEnv('CEZ_WORKSPACE_DIR', join(repoRoot, 'workspace'));
    let engine!: ManagerEngine;
    try {
      makeApp({ onManagerEngine: (created) => { engine = created; } });
      const id = (await engine.ensureWorkspaceManager())!;
      await engine.shutdown();
      rmSync(join(repoRoot, 'workspace', '.claude'), { recursive: true, force: true });
      rmSync(join(repoRoot, 'workspace', '.codex'), { recursive: true, force: true });
      vi.stubEnv('CEZ_WORKSPACE_MANAGER', '0');
      const app = makeApp({ onManagerEngine: (created) => { engine = created; } });
      const opened = await apiRequest(app, `/api/v1/workspace/managers/${id}/shell`, { method: 'POST', body: JSON.stringify({}), headers: { 'content-type': 'application/json' } });
      expect(opened.status).toBe(201);
      expect(spawned[0]?.cwd).toBe(join(repoRoot, 'workspace'));
      expect(existsSync(join(repoRoot, 'workspace', '.claude', 'settings.local.json'))).toBe(false);
      expect(existsSync(join(repoRoot, 'workspace', '.codex', 'hooks.json'))).toBe(false);
    } finally { ptys[0]?.exit(); await engine?.shutdown(); vi.unstubAllEnvs(); }
  });

  it('shell route opens in the home; refused for project managers', async () => {
    vi.stubEnv('CEZ_HOME', join(repoRoot, 'home'));
    vi.stubEnv('CEZ_WORKSPACE_DIR', join(repoRoot, 'workspace'));
    let engine!: ManagerEngine;
    try {
      const app = makeApp({ onManagerEngine: (created) => { engine = created; } });
      const id = (await engine.ensureWorkspaceManager())!;
      const path = `/api/v1/workspace/managers/${id}/shell`;
      expect(await (await apiRequest(app, path)).json()).toMatchObject({ available: true, sessions: [] });
      expect(await (await apiRequest(app, path, { headers: { 'x-cezar-manager-agent': 'x' } })).json())
        .toMatchObject({ available: false, reason: 'Terminals are only available to the workspace owner.' });
      const opened = await apiRequest(app, path, { method: 'POST', body: JSON.stringify({}), headers: { 'content-type': 'application/json' } });
      expect(opened.status).toBe(201);
      const { id: sessionId } = await opened.json() as { id: string };
      expect(spawned[0]?.cwd).toBe(join(repoRoot, 'workspace'));
      expect((await (await apiRequest(app, path)).json() as { sessions: Array<{ id: string }> }).sessions.map((session) => session.id)).toEqual([sessionId]);
      // Its output, input and resize go through the manager's terminal session routes.
      ptys[0]?.emit('shell output');
      const native = `/api/v1/workspace/managers/${id}/native-terminal/${sessionId}`;
      expect(await (await apiRequest(app, `${native}/output`)).json()).toMatchObject({ data: 'shell output' });
      // The shell is not the manager's session tab.
      expect((await (await apiRequest(app, `/api/v1/workspace/managers/${id}/native-terminal`)).json() as { sessions: unknown[] }).sessions).toEqual([]);
      // A manager's own tool never stops it.
      expect((await apiRequest(app, `${path}/${sessionId}`, { method: 'DELETE', headers: { 'x-cezar-manager-agent': 'x' } })).status).toBe(409);
      expect(ptys[0]?.killed).toBe(0);
      expect(await (await apiRequest(app, `${path}/${sessionId}`, { method: 'DELETE' })).json()).toEqual({ stopped: true });
      expect(ptys[0]?.killed).toBeGreaterThan(0);

      const project = await engine.create({ instructions: 'Lead', projects: 'all', autonomous: true, cronMinutes: 0 });
      if ('error' in project) throw project;
      const refused = await apiRequest(app, `/api/v1/workspace/managers/${project.id}/shell`, { method: 'POST', body: JSON.stringify({}), headers: { 'content-type': 'application/json' } });
      expect(refused.status).toBe(409);
      expect(await refused.json()).toEqual({ error: "Only the Workspace manager has a shell here. Open a project manager's shell from its project." });
      expect((await apiRequest(app, `/api/v1/workspace/managers/missing/shell`)).status).toBe(404);
      expect(spawned).toHaveLength(1);
    } finally { ptys[0]?.exit(); await engine?.shutdown(); vi.unstubAllEnvs(); }
  });

  it('Stop refuses: a manager session is stopped in its terminal', async () => {
    vi.stubEnv('CEZ_HOME', join(repoRoot, 'home'));
    let engine!: ManagerEngine;
    try {
      const app = makeApp({ onManagerEngine: (created) => { engine = created; } });
      const manager = await engine.create({ instructions: 'Lead', projects: 'all', autonomous: true, cronMinutes: 0 });
      if ('error' in manager) throw manager;
      const stopped = await apiRequest(app, `/api/v1/workspace/managers/${manager.id}/stop`, { method: 'POST' });
      expect(stopped.status).toBe(409);
      expect(await stopped.json()).toEqual({ error: 'Stop it in its terminal.' });
      expect((await apiRequest(app, '/api/v1/workspace/managers/missing/stop', { method: 'POST' })).status).toBe(404);
    } finally { await engine?.shutdown(); vi.unstubAllEnvs(); }
  });

  it('the old open-the-saved-chat route is gone (404); nothing resumes a headless session', async () => {
    vi.stubEnv('CEZ_HOME', join(repoRoot, 'home'));
    let engine!: ManagerEngine;
    try {
      const app = makeApp({ onManagerEngine: (created) => { engine = created; } });
      const manager = await engine.create({ instructions: 'Lead', projects: 'all', autonomous: true, cronMinutes: 0 });
      if ('error' in manager) throw manager;
      new ManagerStore().updateState(manager.id, (state) => ({ ...state, sessionId: 'chat-fixture', sessionKey: 'claude|' }));
      const path = `/api/v1/workspace/managers/${manager.id}/native-terminal`;
      expect((await apiRequest(app, path, { method: 'POST' })).status).toBe(404);
      expect((await apiRequest(app, `${path}?fullAccess=1`, { method: 'POST' })).status).toBe(404);
      expect(commands).toHaveLength(0);
    } finally { await engine?.shutdown(); vi.unstubAllEnvs(); }
  });

  describe.runIf(process.platform === 'linux')('a plain claude in the home', () => {
    let account: string;
    let disposers: Array<() => void>;
    let servers: ServerType[];
    let children: ChildProcess[];
    beforeEach(() => {
      const home = join(repoRoot, 'home');
      account = join(repoRoot, 'account');
      mkdirSync(home);
      mkdirSync(account);
      writeFileSync(join(home, 'config.json'), JSON.stringify({ projects: [{ id: 'sales', name: 'Sales', root: repoRoot }] }));
      const bin = join(repoRoot, 'claude');
      writeFileSync(bin, '#!/bin/sh\n[ "$1" = agents ] && [ "$2" = --json ] && cat "$CLAUDE_CONFIG_DIR/endpoints.json"\n', { mode: 0o700 });
      vi.stubEnv('CEZ_HOME', home);
      vi.stubEnv('CEZ_CLAUDE_BIN', bin);
      vi.stubEnv('CLAUDE_CONFIG_DIR', account);
      disposers = [];
      servers = [];
      children = [];
    });
    afterEach(async () => {
      for (const child of children) child.kill();
      for (const dispose of disposers.splice(0)) dispose();
      await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve))));
      vi.unstubAllEnvs();
    });

    /** `claude agents --json` lists these interactive sessions in the home. */
    const foreground = (...rows: Array<[pid: number, session: string]>) => writeFileSync(join(account, 'endpoints.json'),
      JSON.stringify(rows.map(([pid, sessionId]) => ({ kind: 'interactive', pid, sessionId, cwd: repoRoot }))));
    const live = () => {
      const child = spawn('sleep', ['60']);
      children.push(child);
      return child;
    };
    const cockpit = async () => {
      let engine!: ManagerEngine;
      const own: Array<() => void> = [];
      const app = makeApp({ onManagerEngine: created => { engine = created; }, onDispose: dispose => { own.push(dispose); disposers.push(dispose); } });
      const port = await new Promise<number>(resolve => { servers.push(serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' }, info => resolve(info.port))); });
      vi.stubEnv('CEZ_API_URL', `http://127.0.0.1:${port}`);
      return { app, engine, stop: async () => { for (const dispose of own) dispose(); await engine.shutdown(); } };
    };
    const hook = async (event: string, payload: object, pid: number) => {
      vi.spyOn(process, 'stdin', 'get').mockReturnValue(Readable.from([Buffer.from(JSON.stringify(payload))]) as typeof process.stdin);
      let stdout = '';
      const log = vi.spyOn(console, 'log').mockImplementation((text: string) => { stdout += text + '\n'; });
      try {
        const code = await runClaudeHook([event], { pid: () => pid });
        return { code, context: stdout ? JSON.parse(stdout).hookSpecificOutput.additionalContext as string : undefined };
      } finally { log.mockRestore(); }
    };
    const start = (session: string, pid: number, source = 'startup') => hook('adopt', { session_id: session, cwd: repoRoot, source }, pid);
    const created = async (engine: ManagerEngine) => {
      const manager = await engine.create({ instructions: 'Lead', projects: ['sales'], autonomous: true, runner: 'claude', cronMinutes: 0 });
      if ('error' in manager) throw Error(manager.error);
      return manager;
    };

    it('the second session gets the holder copy; after the holder pid dies, the next adopts', async () => {
      const { engine } = await cockpit();
      const manager = await created(engine);
      const [first, second] = [live(), live()];
      const [one, two] = [randomUUID(), randomUUID()];
      foreground([first.pid!, one], [second.pid!, two]);
      expect((await start(one, first.pid!)).context).toContain('You are "Manager"');
      expect(engine.sessionLocation(manager.id)).toEqual({ where: 'external', pid: first.pid });
      expect(await start(two, second.pid!)).toEqual({ code: 0,
        context: `This session is not the Manager manager: another terminal holds it (pid ${first.pid}).` });
      // The holder's hooks still reach the cockpit; the second session's go nowhere.
      expect(await hook('stop', { session_id: two, cwd: repoRoot, last_assistant_message: 'Hi.' }, second.pid!)).toEqual({ code: 0, context: undefined });
      first.kill('SIGKILL');
      await once(first, 'exit');
      expect((await start(two, second.pid!)).context).toContain('You are "Manager"');
      expect(engine.sessionLocation(manager.id)).toEqual({ where: 'external', pid: second.pid });
    });

    it('once the holder process exits, no session holds the manager and a sent message waits for the next one', async () => {
      const { engine } = await cockpit();
      const manager = await created(engine);
      const holder = live();
      const session = randomUUID();
      foreground([holder.pid!, session]);
      expect((await start(session, holder.pid!)).context).toContain('You are "Manager"');
      holder.kill('SIGKILL');
      await once(holder, 'exit');
      expect(engine.sessionLocation(manager.id)).toBeUndefined();
      expect(engine.send(manager.id, 'Codeword: marmalade')).toBe(true);
      const summary = await engine.summary(manager.id);
      expect(summary?.session).toBeUndefined();
      expect(summary?.waiting).toBe(1);
    });

    it('settings change while an adopted claude holds the manager; they apply to the next session', async () => {
      const { app, engine } = await cockpit();
      const manager = await created(engine);
      const holder = live();
      const session = randomUUID();
      foreground([holder.pid!, session]);
      expect((await start(session, holder.pid!)).context).toContain('You are "Manager"');
      const patched = await apiRequest(app, '/api/v1/workspace/managers/' + manager.id, { method: 'PATCH',
        headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: 'haiku', cronMinutes: 30 }) });
      expect(patched.status).toBe(200);
      expect(new ManagerStore().get(manager.id)).toMatchObject({ model: 'haiku', cronMinutes: 30 });
    });

    it('the sweep reaps an adopted claude whose process died: lease freed, session ended, a stale busy record is not a turn', async () => {
      const { engine, stop } = await cockpit();
      try {
        const manager = await created(engine);
        const holder = live();
        const session = randomUUID();
        foreground([holder.pid!, session]);
        expect((await start(session, holder.pid!)).context).toContain('You are "Manager"');
        mkdirSync(join(account, 'sessions'), { recursive: true });
        writeFileSync(join(account, 'sessions', `${holder.pid}.json`),
          JSON.stringify({ pid: holder.pid, kind: 'interactive', cwd: repoRoot, sessionId: session, status: 'busy' }));
        expect(engine.activeTurnCount()).toBe(1);
        const dir = new ManagerStore().dir(manager.id);
        expect(managerLeaseHeld(dir)).toBe(true);
        const ended = vi.spyOn(engine, 'sessionEnded');
        holder.kill('SIGKILL');
        await once(holder, 'exit');
        // The record still reads busy, but a dead process has no turn in flight.
        expect(engine.activeTurnCount()).toBe(0);
        engine.start();
        await vi.waitFor(() => expect(ended).toHaveBeenCalledWith(manager.id), { timeout: 8_000, interval: 200 });
        expect(managerLeaseHeld(dir)).toBe(false);
      } finally { await stop(); }
    }, 15_000);

    it('a plain claude in workspaceDir adopts the Workspace manager', async () => {
      const workspace = join(repoRoot, 'workspace');
      vi.stubEnv('CEZ_WORKSPACE_DIR', workspace);
      const { engine } = await cockpit();
      const id = (await engine.ensureWorkspaceManager())!;
      expect(readFileSync(join(workspace, '.claude', 'settings.local.json'), 'utf8')).toContain('manager hook claude adopt');
      const claude = live();
      const session = randomUUID();
      writeFileSync(join(account, 'endpoints.json'), JSON.stringify([{ kind: 'interactive', pid: claude.pid, sessionId: session, cwd: workspace }]));
      const { context } = await hook('adopt', { session_id: session, cwd: workspace, source: 'startup' }, claude.pid!);
      expect(context).toContain('You are "Workspace", the Workspace manager.');
      expect(context).toContain(`Plan files are in ${join(new ManagerStore().dir(id), 'records', 'plans')}`);
      expect(engine.sessionLocation(id)).toEqual({ where: 'external', pid: claude.pid });
      // Another folder is not the Workspace manager's home.
      expect(await hook('adopt', { session_id: randomUUID(), cwd: join(workspace, '..'), source: 'startup' }, claude.pid!)).toEqual({ code: 0, context: undefined });
    });

    it('a claude session in a codex manager\'s home becomes its agent, and drops a model it cannot run', async () => {
      const { engine } = await cockpit();
      const manager = await engine.create({ instructions: 'Lead', projects: ['sales'], autonomous: true, runner: 'codex', model: 'gpt-6.2-sol', cronMinutes: 0 });
      if ('error' in manager) throw Error(manager.error);
      // Both agents' hooks are in the home whichever agent the manager runs.
      expect(readFileSync(join(repoRoot, '.claude', 'settings.local.json'), 'utf8')).toContain('manager hook claude adopt');
      expect(readFileSync(join(repoRoot, '.codex', 'hooks.json'), 'utf8')).toContain(hookCommand('context'));
      const claude = live();
      const session = randomUUID();
      // Not yet proven in the foreground: the manager stays on Codex.
      foreground();
      expect((await start(session, claude.pid!)).context).toBeUndefined();
      expect(new ManagerStore().get(manager.id)).toMatchObject({ runner: 'codex', model: 'gpt-6.2-sol' });
      foreground([claude.pid!, session]);
      expect((await start(session, claude.pid!)).context).toContain('You are "Manager"');
      const stored = new ManagerStore();
      expect(stored.get(manager.id)).toMatchObject({ runner: 'claude' });
      expect(stored.get(manager.id)).not.toHaveProperty('model');
      expect(stored.messages(manager.id).filter(message => message.kind === 'notice').map(message => 'text' in message && message.text))
        .toContain(`Switched to Claude because a Claude session started in ${repoRoot}.`);
      expect(engine.sessionLocation(manager.id)).toEqual({ where: 'external', pid: claude.pid });
    });

    it('a claude session never switches a manager another session holds', async () => {
      const { engine } = await cockpit();
      const manager = await engine.create({ instructions: 'Lead', projects: ['sales'], autonomous: true, runner: 'codex', cronMinutes: 0 });
      if ('error' in manager) throw Error(manager.error);
      const holder = claimTerminalOwner(new ManagerStore().dir(manager.id), 'sales', repoRoot, join(repoRoot, 'daemon.sock'), vi.fn());
      try {
        const claude = live();
        const session = randomUUID();
        foreground([claude.pid!, session]);
        expect((await start(session, claude.pid!)).context).toBe(`This session is not the Manager manager: another terminal holds it (pid ${process.pid}).`);
        expect(new ManagerStore().get(manager.id)).toMatchObject({ runner: 'codex' });
      } finally { holder.close(); }
    });

    it('adopt returns the recap; resume source omits history', async () => {
      const { engine } = await cockpit();
      const manager = await created(engine);
      const records = new ManagerStore();
      records.persistMessage(manager.id, { kind: 'assistant', id: randomUUID(), text: 'Shipped the weekly report.', at: new Date().toISOString(),
        seq: records.nextSeq(manager.id), turn: 'chat', commands: [], streaming: false });
      const claude = live();
      const [fresh, resumed] = [randomUUID(), randomUUID()];
      foreground([claude.pid!, fresh]);
      const context = (await start(fresh, claude.pid!)).context!;
      const tool = join(records.dir(manager.id), 'terminal', 'cez-manager');
      expect(context).toContain('Recent chat, oldest first:\nManager: Shipped the weekly report.');
      expect(context).toContain(`${tool}' inbox read <ticket>`);
      expect(context).toContain('No plan is approved. You are planning with the client.');
      // One role: the recap replaces the old SessionStart charter.
      expect(context.split('You are "Manager"')).toHaveLength(2);
      foreground([claude.pid!, resumed]);
      const again = (await start(resumed, claude.pid!, 'resume')).context!;
      expect(again).toContain('You are "Manager"');
      expect(again).not.toContain('Recent chat');
    });

    it('re-adopt after restart delivers no held item twice', async () => {
      const before = await cockpit();
      const manager = await created(before.engine);
      before.engine.holdForSession(manager.id, { kind: 'attention', text: 'CI failed on main', ledger: 'attention:ci' });
      const claude = live();
      const session = randomUUID();
      foreground([claude.pid!, session]);
      expect((await start(session, claude.pid!)).context).toContain('attention: CI failed on main');
      const stop = () => hook('stop', { session_id: session, cwd: repoRoot, last_assistant_message: 'On it.' }, claude.pid!);
      // The session's next call confirms the recap reached it.
      expect(await stop()).toEqual({ code: 0, context: undefined });
      expect(new ManagerStore().state(manager.id).held ?? []).toEqual([]);
      await before.stop();

      const after = await cockpit();
      expect(after.engine.sessionLocation(manager.id)).toBeUndefined();
      // The next hook event re-adopts the open session without a new recap.
      expect(await stop()).toEqual({ code: 0, context: undefined });
      expect(after.engine.sessionLocation(manager.id)).toEqual({ where: 'external', pid: claude.pid });
      expect(new ManagerStore().state(manager.id).held ?? []).toEqual([]);
      await after.stop();
    });

    it('an idle session waiting through a cockpit restart re-adopts once the cockpit is back, with no owner input', async () => {
      const before = await cockpit();
      const manager = await created(before.engine);
      const claude = live();
      const session = randomUUID();
      foreground([claude.pid!, session]);
      expect((await start(session, claude.pid!)).context).toContain('You are "Manager"');
      vi.spyOn(process, 'stdin', 'get').mockReturnValue(Readable.from([Buffer.from(JSON.stringify({ session_id: session, cwd: repoRoot }))]) as typeof process.stdin);
      const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        const waiting = runClaudeHook(['wait'], { pid: () => claude.pid! });
        await new Promise(resolve => setTimeout(resolve, 300));
        // The cockpit goes away entirely: its port answers nothing.
        await before.stop();
        const server = servers.at(-1)!;
        await new Promise(resolve => { server.close(resolve); (server as { closeAllConnections?: () => void }).closeAllConnections?.(); });
        await new Promise(resolve => setTimeout(resolve, 1_500));
        const after = await cockpit();
        try {
          await vi.waitFor(() => expect(after.engine.sessionLocation(manager.id)).toEqual({ where: 'external', pid: claude.pid }),
            { timeout: 12_000, interval: 200 });
          after.engine.holdForSession(manager.id, { kind: 'attention', text: 'A PR needs review', ledger: 'attention:pr' });
          expect(await waiting).toBe(2);
        } finally { await after.stop(); }
      } finally { quiet.mockRestore(); }
    }, 25_000);

    it('an idle session waiting through two cockpit restarts re-adopts after each one', async () => {
      const first = await cockpit();
      const manager = await created(first.engine);
      const claude = live();
      const session = randomUUID();
      foreground([claude.pid!, session]);
      expect((await start(session, claude.pid!)).context).toContain('You are "Manager"');
      vi.spyOn(process, 'stdin', 'get').mockReturnValue(Readable.from([Buffer.from(JSON.stringify({ session_id: session, cwd: repoRoot }))]) as typeof process.stdin);
      const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
      const goAway = async (gone: Awaited<ReturnType<typeof cockpit>>) => {
        await gone.stop();
        const server = servers.at(-1)!;
        await new Promise(resolve => { server.close(resolve); (server as { closeAllConnections?: () => void }).closeAllConnections?.(); });
      };
      try {
        const waiting = runClaudeHook(['wait'], { pid: () => claude.pid! });
        await new Promise(resolve => setTimeout(resolve, 300));
        await goAway(first);
        const second = await cockpit();
        await vi.waitFor(() => expect(second.engine.sessionLocation(manager.id)).toEqual({ where: 'external', pid: claude.pid }),
          { timeout: 12_000, interval: 200 });
        await goAway(second);
        const third = await cockpit();
        try {
          await vi.waitFor(() => expect(third.engine.sessionLocation(manager.id)).toEqual({ where: 'external', pid: claude.pid }),
            { timeout: 15_000, interval: 200 });
          third.engine.holdForSession(manager.id, { kind: 'attention', text: 'A PR needs review', ledger: 'attention:pr' });
          expect(await waiting).toBe(2);
        } finally { await third.stop(); }
      } finally { quiet.mockRestore(); }
    }, 40_000);

    const adoptRoute = (app: Awaited<ReturnType<typeof cockpit>>['app'], id: string, session: string, pid: number) =>
      apiRequest(app, `/api/v1/workspace/managers/${id}/claude-bridge`, { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'adopt', session, pid, cwd: repoRoot, source: 'startup' }) });
    const confirmRoute = (app: Awaited<ReturnType<typeof cockpit>>['app'], id: string, session: string) => {
      const binding = JSON.parse(readFileSync(join(new ManagerStore().dir(id), 'terminal', 'sessions', session + '.json'), 'utf8')) as { generation: string };
      const token = readFileSync(join(new ManagerStore().dir(id), 'terminal', binding.generation + '-claude-token'), 'utf8');
      return apiRequest(app, `/api/v1/workspace/managers/${id}/claude-bridge`, { method: 'POST',
        headers: { 'content-type': 'application/json', 'x-cezar-claude-screen': token },
        body: JSON.stringify({ action: 'recap', generation: binding.generation, session }) });
    };

    it('the SessionStart wait started beside adopt reaches the cockpit once the session is bound', async () => {
      const { engine } = await cockpit();
      const manager = await created(engine);
      const claude = live();
      const session = randomUUID();
      foreground([claude.pid!, session]);
      vi.spyOn(process, 'stdin', 'get').mockReturnValue(Readable.from([Buffer.from(JSON.stringify({ session_id: session, cwd: repoRoot }))]) as typeof process.stdin);
      const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
      const waiting = runClaudeHook(['wait'], { pid: () => claude.pid! });
      expect((await start(session, claude.pid!)).context).toContain('You are "Manager"');
      engine.holdForSession(manager.id, { kind: 'attention', text: 'A PR needs review', ledger: 'attention:pr' });
      expect(await waiting).toBe(2);
      quiet.mockRestore();
    });

    it('a lost adopt reply still delivers each held item exactly once', async () => {
      const { app, engine } = await cockpit();
      const manager = await created(engine);
      engine.holdForSession(manager.id, { kind: 'attention', text: 'CI failed on main', ledger: 'attention:ci' });
      const claude = live();
      const session = randomUUID();
      foreground([claude.pid!, session]);
      // The cockpit bound the session and built the recap, but the hook never got the reply.
      expect(await (await adoptRoute(app, manager.id, session, claude.pid!)).json()).toHaveProperty('text', expect.stringContaining('CI failed on main'));
      expect(new ManagerStore().state(manager.id).held).toHaveLength(1);
      // The hook asks again: the same item comes back, and its confirmation acknowledges it.
      expect((await start(session, claude.pid!)).context).toContain('attention: CI failed on main');
      expect(new ManagerStore().state(manager.id).held ?? []).toEqual([]);
      expect(new ManagerStore().state(manager.id).terminalWake).toBeUndefined();
    });

    it('a recap left unconfirmed by a restart is neither repeated as a wake nor lost', async () => {
      const before = await cockpit();
      const manager = await created(before.engine);
      before.engine.holdForSession(manager.id, { kind: 'attention', text: 'CI failed on main', ledger: 'attention:ci' });
      const claude = live();
      const session = randomUUID();
      foreground([claude.pid!, session]);
      expect(await (await adoptRoute(before.app, manager.id, session, claude.pid!)).json()).toHaveProperty('text', expect.stringContaining('CI failed on main'));
      const [first] = new ManagerStore().state(manager.id).held!;
      await before.stop();

      const after = await cockpit();
      expect(await hook('stop', { session_id: session, cwd: repoRoot, last_assistant_message: 'On it.' }, claude.pid!)).toEqual({ code: 0, context: undefined });
      after.engine.holdForSession(manager.id, { kind: 'attention', text: 'A PR needs review', ledger: 'attention:pr' });
      await vi.waitFor(() => expect(new ManagerStore().state(manager.id).terminalWake).toBeDefined());
      // The wake carries only the new item; the recap's stays with its confirmation.
      expect(new ManagerStore().state(manager.id).terminalWake?.held).not.toContain(first!.id);
      expect((await confirmRoute(after.app, manager.id, session)).status).toBe(200);
      expect(new ManagerStore().state(manager.id).held?.map(item => item.id)).not.toContain(first!.id);
      await after.stop();
    });

    it('Start binds its own launch through the start token', async () => {
      const { app, engine } = await cockpit();
      const manager = await created(engine);
      const screen = await apiRequest(app, '/api/v1/workspace/managers/' + manager.id + '/connect-terminal', { method: 'POST',
        headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimentalClaude: true }) });
      expect(await screen.json()).toMatchObject({ kind: 'terminal', created: true });
      const other = live();
      const [launched, plain] = [randomUUID(), randomUUID()];
      foreground([777, launched], [other.pid!, plain]);
      expect((await start(plain, other.pid!)).context).toBe(`This session is not the Manager manager: the Terminal tab holds it (pid 777).`);
      vi.stubEnv('CEZ_START_TOKEN', spawned[0]!.env.CEZ_START_TOKEN!);
      expect((await start(launched, 777)).context).toContain('You are "Manager"');
      expect(engine.sessionLocation(manager.id)).toEqual({ where: 'cockpit', pid: 777 });
      expect((await engine.summary(manager.id))?.session).toEqual({ where: 'cockpit', pid: 777 });
      ptys[0]?.exit();
    });

    it('Continue last conversation resumes the saved Claude session; with none saved it opens nothing', async () => {
      const { app, engine } = await cockpit();
      const manager = await created(engine);
      const connect = (body: object) => apiRequest(app, '/api/v1/workspace/managers/' + manager.id + '/connect-terminal', { method: 'POST',
        headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      expect((await connect({ fresh: true, resume: true })).status).toBe(400);
      expect(await (await connect({ experimentalClaude: true, resume: true })).json())
        .toEqual({ kind: 'waiting', reason: 'There is no earlier conversation to continue. Press Start for a new one.' });
      expect(commands).toHaveLength(0);
      const saved = randomUUID();
      const dir = new ManagerStore().dir(manager.id);
      mkdirSync(join(dir, 'terminal'), { recursive: true });
      writeFileSync(join(dir, 'terminal/claude-session.json'), JSON.stringify({ binding: 'b', session: saved, resumable: true, generation: 'g',
        root: repoRoot, projectId: 'sales' }));
      expect(await (await connect({ experimentalClaude: true, resume: true })).json()).toMatchObject({ kind: 'terminal', created: true });
      expect(commands[0]?.args).toEqual(expect.arrayContaining(['--resume', saved]));
      ptys[0]?.exit();
    });

    it('Start opens a fresh Claude conversation even with one saved', async () => {
      const { app, engine } = await cockpit();
      const manager = await created(engine);
      const dir = new ManagerStore().dir(manager.id);
      mkdirSync(join(dir, 'terminal'), { recursive: true });
      writeFileSync(join(dir, 'terminal/claude-session.json'), JSON.stringify({ binding: 'b', session: randomUUID(), resumable: true, generation: 'g',
        root: repoRoot, projectId: 'sales' }));
      const screen = await apiRequest(app, '/api/v1/workspace/managers/' + manager.id + '/connect-terminal', { method: 'POST',
        headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimentalClaude: true, fresh: true }) });
      expect(await screen.json()).toMatchObject({ kind: 'terminal', created: true });
      expect(commands[0]?.args).not.toContain('--resume');
      expect((await engine.summary(manager.id))?.home).toBe(repoRoot);
      ptys[0]?.exit();
    });

    const restartOn = (app: Awaited<ReturnType<typeof cockpit>>['app'], id: string, body: object) => apiRequest(app, '/api/v1/workspace/managers/' + id + '/restart-on',
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

    it('restart-on closes the Start session and opens a fresh one on the other agent through Start', async () => {
      const { app, engine } = await cockpit();
      const manager = await created(engine);
      // An earlier Codex conversation in the home: Restart starts a new one, never resumes it.
      const earlier = claimTerminalOwner(new ManagerStore().dir(manager.id), 'sales', repoRoot, join(repoRoot, 'daemon.sock'), vi.fn(), { args: [] });
      earlier.bind(randomUUID(), 'fixture-policy');
      earlier.close();
      const screen = await apiRequest(app, '/api/v1/workspace/managers/' + manager.id + '/connect-terminal', { method: 'POST',
        headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimentalClaude: true }) });
      const claudeTab = (await screen.json() as { session: { id: string } }).session.id;
      const response = await restartOn(app, manager.id, { runner: 'codex' });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ id: manager.id, runner: 'codex', opened: true });
      expect(sessions.get(claudeTab)).toBeNull();
      expect(commands).toHaveLength(2);
      expect(commands[1]?.args).toContain('--remote');
      expect(commands[1]?.args).not.toContain('resume');
      expect(engine.hasNativeChat(manager.id)).toBe(false);
      ptys[1]?.exit();
    });

    it('restart-on Claude on an unverified Claude Code switches the agent and says the session did not open', async () => {
      const { app, engine } = await cockpit();
      const manager = await engine.create({ instructions: 'Lead', projects: ['sales'], autonomous: true, runner: 'codex', cronMinutes: 0 });
      if ('error' in manager) throw Error(manager.error);
      // The fixture claude prints no version: not on the verified list, so Start needs the experimental terminal.
      const response = await restartOn(app, manager.id, { runner: 'claude' });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ runner: 'claude', opened: false,
        note: "Switched to Claude, but the session didn't open: this Claude Code version needs the experimental terminal. Open it from the Terminal tab." });
      expect(commands).toHaveLength(0);
    });

    it('restart-on refuses while a plain session holds the manager in the owner\'s terminal', async () => {
      const { app, engine } = await cockpit();
      const manager = await created(engine);
      const claude = live();
      const session = randomUUID();
      foreground([claude.pid!, session]);
      expect((await start(session, claude.pid!)).context).toContain('You are "Manager"');
      const response = await restartOn(app, manager.id, { runner: 'codex' });
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({ error: 'Close the Claude session in your terminal first.' });
      expect(commands).toHaveLength(0);
      expect(new ManagerStore().get(manager.id)).toMatchObject({ runner: 'claude' });
    });
  });

  describe.runIf(process.platform === 'linux')('a plain codex in the home', () => {
    let disposers: Array<() => void>;
    let servers: ServerType[];
    let children: ChildProcess[];
    let daemon: { close: () => Promise<void>; threads: Map<string, DaemonThread>; added: Array<{ threadId: string; clientUserMessageId: string; text: string }> };
    beforeEach(async () => {
      const home = join(repoRoot, 'home');
      mkdirSync(home);
      writeFileSync(join(home, 'config.json'), JSON.stringify({ projects: [{ id: 'sales', name: 'Sales', root: repoRoot }] }));
      vi.stubEnv('CEZ_HOME', home);
      disposers = [];
      servers = [];
      children = [];
      daemon = await codexDaemonFixture(join(repoRoot, 'daemon.sock'));
    });
    afterEach(async () => {
      for (const child of children) child.kill();
      for (const dispose of disposers.splice(0)) dispose();
      await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve))));
      await daemon.close();
      vi.unstubAllEnvs();
    });

    type DaemonThread = { cwd: string; createdAt: number; status?: string };
    /** Codex's shared daemon: it knows the loaded TUI threads, takes queued input and lists no turns. */
    async function codexDaemonFixture(path: string) {
      const threads = new Map<string, DaemonThread>();
      const added: Array<{ threadId: string; clientUserMessageId: string; text: string }> = [];
      const queued: Array<{ id: string; clientUserMessageId: string }> = [];
      const http = (await import('node:http')).createServer();
      const { WebSocketServer } = await import('ws');
      const wss = new WebSocketServer({ server: http });
      wss.on('connection', ws => ws.on('message', bytes => {
        const { id, method, params } = JSON.parse(bytes.toString());
        if (id === undefined) return;
        let result: unknown;
        if (method === 'initialize') result = {};
        else if (method === 'thread/loaded/list') result = { data: [...threads.keys()], nextCursor: null };
        else if (method === 'thread/read') {
          const thread = threads.get(params.threadId);
          if (!thread) { ws.send(JSON.stringify({ id, error: { message: 'thread not loaded' } })); return; }
          result = { thread: { id: params.threadId, cwd: thread.cwd, createdAt: thread.createdAt, originator: 'codex-tui', threadSource: 'user',
            parentThreadId: null, forkedFromId: null, status: { type: thread.status ?? 'idle' } } };
        } else if (method === 'thread/turns/list') result = { data: [], nextCursor: null };
        else if (method === 'thread/queue/list') result = { data: queued, nextCursor: null };
        else if (method === 'thread/queue/add') {
          const receipt = { id: randomUUID(), clientUserMessageId: params.clientUserMessageId };
          queued.push(receipt);
          added.push({ threadId: params.threadId, clientUserMessageId: params.clientUserMessageId, text: params.input[0].text });
          result = { queuedSubmission: receipt };
        } else { ws.send(JSON.stringify({ id, error: { message: 'unexpected ' + method } })); return; }
        ws.send(JSON.stringify({ id, result }));
      }));
      http.listen(path);
      await once(http, 'listening');
      return { threads, added, close: async () => {
        for (const ws of wss.clients) ws.terminate();
        wss.close();
        await new Promise<void>(resolve => http.close(() => resolve()));
      } };
    }

    const live = () => {
      const child = spawn('sleep', ['60']);
      children.push(child);
      return child;
    };
    const now = () => Math.floor(Date.now() / 1000);
    /** A home conversation loaded in the shared daemon, created `at` (epoch seconds). */
    const conversation = (at = now()) => {
      const thread = randomUUID();
      daemon.threads.set(thread, { cwd: repoRoot, createdAt: at });
      return thread;
    };
    /** A plain `codex` TUI: its process, then the thread it opens once it has started. */
    const tui = () => {
      const pid = live().pid!;
      return { pid, thread: conversation(now() + 1) };
    };
    const cockpit = async () => {
      let engine!: ManagerEngine;
      const own: Array<() => void> = [];
      const app = makeApp({ onManagerEngine: created => { engine = created; }, onDispose: dispose => { own.push(dispose); disposers.push(dispose); } });
      const port = await new Promise<number>(resolve => { servers.push(serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' }, info => resolve(info.port))); });
      vi.stubEnv('CEZ_API_URL', `http://127.0.0.1:${port}`);
      return { app, engine, stop: async () => { for (const dispose of own) dispose(); await engine.shutdown(); } };
    };
    /** Codex runs the SessionStart hook at the thread's first turn; `pids` are the TUIs working in the home. */
    const start = async (thread: string, pids: number[], source = 'startup') => {
      let stdout = '';
      const log = vi.spyOn(console, 'log').mockImplementation((text: string) => { stdout += text + '\n'; });
      try {
        const code = await codexSessionStart({ session_id: thread, cwd: repoRoot, source }, { pids: () => pids });
        return { code, context: stdout ? JSON.parse(stdout).hookSpecificOutput.additionalContext as string : undefined };
      } finally { log.mockRestore(); }
    };
    const created = async (engine: ManagerEngine) => {
      const manager = await engine.create({ instructions: 'Lead', projects: ['sales'], autonomous: true, runner: 'codex', cronMinutes: 0 });
      if ('error' in manager) throw Error(manager.error);
      return manager;
    };

    it('SessionStart in the home with no wrapper record adopts and returns the recap', async () => {
      const { app, engine } = await cockpit();
      const manager = await created(engine);
      const records = new ManagerStore();
      records.persistMessage(manager.id, { kind: 'assistant', id: randomUUID(), text: 'Shipped the weekly report.', at: new Date().toISOString(),
        seq: records.nextSeq(manager.id), turn: 'chat', commands: [], streaming: false });
      engine.holdForSession(manager.id, { kind: 'attention', text: 'CI failed on main', ledger: 'attention:ci' });
      // The home carries Codex's folder hooks from the moment the manager exists.
      expect(readFileSync(join(repoRoot, '.codex', 'hooks.json'), 'utf8')).toContain(hookCommand('context'));
      const codex = tui();
      const context = (await start(codex.thread, [codex.pid])).context!;
      expect(context).toContain('You are "Manager"');
      expect(context.split('You are "Manager"')).toHaveLength(2);
      expect(context).toContain('No plan is approved. You are planning with the client.');
      expect(context).toContain('attention: CI failed on main');
      expect(context).toContain('Recent chat, oldest first:\nManager: Shipped the weekly report.');
      const owner = liveTerminalOwner(records.dir(manager.id))!;
      expect(owner).toMatchObject({ plain: true, pid: codex.pid, threadId: codex.thread, socket: join(repoRoot, 'daemon.sock') });
      expect(context).toContain(join(records.dir(manager.id), 'terminal', owner.generation + '-cez-manager'));
      // Printed and confirmed: the item left, exactly once, and no wake repeats it.
      expect(new ManagerStore().state(manager.id).held ?? []).toEqual([]);
      expect(new ManagerStore().state(manager.id).terminalWake).toBeUndefined();
      expect(engine.sessionLocation(manager.id)).toEqual({ where: 'external', pid: codex.pid });
      // Start says where the session runs instead of opening a second one.
      const screen = await apiRequest(app, '/api/v1/workspace/managers/' + manager.id + '/connect-terminal', { method: 'POST',
        headers: { 'content-type': 'application/json' }, body: '{}' });
      expect(await screen.json()).toEqual({ kind: 'waiting', reason: `Running in your terminal (pid ${codex.pid})` });
      expect(commands).toHaveLength(0);
      // A resumed conversation is the manager too, without the chat replay.
      const again = (await start(codex.thread, [codex.pid], 'resume')).context!;
      expect(again).toContain('You are "Manager"');
      expect(again).not.toContain('Recent chat');
    });

    it('a plain codex in workspaceDir adopts the Workspace manager', async () => {
      const workspace = join(repoRoot, 'workspace');
      vi.stubEnv('CEZ_WORKSPACE_DIR', workspace);
      const { app, engine } = await cockpit();
      const id = (await engine.ensureWorkspaceManager())!;
      expect(readFileSync(join(workspace, '.codex', 'hooks.json'), 'utf8')).toContain(hookCommand('context'));
      const pid = live().pid!;
      const thread = randomUUID();
      daemon.threads.set(thread, { cwd: workspace, createdAt: now() + 1 });
      let stdout = '';
      const log = vi.spyOn(console, 'log').mockImplementation((text: string) => { stdout += text + '\n'; });
      try {
        expect(await codexSessionStart({ session_id: thread, cwd: workspace, source: 'startup' }, { pids: () => [pid] })).toBe(0);
      } finally { log.mockRestore(); }
      const context = JSON.parse(stdout).hookSpecificOutput.additionalContext as string;
      expect(context).toContain('You are "Workspace", the Workspace manager.');
      // The lease is keyed by the folder: the Workspace manager has no project.
      const owner = liveTerminalOwner(new ManagerStore().dir(id))!;
      expect(owner).toMatchObject({ plain: true, pid, threadId: thread, projectId: '', root: workspace });
      expect(engine.sessionLocation(id)).toEqual({ where: 'external', pid });
      const screen = await apiRequest(app, '/api/v1/workspace/managers/' + id + '/connect-terminal', { method: 'POST',
        headers: { 'content-type': 'application/json' }, body: '{}' });
      expect(await screen.json()).toEqual({ kind: 'waiting', reason: `Running in your terminal (pid ${pid})` });
      // The session's cez-manager passes the ownership check.
      const query = new URLSearchParams({ generation: owner.generation, threadId: thread, projectId: '' });
      expect((await apiRequest(app, `/api/v1/workspace/managers/${id}/terminal-owner?${query}`)).status).toBe(204);
    });

    it('a plain codex in a claude manager\'s home becomes its agent; the model survives only if codex can run it', async () => {
      const { engine } = await cockpit();
      const make = async (model: string) => {
        const manager = await engine.create({ instructions: 'Lead', projects: ['sales'], autonomous: true, runner: 'claude', model, cronMinutes: 0 });
        if ('error' in manager) throw Error(manager.error);
        return manager;
      };
      const manager = await make('opus');
      const codex = tui();
      expect((await start(codex.thread, [codex.pid])).context).toContain('You are "Manager"');
      const stored = new ManagerStore();
      expect(stored.get(manager.id)).toMatchObject({ runner: 'codex' });
      expect(stored.get(manager.id)).not.toHaveProperty('model');
      expect(stored.messages(manager.id).filter(message => message.kind === 'notice').map(message => 'text' in message && message.text))
        .toContain(`Switched to Codex because a Codex session started in ${repoRoot}.`);
      expect(engine.sessionLocation(manager.id)).toEqual({ where: 'external', pid: codex.pid });
    });

    it('a plain codex keeps a codex model on the switch, and never switches a manager another session holds', async () => {
      const { engine } = await cockpit();
      const manager = await engine.create({ instructions: 'Lead', projects: ['sales'], autonomous: true, runner: 'claude', model: 'gpt-6.2-sol', cronMinutes: 0 });
      if ('error' in manager) throw Error(manager.error);
      const holder = claimTerminalOwner(new ManagerStore().dir(manager.id), 'sales', repoRoot, join(repoRoot, 'daemon.sock'), vi.fn());
      const plain = tui();
      try {
        expect((await start(plain.thread, [plain.pid])).context).toBe(`This session is not the Manager manager: another terminal holds it (pid ${process.pid}).`);
        expect(new ManagerStore().get(manager.id)).toMatchObject({ runner: 'claude', model: 'gpt-6.2-sol' });
      } finally { holder.close(); }
      expect((await start(plain.thread, [plain.pid])).context).toContain('You are "Manager"');
      expect(new ManagerStore().get(manager.id)).toMatchObject({ runner: 'codex', model: 'gpt-6.2-sol' });
    });

    it('a second codex gets the holder copy', async () => {
      const { engine } = await cockpit();
      const manager = await created(engine);
      const first = tui();
      expect((await start(first.thread, [first.pid])).context).toContain('You are "Manager"');
      const second = tui();
      expect(await start(second.thread, [first.pid, second.pid])).toEqual({ code: 0,
        context: `This session is not the Manager manager: another terminal holds it (pid ${first.pid}).` });
      // /clear in the holder: the same TUI's new thread stays the manager.
      const cleared = conversation(now() + 2);
      expect((await start(cleared, [first.pid], 'clear')).context).toContain('You are "Manager"');
      expect(liveTerminalOwner(new ManagerStore().dir(manager.id))).toMatchObject({ pid: first.pid, threadId: cleared });
      // When the holder's process ends, the next launch becomes the manager.
      const holder = children[0]!;
      holder.kill('SIGKILL');
      await once(holder, 'exit');
      // In time the daemon unloads the ended TUI's conversations.
      daemon.threads.delete(first.thread);
      daemon.threads.delete(cleared);
      expect((await start(second.thread, [second.pid])).context).toContain('You are "Manager"');
      expect(liveTerminalOwner(new ManagerStore().dir(manager.id))).toMatchObject({ pid: second.pid, threadId: second.thread });
    });

    it('a session started outside the home cannot adopt or take over the manager', async () => {
      const { engine } = await cockpit();
      const manager = await created(engine);
      const dir = new ManagerStore().dir(manager.id);
      const ambiguous = `Cezar can't tell which codex here is the Manager manager. Close the other codex sessions in this folder and start again.`;
      // An idle codex in the home, and a `codex -C <home>` whose process works elsewhere, so the hook cannot see it.
      const home = tui();
      const stranger = conversation(now() + 2);
      expect((await start(stranger, [home.pid])).context).toBe(ambiguous);
      expect(liveTerminalOwner(dir)).toBeUndefined();
      daemon.threads.delete(stranger);
      // The home's own codex becomes the manager; a later outsider still cannot move it to its thread.
      expect((await start(home.thread, [home.pid])).context).toContain('You are "Manager"');
      const outsider = conversation(now() + 2);
      const holderCopy = `This session is not the Manager manager: another terminal holds it (pid ${home.pid}).`;
      expect((await start(outsider, [home.pid])).context).toBe(holderCopy);
      expect((await start(outsider, [home.pid], 'resume')).context).toBe(holderCopy);
      // A /clear rebind needs a conversation newer than the holder's, while the holder is not mid-turn.
      daemon.threads.get(home.thread)!.status = 'active';
      expect((await start(conversation(now() + 2), [home.pid], 'clear')).context).toBe(holderCopy);
      daemon.threads.get(home.thread)!.status = 'idle';
      expect((await start(conversation(now() - 60), [home.pid], 'clear')).context).toBe(holderCopy);
      expect(liveTerminalOwner(dir)).toMatchObject({ pid: home.pid, threadId: home.thread });
    });

    it('the only codex in the home holds a thread only when it started before it; two need the owner to choose', async () => {
      const { engine } = await cockpit();
      const manager = await created(engine);
      const dir = new ManagerStore().dir(manager.id);
      // A conversation opened before this codex started is not its own, unless it resumed it.
      const pid = live().pid!;
      const older = conversation(now() - 120);
      expect(await start(older, [pid])).toEqual({ code: 0, context: undefined });
      expect(liveTerminalOwner(dir)).toBeUndefined();
      expect((await start(older, [pid], 'resume')).context).toContain('You are "Manager"');
      expect(liveTerminalOwner(dir)).toMatchObject({ pid, threadId: older });
      children[0]!.kill('SIGKILL');
      await once(children[0]!, 'exit');
      daemon.threads.delete(older);
      // Two codex in the home with no proof which one opened the thread: neither is guessed.
      const [first, second] = [tui(), tui()];
      expect((await start(second.thread, [first.pid, second.pid])).context)
        .toBe(`Cezar can't tell which codex here is the Manager manager. Close the other codex sessions in this folder and start again.`);
      expect(liveTerminalOwner(dir)).toBeUndefined();
    });

    it('a cockpit message reaches the adopted thread through the daemon with its id', async () => {
      const { engine } = await cockpit();
      const manager = await created(engine);
      const codex = tui();
      expect((await start(codex.thread, [codex.pid])).context).toContain('You are "Manager"');
      const messageId = randomUUID();
      expect(engine.send(manager.id, 'Please review the brief', [], undefined, messageId)).toBe(true);
      // The cockpit's 2 s tick retries a sync that met another on the delivery lock; this test starts no tick.
      await vi.waitFor(() => {
        engine.terminalChanged(manager.id);
        expect(daemon.added).toEqual([{ threadId: codex.thread, clientUserMessageId: messageId, text: 'Please review the brief' }]);
      }, { timeout: 5000, interval: 200 });
      await vi.waitFor(() => expect(new ManagerStore().message(manager.id, messageId)).toMatchObject({ terminalDelivery: { status: 'accepted', threadId: codex.thread } }));
    });

    it('a cockpit restart re-adopts the open session at its next Stop, with no recap twice', async () => {
      const before = await cockpit();
      const manager = await created(before.engine);
      const dir = new ManagerStore().dir(manager.id);
      const codex = tui();
      await start(codex.thread, [codex.pid]);
      const { generation } = liveTerminalOwner(dir)!;
      await before.stop();
      expect(managerLeaseHeld(dir)).toBe(false);

      const after = await cockpit();
      after.engine.holdForSession(manager.id, { kind: 'attention', text: 'A PR needs review', ledger: 'attention:pr' });
      vi.spyOn(process, 'stdin', 'get').mockReturnValue(Readable.from([Buffer.from(JSON.stringify({ hook_event_name: 'Stop', session_id: codex.thread,
        cwd: repoRoot, turn_id: 'turn-1', stop_hook_active: true, last_assistant_message: 'On it.' }))]) as typeof process.stdin);
      expect(await runTerminalCommand(['stop'])).toBe(0);
      expect(managerLeaseHeld(dir)).toBe(true);
      expect(liveTerminalOwner(dir)).toMatchObject({ generation, plain: true, pid: codex.pid, threadId: codex.thread });
      // The held item goes to the open session as one wake through the daemon.
      await vi.waitFor(() => {
        after.engine.terminalChanged(manager.id);
        expect(daemon.added.map(entry => entry.text).join('\n')).toContain('A PR needs review');
      }, { timeout: 5000, interval: 200 });
      await after.stop();
    });

    it('a recap left unconfirmed by a restart is neither repeated as a wake nor lost', async () => {
      const before = await cockpit();
      const manager = await created(before.engine);
      before.engine.holdForSession(manager.id, { kind: 'attention', text: 'CI failed on main', ledger: 'attention:ci' });
      const codex = tui();
      const route = (app: Awaited<ReturnType<typeof cockpit>>['app'], body: object) => apiRequest(app, `/api/v1/workspace/managers/${manager.id}/codex-adopt`,
        { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      // The cockpit adopted the session and built the recap, but the hook never confirmed printing it.
      const adopted = await (await route(before.app, { action: 'adopt', session: codex.thread, cwd: repoRoot, pids: [codex.pid], source: 'startup' })).json() as { generation: string; text: string };
      expect(adopted.text).toContain('CI failed on main');
      const [first] = new ManagerStore().state(manager.id).held!;
      await before.stop();

      const after = await cockpit();
      after.engine.holdForSession(manager.id, { kind: 'attention', text: 'A PR needs review', ledger: 'attention:pr' });
      await vi.waitFor(() => {
        after.engine.terminalChanged(manager.id);
        expect(daemon.added.map(entry => entry.text).join('\n')).toContain('A PR needs review');
      }, { timeout: 5000, interval: 200 });
      // The wake carries only the new item; the recap's stays with its confirmation.
      expect(daemon.added.map(entry => entry.text).join('\n')).not.toContain('CI failed on main');
      expect((await route(after.app, { action: 'recap', session: codex.thread, generation: adopted.generation })).status).toBe(200);
      expect(new ManagerStore().state(manager.id).held?.map(item => item.id)).not.toContain(first!.id);
      expect((await route(after.app, { action: 'recap', session: codex.thread, generation: adopted.generation })).status).toBe(409);
      await after.stop();
    });

    it('once the Codex session exits, a sent message is held and arrives in the next session\'s recap', async () => {
      const { engine } = await cockpit();
      const manager = await created(engine);
      const codex = tui();
      expect((await start(codex.thread, [codex.pid])).context).toContain('You are "Manager"');
      // While it is open, a message is queued for it.
      expect(engine.send(manager.id, 'First codeword: kiwi')).toBe(true);
      const records = new ManagerStore();
      expect(records.messages(manager.id).at(-1)).toMatchObject({ terminalDelivery: { status: 'queued', generation: expect.any(String) } });
      const child = children.find(row => row.pid === codex.pid)!;
      child.kill('SIGKILL');
      await once(child, 'exit');
      daemon.threads.delete(codex.thread);
      expect(engine.send(manager.id, 'Codeword: papaya')).toBe(true);
      expect(records.messages(manager.id).at(-1)?.kind === 'user' && records.messages(manager.id).at(-1)).toMatchObject({ terminalDelivery: { status: 'queued' } });
      const last = records.messages(manager.id).at(-1);
      expect(last?.kind === 'user' ? last.terminalDelivery?.generation : 'none').toBeUndefined();
      expect((await engine.summary(manager.id))?.waiting).toBe(1);
      const next = tui();
      expect((await start(next.thread, [next.pid])).context).toContain('Codeword: papaya');
    });

    it('a Start launch goes through the same adopt and gets the recap', async () => {
      const { engine } = await cockpit();
      const manager = await created(engine);
      engine.holdForSession(manager.id, { kind: 'attention', text: 'CI failed on main', ledger: 'attention:ci' });
      const owner = claimTerminalOwner(new ManagerStore().dir(manager.id), 'sales', repoRoot, join(repoRoot, 'daemon.sock'), vi.fn());
      try {
        const launched = randomUUID();
        owner.bind(launched);
        const context = (await start(launched, [])).context!;
        expect(context).toContain('You are "Manager"');
        expect(context).toContain('attention: CI failed on main');
        expect(new ManagerStore().state(manager.id).held ?? []).toEqual([]);
        // A plain codex beside it is an ordinary session.
        const plain = tui();
        expect((await start(plain.thread, [plain.pid])).context).toBe(`This session is not the Manager manager: another terminal holds it (pid ${process.pid}).`);
      } finally { owner.close(); }
    });
  });

  /** A run with a worktree the terminal is allowed to open. */
  const seedRun = (over: Record<string, unknown> = {}) => {
    const run = store.createRun({ title: 't', workflow: 'quick-task', task: 'do a thing', steps: [] });
    store.updateRun(run.id, { worktreePath: worktree, ...over } as never);
    return run.id;
  };

  const openSession = async (runId: string) => {
    const res = await apiRequest(makeApp(), `/api/v1/runs/${runId}/terminal`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ cols: 90, rows: 20 }),
    });
    expect(res.status).toBe(201);
    return (await res.json()) as { id: string; topic: string; cwd: string; exitCode: number | null };
  };

  describe('the policy gate', () => {
    it('reports the terminal available on a local cockpit', async () => {
      const runId = seedRun();
      const res = await apiRequest(makeApp(), `/api/v1/runs/${runId}/terminal`);
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ available: true, sessions: [] });
    });

    it('refuses on a hosted cockpit, with a reason rather than a code', async () => {
      process.env.CEZ_REMOTE = '1';
      const runId = seedRun();
      const state = await (await apiRequest(makeApp(), `/api/v1/runs/${runId}/terminal`)).json();
      expect(state).toMatchObject({ available: false, sessions: [] });
      expect((state as { reason: string }).reason).toContain('CEZ_TERMINAL=1');

      const created = await apiRequest(makeApp(), `/api/v1/runs/${runId}/terminal`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      });
      expect(created.status).toBe(409);
    });

    it('opens on a hosted cockpit only when CEZ_TERMINAL=1 says so', async () => {
      process.env.CEZ_REMOTE = '1';
      process.env.CEZ_TERMINAL = '1';
      const runId = seedRun();
      const session = await openSession(runId);
      expect(session.cwd).toBe(worktree);
    });

    it('CEZ_TERMINAL=0 turns it off locally too', async () => {
      process.env.CEZ_TERMINAL = '0';
      const runId = seedRun();
      const state = await (await apiRequest(makeApp(), `/api/v1/runs/${runId}/terminal`)).json();
      expect(state).toMatchObject({ available: false });
    });
  });

  describe('the start recipe', () => {
    const put = (body: unknown) =>
      apiRequest(makeApp(), '/api/v1/start-app', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });

    it('saves the team recipe in the repo config and hands it to the task as the one in force', async () => {
      const res = await put({ scope: 'project', recipe: { services: ['npm run dev'], url: 'http://localhost:5173' } });
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ project: { services: ['npm run dev'] } });
      const runId = seedRun();
      const commands = await (await apiRequest(makeApp(), `/api/v1/runs/${runId}/terminal/commands`)).json();
      expect(commands).toMatchObject({ recipe: { services: ['npm run dev'], url: 'http://localhost:5173', scope: 'project' } });
    });

    it("installs nothing itself where the project's own setup scripts prepare the worktree (#1495)", async () => {
      writeFileSync(join(worktree, 'package.json'), '{}');
      writeFileSync(join(worktree, 'package-lock.json'), '{}');
      const runId = seedRun();
      const before = await (await apiRequest(makeApp(), `/api/v1/runs/${runId}/terminal/commands`)).json();
      expect(before).toMatchObject({ install: 'npm ci' });

      mkdirSync(join(repoRoot, '.ai/cezar'), { recursive: true });
      writeFileSync(
        join(repoRoot, '.ai/cezar/config.json'),
        JSON.stringify({
          worktreeLifecycle: {
            afterCreate: [{ id: '0d7c3c1e-6f2a-4b8e-9d1a-2f4c5b6a7e8f', command: 'npm ci' }],
            beforeRemove: [],
          },
        }),
      );
      const after = await (await apiRequest(makeApp(), `/api/v1/runs/${runId}/terminal/commands`)).json();
      expect(after).not.toHaveProperty('install');
    });

    it('rejects a recipe with no services or a non-http address at the boundary', async () => {
      expect((await put({ scope: 'project', recipe: { services: [] } })).status).toBe(400);
      expect((await put({ scope: 'project', recipe: { services: ['x'], url: 'ftp://x' } })).status).toBe(400);
    });

    it('refuses to store a command where the terminal is off', async () => {
      process.env.CEZ_TERMINAL = '0';
      expect((await put({ scope: 'project', recipe: { services: ['npm run dev'] } })).status).toBe(409);
    });
  });

  describe('opening a session', () => {
    it('starts the shell in the task worktree and names its topic', async () => {
      const runId = seedRun();
      const session = await openSession(runId);
      expect(session.cwd).toBe(worktree);
      expect(session.topic).toBe(`terminal:${session.id}`);
      expect(session.exitCode).toBeNull();
      expect(ptys).toHaveLength(1);
    });

    it('refuses a task with no worktree rather than falling back to the boot repo', async () => {
      const runId = seedRun({ worktreePath: undefined });
      const res = await apiRequest(makeApp(), `/api/v1/runs/${runId}/terminal`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      });
      // Spec §3.3: a panel must never silently show the boot repo instead of the task's tree.
      expect(res.status).toBe(409);
      expect((await res.json() as { error: string }).error).toContain('no worktree');
      expect(ptys).toHaveLength(0);
    });

    it('opens a worktree-off task in the repo checkout it ran in', async () => {
      // Not the fallback the case above refuses: this task never had a worktree, so the repo
      // working tree IS its tree — the same answer its Changes and Commits views read.
      const runId = seedRun({ worktreePath: undefined, worktree: false });
      const session = await openSession(runId);
      expect(session.cwd).toBe(repoRoot);
      expect(ptys).toHaveLength(1);
    });

    it('discovers a worktree-off task’s commands in the repo checkout', async () => {
      writeFileSync(join(repoRoot, 'package.json'), JSON.stringify({ scripts: { dev: 'vite' } }));
      const off = seedRun({ worktreePath: undefined, worktree: false });
      const found = await (await apiRequest(makeApp(), `/api/v1/runs/${off}/terminal/commands`)).json();
      expect(JSON.stringify(found)).toContain('dev');

      // A task that merely lost its worktree is still offered nothing from the boot repo.
      const reclaimed = seedRun({ worktreePath: undefined });
      const none = await (await apiRequest(makeApp(), `/api/v1/runs/${reclaimed}/terminal/commands`)).json();
      expect(none).toEqual({ commands: [] });
    });

    it('404s for a task that does not exist', async () => {
      const res = await apiRequest(makeApp(), '/api/v1/runs/nope/terminal', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      });
      expect(res.status).toBe(404);
    });

    it('lists only this task’s sessions', async () => {
      const mine = seedRun();
      const other = seedRun();
      const session = await openSession(mine);
      await openSession(other);

      const state = await (await apiRequest(makeApp(), `/api/v1/runs/${mine}/terminal`)).json();
      expect((state as { sessions: Array<{ id: string }> }).sessions.map((s) => s.id)).toEqual([session.id]);
    });
  });

  describe('output', () => {
    it('replays from cursor 0 and advances', async () => {
      const runId = seedRun();
      const session = await openSession(runId);
      ptys[0]!.emit('compiling…');

      const first = await (await apiRequest(makeApp(), `/api/v1/runs/${runId}/terminal/${session.id}/output`)).json();
      expect(first).toMatchObject({ data: 'compiling…', truncated: false, exitCode: null });

      ptys[0]!.emit(' done');
      const cursor = (first as { cursor: number }).cursor;
      const next = await (await apiRequest(makeApp(), `/api/v1/runs/${runId}/terminal/${session.id}/output?cursor=${cursor}`)).json();
      expect(next).toMatchObject({ data: ' done' });
    });

    it('is never cached — a terminal read must not come from a proxy', async () => {
      const runId = seedRun();
      const session = await openSession(runId);
      const res = await apiRequest(makeApp(), `/api/v1/runs/${runId}/terminal/${session.id}/output`);
      expect(res.headers.get('cache-control')).toBe('no-store');
    });
  });

  describe('input, resize and stop', () => {
    it('forwards keystrokes', async () => {
      const runId = seedRun();
      const session = await openSession(runId);
      const res = await apiRequest(makeApp(), `/api/v1/runs/${runId}/terminal/${session.id}/input`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ data: 'npm test\r' }),
      });
      expect(res.status).toBe(200);
      expect(ptys[0]!.written).toEqual(['npm test\r']);
    });

    it('rejects an oversized paste at the boundary, not in the shell', async () => {
      const runId = seedRun();
      const session = await openSession(runId);
      const res = await apiRequest(makeApp(), `/api/v1/runs/${runId}/terminal/${session.id}/input`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ data: 'x'.repeat(70_000) }),
      });
      expect(res.status).toBe(400);
      expect(ptys[0]!.written).toEqual([]);
    });

    it('propagates a resize', async () => {
      const runId = seedRun();
      const session = await openSession(runId);
      await apiRequest(makeApp(), `/api/v1/runs/${runId}/terminal/${session.id}/resize`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ cols: 120, rows: 40 }),
      });
      expect(ptys[0]!.resized).toEqual([[120, 40]]);
    });

    it('stops a session', async () => {
      const runId = seedRun();
      const session = await openSession(runId);
      const kill = vi.spyOn(process, 'kill').mockImplementation(() => true);
      try {
        const res = await apiRequest(makeApp(), `/api/v1/runs/${runId}/terminal/${session.id}`, { method: 'DELETE' });
        expect(res.status).toBe(200);
        if (process.platform === 'win32') {
          // No process groups on Windows: the binding's own kill is the documented path there.
          expect(kill).not.toHaveBeenCalled();
          expect(ptys[0]!.killed).toBe(1);
          return;
        }
        // The whole process group, so what the shell started dies with it.
        expect(kill).toHaveBeenCalledWith(-777, 'SIGHUP');
      } finally {
        kill.mockRestore();
      }
    });
  });

  describe('ownership', () => {
    it('refuses to drive another task’s session through this task’s url', async () => {
      const mine = seedRun();
      const other = seedRun();
      const session = await openSession(other);

      for (const [path, init] of [
        [`/api/v1/runs/${mine}/terminal/${session.id}/output`, undefined],
        [`/api/v1/runs/${mine}/terminal/${session.id}/input`, {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ data: 'x' }),
        }],
        [`/api/v1/runs/${mine}/terminal/${session.id}`, { method: 'DELETE' }],
      ] as const) {
        const res = await apiRequest(makeApp(), path, init as RequestInit | undefined);
        expect(res.status).toBe(404);
      }
      expect(ptys[0]!.written).toEqual([]);
    });

    it('404s an unknown session id', async () => {
      const runId = seedRun();
      const res = await apiRequest(makeApp(), `/api/v1/runs/${runId}/terminal/made-up/output`);
      expect(res.status).toBe(404);
    });
  });
});
