import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstat, mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OpenCodeForegroundError, openCodeInputId, prepareOpenCodeTerminal } from './opencode-terminal.ts';
import { openCodeResetHook, removeOpenCodeHook } from './opencode-reset.ts';
import { managerSessionHook } from './opencode-admission-plugin.ts';
import { OpenCodeScreens, openCodeHookCheck } from './opencode-screens.ts';
import { ESCALATION_MESSAGE } from './escalation-check.ts';
import { runTerminalCommand, terminalProject } from './terminal-cli.ts';
import { ManagerStore } from './store.ts';
import tui from './opencode-tui/tui.ts';

const dirs: string[] = [];
const servers: ReturnType<typeof createServer>[] = [];
afterEach(() => { for (const server of servers.splice(0)) server.close(); });
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });

describe('managed OpenCode terminal', () => {
  it('preserves a client plugin and refuses a project plugin folder shared through a symlink', async () => {
    const root = await mkdtemp(join(tmpdir(), 'cez-oc-hooks-'));
    dirs.push(root);
    execFileSync('git', ['init', '-q', root]);
    const state = join(root, 'terminal');
    const plugins = join(root, '.opencode/plugins');
    const file = join(plugins, 'cezar-manager-session.ts');
    await mkdir(state);
    await mkdir(plugins, { recursive: true });
    await writeFile(file, 'client-owned plugin');
    const install = () => openCodeResetHook(root, state, join(state, 'socket'), async () => {});
    await expect(install()).rejects.toMatchObject({ code: 'EEXIST' });
    await removeOpenCodeHook(root, state);
    expect(await readFile(file, 'utf8')).toBe('client-owned plugin');
    await rm(plugins, { recursive: true });
    await symlink(state, plugins);
    await expect(install()).rejects.toThrow('inside the registered root');
    await expect(readFile(join(state, 'cezar-manager-session.ts'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('reopens only a pending input belonging to the saved project, account and session', async () => {
    const home = await mkdtemp(join(tmpdir(), 'cez-open-recovery-'));
    dirs.push(home);
    vi.stubEnv('CEZ_HOME', home);
    try {
      const store = new ManagerStore();
      const now = new Date().toISOString();
      store.mutate(() => [{ id: 'sales', name: 'Sales', instructions: '', avatar: 0, projects: ['sales'], agentProfile: 'team',
        autonomous: true, runner: 'opencode', cronMinutes: 0, jobs: [], createdAt: now, updatedAt: now }]);
      const manager = store.get('sales')!;
      const dir = join(store.dir('sales'), 'terminal');
      await mkdir(dir, { recursive: true });
      const saved = { generation: randomUUID(), sessionId: 'ses_sales', root: home, projectId: 'sales', profile: 'team' };
      await writeFile(join(dir, 'opencode-managed.json'), JSON.stringify(saved));
      const screens = new OpenCodeScreens(store);
      const message = { id: 'order', seq: 0, at: now, kind: 'user' as const, text: 'Order' };
      expect(screens.pendingSession(manager)).toBeUndefined();
      store.persistMessage('sales', { ...message, terminalDelivery: { status: 'queued', generation: saved.generation, threadId: 'ses_elsewhere' } });
      expect(screens.pendingSession(manager)).toBeUndefined();
      const delivery = { generation: saved.generation, threadId: saved.sessionId };
      store.persistMessage('sales', { ...message, terminalDelivery: { status: 'submitting', ...delivery } });
      expect(screens.pendingSession(manager)).toEqual(saved);
      expect(screens.pendingSession({ ...manager, agentProfile: 'other' })).toBeUndefined();
      expect(screens.pendingSession({ ...manager, projects: ['other'] })).toBeUndefined();
      store.persistMessage('sales', { ...message, terminalDelivery: { status: 'uncertain', ...delivery } });
      expect(screens.pendingSession(manager)).toBeUndefined();
      store.persistMessage('sales', { ...message, terminalDelivery: { status: 'delivered', ...delivery } });
      expect(screens.pendingSession(manager)).toBeUndefined();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('sync names each completed input as an ended turn with its last reply', async () => {
    const home = await mkdtemp(join(tmpdir(), 'cez-open-turns-'));
    dirs.push(home);
    vi.stubEnv('CEZ_HOME', home);
    try {
      const store = new ManagerStore();
      const now = new Date().toISOString();
      store.mutate(() => [{ id: 'sales', name: 'Sales', instructions: '', avatar: 0, projects: ['sales'],
        autonomous: true, runner: 'opencode', cronMinutes: 0, jobs: [], createdAt: now, updatedAt: now }]);
      const generation = randomUUID();
      store.persistMessage('sales', { id: 'peer-msg', seq: 0, at: now, kind: 'user', text: 'Status?',
        terminalDelivery: { status: 'accepted', generation, threadId: 'ses_x' } });
      const input = openCodeInputId('peer-msg');
      const rows = [
        { id: input, kind: 'user', text: 'Status?', completed: true },
        { id: 'a1', kind: 'assistant', text: 'Checking.', replyTo: input },
        { id: 'a2', kind: 'assistant', text: 'All green.', replyTo: input },
        { id: 'later', kind: 'user', text: 'Next', completed: false },
      ];
      const screens = new OpenCodeScreens(store);
      const terminal = { sessionId: 'ses_x', messages: async () => rows, activity: () => 'idle', foreground: async () => true };
      (screens as unknown as { screens: Map<string, unknown> }).screens.set('sales', {
        projectId: 'sales', root: home, generation, retired: [], draining: new Set(), terminal, close: async () => {},
      });
      const ended = vi.fn();
      await screens.sync('sales', (message) => { store.persistMessage('sales', message); }, () => true, Date.now(), ended);
      expect(store.message('sales', 'peer-msg')).toMatchObject({ terminalDelivery: { status: 'delivered' } });
      expect(ended.mock.calls).toEqual([[{ turnId: input, carried: ['peer-msg'], replyId: 'terminal:ses_x:a2' }]]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('reports each finished input once: a second sync over 60 finished inputs writes no state', async () => {
    const home = await mkdtemp(join(tmpdir(), 'cez-open-marks-'));
    dirs.push(home);
    vi.stubEnv('CEZ_HOME', home);
    try {
      const store = new ManagerStore();
      const now = new Date().toISOString();
      store.mutate(() => [{ id: 'sales', name: 'Sales', instructions: '', avatar: 0, projects: ['sales'],
        autonomous: true, runner: 'opencode', cronMinutes: 0, jobs: [], createdAt: now, updatedAt: now }]);
      const rows: Array<Record<string, unknown>> = Array.from({ length: 60 }, (_, index) => [
        { id: `in${index}`, kind: 'user', text: `ask ${index}`, completed: true },
        { id: `out${index}`, kind: 'assistant', text: `answer ${index}`, replyTo: `in${index}` },
      ]).flat();
      rows.push({ id: 'running', kind: 'user', text: 'still going' });
      const screens = new OpenCodeScreens(store);
      const terminal = { sessionId: 'ses_x', messages: async () => rows, activity: () => 'idle', foreground: async () => true };
      (screens as unknown as { screens: Map<string, unknown> }).screens.set('sales', {
        projectId: 'sales', root: home, generation: randomUUID(), retired: [], draining: new Set(), terminal, close: async () => {},
      });
      const ended = vi.fn();
      const publish = (message: Parameters<ManagerStore['persistMessage']>[1]) => { store.persistMessage('sales', message); };
      await screens.sync('sales', publish, () => true, Date.now(), ended);
      expect(ended).toHaveBeenCalledTimes(60);
      const writes = vi.spyOn(store, 'updateState');
      ended.mockClear();
      await screens.sync('sales', publish, () => true, Date.now(), ended);
      expect(ended).not.toHaveBeenCalled();
      expect(writes).not.toHaveBeenCalled();
      // The running input finishes: only it is reported.
      rows[rows.length - 1] = { id: 'running', kind: 'user', text: 'still going', completed: true };
      await screens.sync('sales', publish, () => true, Date.now(), ended);
      expect(ended.mock.calls.map(([turn]) => turn.turnId)).toEqual(['running']);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('an interrupted input carrying a peer message moves the mark but is not reported, so the message keeps waiting', async () => {
    const home = await mkdtemp(join(tmpdir(), 'cez-open-ended-'));
    dirs.push(home);
    vi.stubEnv('CEZ_HOME', home);
    try {
      const store = new ManagerStore();
      const now = new Date().toISOString();
      store.mutate(() => [{ id: 'sales', name: 'Sales', instructions: '', avatar: 0, projects: ['sales'],
        autonomous: true, runner: 'opencode', cronMinutes: 0, jobs: [], createdAt: now, updatedAt: now }]);
      const generation = randomUUID();
      store.persistMessage('sales', { id: 'peer-msg', seq: 0, at: now, kind: 'user', text: 'Status?',
        from: { managerId: 'peer', name: 'Peer', workspace: false, hop: 1 }, terminalDelivery: { status: 'accepted', generation, threadId: 'ses_x' } });
      store.updateState('sales', (state) => ({ ...state, inbound: [{ messageId: 'peer-msg', from: { managerId: 'peer', name: 'Peer', workspace: false, hop: 1 } }] }));
      const input = openCodeInputId('peer-msg');
      const rows = [
        { id: input, kind: 'user', text: 'Status?', ended: true },
        { id: 'partial', kind: 'assistant', text: 'Error: the provider failed', replyTo: input },
      ];
      const screens = new OpenCodeScreens(store);
      const terminal = { sessionId: 'ses_x', messages: async () => rows, activity: () => 'idle', foreground: async () => true };
      (screens as unknown as { screens: Map<string, unknown> }).screens.set('sales', {
        projectId: 'sales', root: home, generation, retired: [], draining: new Set(), terminal, close: async () => {},
      });
      const ended = vi.fn();
      await screens.sync('sales', (message) => { store.persistMessage('sales', message); }, () => true, Date.now(), ended);
      expect(ended).not.toHaveBeenCalled();
      expect(store.state('sales').openCodeTurnMarks).toEqual({ ses_x: input });
      expect(store.state('sales').inbound).toEqual([expect.objectContaining({ messageId: 'peer-msg' })]);
      expect(store.message('sales', 'peer-msg')).not.toHaveProperty('answeredBy');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  async function fixture(rows: object[] = []) {
    const dir = await mkdtemp(join(tmpdir(), 'cez-opencode-test-'));
    dirs.push(dir);
    const bin = join(dir, 'api');
    const config = join(dir, 'config');
    await mkdir(config);
    await writeFile(join(config, 'cli.json'), JSON.stringify({ plugins: ['existing-plugin'] }));
    await writeFile(bin, `#!${process.execPath}
const cwd = process.cwd(), op = process.argv[3];
if (op === 'session.create' || op === 'session.get') {
  console.log(JSON.stringify({ data: { id: 'ses_fixture', location: { directory: cwd } } }));
} else if (op === 'session.message.list') {
  console.log(JSON.stringify({ data: [], cursor: {} }));
} else if (op !== 'experimental.session.instructions.entry.put') process.exit(2);
`, { mode: 0o700 });
    const server = createServer((req, res) => {
      const data = req.url?.includes('/message?order=asc') ? rows : [];
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data, cursor: {} }));
    });
    servers.push(server);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw Error('Missing fixture address.');
    await mkdir(join(dir, 'opencode'));
    await writeFile(join(dir, 'opencode/service.json'), JSON.stringify({ url: 'http://127.0.0.1:' + address.port, password: 'fixture' }));
    return { cwd: dir, title: 'Project', role: 'Scoped role', bin, env: { OPENCODE_CONFIG_DIR: config, XDG_STATE_HOME: dir } };
  }

  it('accepts the live route only and preserves existing terminal plugins', async () => {
    const inputOptions = await fixture();
    const handle = await prepareOpenCodeTerminal(inputOptions);
    let route = { type: 'session', sessionID: 'ses_other' };
    const { plugins } = JSON.parse(handle.env.OPENCODE_CLI_CONFIG_CONTENT);
    expect(plugins[0]).toBe('existing-plugin');
    expect(handle.program.args).toEqual(['--session', handle.sessionId]);
    const prompt = vi.fn(async (input: { sessionID: string; id: string; text: string }) => input);
    const stop = tui.setup({ options: plugins[1].options, ui: { router: { current: () => route } }, client: { session: { prompt, get: async () => ({ location: { directory: inputOptions.cwd } }) } } });
    try {
      const input = { id: 'cockpit-request', text: 'Hello' };
      route.sessionID = handle.sessionId;
      await vi.waitFor(async () => expect(await handle.foreground()).toBe(true));
      expect(await handle.deliver(input)).toBe(openCodeInputId(input.id));
      route = { type: 'home', sessionID: '' };
      expect(await handle.foreground()).toBe(false);
      await expect(handle.deliver(input)).rejects.toThrow(OpenCodeForegroundError);
      expect(prompt).toHaveBeenCalledTimes(1);
      expect(prompt).toHaveBeenCalledWith({ sessionID: handle.sessionId, id: openCodeInputId(input.id), text: input.text });
    } finally { stop(); await handle.close(); }
    await expect(handle.deliver({ id: 'later', text: 'Later' })).rejects.toThrow('closed');
  });

  it('attributes completion only to an individual input with a final reply and a successful idle event', async () => {
    const user = (id: string) => ({ type: 'user', id, text: id });
    const reply = (id: string) => ({ type: 'assistant', id, content: [{ type: 'text', text: 'Done' }], finish: 'stop' });
    const idle = (outcome: string) => ({ type: 'idle', id: 'idle', outcome });
    const terminal = await prepareOpenCodeTerminal(await fixture([
      user('one'), reply('a'), idle('succeeded'), user('two'), idle('succeeded'),
      user('three'), reply('b'), idle('failed'), user('four'), user('five'), reply('c'), idle('succeeded'),
    ]));
    try {
      const rows = await terminal.messages();
      expect(rows.filter(row => row.completed).map(row => row.id)).toEqual(['one']);
      expect(rows.find(row => row.id === 'a')?.replyTo).toBe('one');
      expect(rows.find(row => row.id === 'c')?.replyTo).toBeUndefined();
    } finally { await terminal.close(); }
  });

  it('reads costs for tool-only responses while keeping tool output out of chat', async () => {
    const terminal = await prepareOpenCodeTerminal(await fixture([
      { type: 'user', id: 'order', text: 'Read the report' },
      { type: 'assistant', id: 'tool', finish: 'tool-calls', cost: 0.01, content: [{ type: 'tool', text: 'private tool output' }] },
      { type: 'assistant', id: 'answer', finish: 'stop', cost: 'unknown', content: [{ type: 'text', text: 'Read it' }] },
      { type: 'idle', id: 'idle', outcome: 'succeeded' },
    ]));
    try {
      const rows = await terminal.messages();
      expect(rows.find(row => row.id === 'tool')).toMatchObject({ text: '', costUsd: 0.01, replyTo: 'order' });
      expect(rows.find(row => row.id === 'answer')?.costUsd).toBeUndefined();
      expect(JSON.stringify(rows)).not.toContain('private tool output');
    } finally { await terminal.close(); }
  });

  it('identifies the current client request only when the native turn has one input', async () => {
    const first = { type: 'user', id: 'first', text: 'Mark note sales as read' };
    const second = { type: 'user', id: 'second', text: '' };
    for (const [rows, expected] of [[ [first], 'first' ], [ [first, second], undefined ],
      [ [first, { type: 'idle', id: 'idle', outcome: 'succeeded' }], undefined ]] as const) {
      const terminal = await prepareOpenCodeTerminal(await fixture([...rows]));
      try { expect((await terminal.messages()).find(row => row.current)?.id).toBe(expected); }
      finally { await terminal.close(); }
    }
  });

  // A delivering OpenCode manager, its terminal with the reset socket, and the project plugin driven through a fake service context.
  async function deliveringManager(rows: object[]) {
    const options = await fixture(rows);
    const home = join(options.cwd, 'cezar');
    await mkdir(home);
    vi.stubEnv('CEZ_HOME', home);
    execFileSync('git', ['init', '-q', options.cwd]);
    await writeFile(join(home, 'config.json'), JSON.stringify({ projects: [{ id: 'shop', name: 'Shop', root: options.cwd }] }));
    const now = new Date().toISOString();
    new ManagerStore().mutate(() => [{ id: 'shop-manager', name: 'Shop', instructions: '', avatar: 0, projects: ['shop'], runner: 'opencode',
      autonomous: true, cronMinutes: 0, jobs: [], createdAt: now, updatedAt: now }]);
    await mkdir(join(options.cwd, '.ai', 'cezar', 'plans'), { recursive: true });
    await writeFile(join(options.cwd, '.ai', 'cezar', 'plans', 'weekly-report.md'),
      '# Weekly sales report\nStatus: approved\n\n## Approval\nClient said go.\n\n## Goal and success\nThe client gets a weekly report.\n\n## Steps\n- [ ] build: Build the report. Done when: it renders.\n');
    const project = await terminalProject(options.cwd);
    if (!project?.project) throw new Error('Fixture project was not registered');
    const stateDir = join(project.dir, 'terminal');
    await mkdir(stateDir, { recursive: true });
    const terminal = await prepareOpenCodeTerminal({ ...options, reset: { stateDir, role: async () => undefined, commit: () => {},
      check: openCodeHookCheck(project) } });
    const hooks = new Map<string, (event: object) => Promise<void>>();
    const synthetic = vi.fn(async (_input: { sessionID: string; text: string }) => ({}));
    await managerSessionHook(join(stateDir, 'opencode-reset-socket.json')).setup({
      session: { hook: async (name: string, handler: (event: never) => Promise<void>) => { hooks.set(name, handler as never); }, synthetic },
      tool: { hook: async (name: string, handler: (event: never) => Promise<void>) => { hooks.set('tool.' + name, handler as never); } },
    } as never);
    return { terminal, hooks, synthetic };
  }
  const reason = 'Plans `weekly-report` are approved. You are delivering them. New work from the client goes through intake.\n\n' + ESCALATION_MESSAGE;

  it("the first delivery question throws the owner's message", async () => {
    const { terminal, hooks } = await deliveringManager([{ type: 'user', id: 'msg_turn', text: 'Ship the weekly report' }]);
    try {
      const before = hooks.get('tool.execute.before')!;
      const question = { tool: 'question', sessionID: terminal.sessionId, messageID: 'msg_reply', input: {} };
      await expect(before({ ...question, tool: 'read' })).resolves.toBeUndefined();
      await expect(before({ ...question, sessionID: 'ses_other' })).resolves.toBeUndefined();
      await expect(before(question)).rejects.toThrow(reason);
      // The same turn may ask again: the push back is one per turn, never a trap.
      await expect(before(question)).resolves.toBeUndefined();
    } finally { await terminal.close(); vi.unstubAllEnvs(); }
  });

  it('an idle turn waiting on the client gets one follow-up', async () => {
    const { terminal, hooks, synthetic } = await deliveringManager([
      { type: 'user', id: 'msg_turn', text: 'Ship the weekly report' },
      { type: 'assistant', id: 'msg_reply', finish: 'stop', content: [{ type: 'text', text: 'Could you confirm the deploy target?' }] },
    ]);
    try {
      const idle = hooks.get('experimental.idle')!;
      await idle({ sessionID: 'ses_other', background: [] });
      expect(synthetic).not.toHaveBeenCalled();
      await idle({ sessionID: terminal.sessionId, background: [] });
      await idle({ sessionID: terminal.sessionId, background: [] });
      expect(synthetic).toHaveBeenCalledTimes(1);
      expect(synthetic).toHaveBeenCalledWith({ sessionID: terminal.sessionId, text: reason });
    } finally { await terminal.close(); vi.unstubAllEnvs(); }
  });

  it('keeps admitting prompts when an OpenCode release lacks the question or idle hooks', async () => {
    const registered: string[] = [];
    const missing = async (name: string) => { throw new Error(`unknown hook ${name}`); };
    await expect(managerSessionHook('/nonexistent/opencode-reset-socket.json').setup({
      session: { hook: async (name: string) => { if (name !== 'prompt') return missing(name); registered.push(name); }, synthetic: vi.fn() },
      tool: { hook: missing },
    } as never)).resolves.toBeUndefined();
    expect(registered).toEqual(['prompt']);
    await expect(managerSessionHook('/nonexistent/opencode-reset-socket.json').setup({
      session: { hook: async (name: string) => { registered.push(name); }, synthetic: vi.fn() },
    } as never)).resolves.toBeUndefined();
  });

  it('links the manager skills when the OpenCode screen opens and drops them on terminal remove', async () => {
    const options = await fixture();
    const home = join(options.cwd, 'cezar');
    await mkdir(home);
    for (const [name, value] of Object.entries({ CEZ_HOME: home, CEZ_OPENCODE_BIN: options.bin, CEZ_TASK_ID: '', CEZ_RUN_ID: '',
      CEZ_MANAGER_ID: '', CODEX_THREAD_ID: '', CLAUDECODE: '', OPENCODE_SESSION_ID: '' })) vi.stubEnv(name, value);
    const start = process.cwd();
    try {
      execFileSync('git', ['init', '-q', options.cwd]);
      await writeFile(join(home, 'config.json'), JSON.stringify({ projects: [{ id: 'shop', name: 'Shop', root: options.cwd }] }));
      const now = new Date().toISOString();
      new ManagerStore().mutate(() => [{ id: 'shop-manager', name: 'Shop', instructions: '', avatar: 0, projects: ['shop'], runner: 'opencode',
        autonomous: true, cronMinutes: 0, jobs: [], createdAt: now, updatedAt: now }]);
      const project = await terminalProject(options.cwd);
      if (!project?.project) throw new Error('Fixture project was not registered');
      const link = join(options.cwd, '.agents', 'skills', 'client-intake');
      const screen = await new OpenCodeScreens(new ManagerStore()).open(project, options.env, () => {});
      try {
        expect((await lstat(link)).isSymbolicLink()).toBe(true);
        expect(execFileSync('git', ['-C', options.cwd, 'status', '--porcelain', '--untracked-files=all'], { encoding: 'utf8' })).not.toContain('.agents');
      } finally { await screen.close(); }
      process.chdir(options.cwd);
      expect(await runTerminalCommand(['remove'])).toBe(0);
      await expect(lstat(link)).rejects.toThrow('ENOENT');
    } finally { process.chdir(start); vi.unstubAllEnvs(); }
  });

  it('refuses an unrelated session returned on resume', async () => {
    await expect(prepareOpenCodeTerminal({ ...await fixture(), resume: 'ses_previous' })).rejects.toThrow('different saved session');
  });
});
