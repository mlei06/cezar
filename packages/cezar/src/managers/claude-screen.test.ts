import { randomUUID } from 'node:crypto';
import { chmod, lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, expect, it, vi } from 'vitest';
import { ManagerStore } from './store.ts';
import { terminalProject } from './terminal-cli.ts';
import { ClaudeScreen, claudeBridgeRequest, type ClaudeBridgeRequest } from './claude-screen.ts';
import { runClaudeBridge } from './claude-bridge.ts';
import { ESCALATION_MESSAGE } from './escalation-check.ts';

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
  if (!project?.project) throw new Error('Fixture project was not registered');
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

const question = { question: 'Which region should the production deploy use?', header: 'Deploy region', multiSelect: false,
  options: [{ label: 'eu-west', description: 'Closest to the client.' }] };

/** A screen behind a local bridge route, with the bridge CLI run in-process against it. */
async function bridgeFixture() {
  temp = await mkdtemp(join(tmpdir(), 'cez-claude-hooks-'));
  const home = join(temp, 'cezar');
  const root = join(temp, 'sales');
  await Promise.all([mkdir(home), mkdir(root)]);
  vi.stubEnv('CEZ_HOME', home);
  const endpoint = join(temp, 'endpoints.json');
  const bin = join(temp, 'claude');
  await writeFile(bin, '#!/bin/sh\n[ "$1" = agents ] && [ "$2" = --json ] && cat "$CLAUDE_CONFIG_DIR/endpoints.json"\n');
  await chmod(bin, 0o700);
  vi.stubEnv('CEZ_CLAUDE_BIN', bin);
  const foreground = (sessionId: string) => writeFile(endpoint, JSON.stringify([{ kind: 'interactive', sessionId, pid: 19, cwd: root }]));
  await writeFile(join(home, 'config.json'), JSON.stringify({ projects: [{ id: 'sales', name: 'Sales', root }] }));
  const store = new ManagerStore();
  const id = randomUUID();
  const now = new Date().toISOString();
  store.mutate(() => [{ id, name: 'Sales', instructions: 'Check sales', avatar: 0, projects: ['sales'], runner: 'claude',
    autonomous: true, cronMinutes: 0, jobs: [], createdAt: now, updatedAt: now }]);
  const project = await terminalProject(root);
  if (!project?.project) throw new Error('Fixture project was not registered');
  // The fake engine side of a mirrored question: the card, its answer and its close.
  const cards = new Map<string, { questions: unknown; answers?: Record<string, { answers: string[] }>; closed?: boolean; wake: Set<() => void> }>();
  const port = {
    open(requestId: string, questions: unknown) { if (!cards.has(requestId)) cards.set(requestId, { questions, wake: new Set() }); },
    async wait(requestId: string, ms: number) {
      const card = cards.get(requestId);
      const state = () => card?.answers ?? (!card || card.closed ? 'closed' as const : 'pending' as const);
      if (!card || state() !== 'pending') return state();
      await new Promise<void>(resolve => { const done = () => { clearTimeout(timer); card.wake.delete(done); resolve(); }; const timer = setTimeout(done, ms); card.wake.add(done); });
      return state();
    },
    close(requestId: string) { const card = cards.get(requestId); if (card && !card.closed) { card.closed = true; for (const wake of [...card.wake]) wake(); } },
  };
  let screen: ClaudeScreen | undefined;
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const input = claudeBridgeRequest.safeParse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
    const result = input.success && await screen?.handle(input.data, req.headers['x-cezar-claude-screen'] as string | undefined, store,
      m => { store.persistMessage(id, m); }, () => true, async () => {}, port);
    res.writeHead(result ? 200 : 409, { 'content-type': 'application/json' }).end(JSON.stringify(result || { error: 'changed' }));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const opened = await ClaudeScreen.open(project, { CLAUDE_CONFIG_DIR: temp }, origin, () => 19, () => {});
  screen = active = opened.screen;
  const session = randomUUID();
  await foreground(session);
  const transcript = join(temp, 'session.jsonl');
  const bridge = async (action: string, payload: object, at = origin) => {
    vi.spyOn(process, 'stdin', 'get').mockReturnValue(Readable.from([Buffer.from(JSON.stringify(payload))]) as typeof process.stdin);
    let stdout = '';
    let stderr = '';
    const out = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => { stdout += String(chunk); return true; });
    const err = vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => { stderr += String(chunk); return true; });
    const log = vi.spyOn(console, 'log').mockImplementation((text: string) => { stdout += text + '\n'; });
    try {
      const code = await runClaudeBridge([at, id, opened.screen.generation, action]);
      return { code, stdout, stderr };
    } finally { out.mockRestore(); err.mockRestore(); log.mockRestore(); }
  };
  const approvePlan = async () => {
    await mkdir(join(root, '.ai', 'cezar', 'plans'), { recursive: true });
    await writeFile(join(root, '.ai', 'cezar', 'plans', 'weekly-report.md'),
      '# Weekly sales report\nStatus: approved\n\n## Approval\nClient said go.\n\n## Goal and success\nThe client gets a weekly report.\n\n## Steps\n- [ ] build: Build the report. Done when: it renders.\n');
  };
  const hookPayload = (extra: object = {}) => ({ session_id: session, transcript_path: transcript, cwd: root, ...extra });
  expect(await bridge('register', hookPayload({ source: 'startup' }))).toMatchObject({ code: 0 });
  return { root, project, store, id, screen: opened.screen, session, transcript, bridge, approvePlan, hookPayload, cards, port, foreground, origin };
}

const servers: Server[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(servers.splice(0).map(server => new Promise(resolve => server.close(resolve))));
});

const entry = (value: object) => JSON.stringify(value) + '\n';
const userPrompt = (uuid: string, content: string, extra: object = {}) => entry({ type: 'user', uuid, isSidechain: false, message: { role: 'user', content }, ...extra });
const reply = (uuid: string) => entry({ type: 'assistant', uuid, message: { role: 'assistant', content: [{ type: 'text', text: 'Working.' }] } });

it('settings register PreToolUse for AskUserQuestion and the turn-end check in the Stop hook', async () => {
  const { project, screen } = await bridgeFixture();
  const settings = JSON.parse(await readFile(join(project.dir, 'terminal', screen.generation + '-claude-settings.json'), 'utf8'));
  const command = (action: string) => expect.stringMatching(new RegExp(` ${action}$`));
  expect(settings.hooks.PreToolUse).toEqual([{ matcher: 'AskUserQuestion', hooks: [{ type: 'command', command: command('pretool') }] }]);
  expect(settings.hooks.Stop).toEqual([{ hooks: [
    // Hooks in a group run in parallel, so the turn-end check lives in `stop` itself, ahead of finishing the turn.
    { type: 'command', command: command('stop') },
    { type: 'command', command: command('wait'), asyncRewake: true, timeout: 86400 },
  ] }]);
  // Claude shows its dialog while this hook runs, so the cockpit and the terminal race to answer.
  expect(settings.hooks.PermissionRequest).toEqual([{ matcher: 'AskUserQuestion', hooks: [{ type: 'command', command: command('question'), timeout: 86400 }] }]);
  expect(settings.hooks.PostToolUse).toEqual([{ matcher: 'AskUserQuestion', hooks: [{ type: 'command', command: command('question-closed') }] }]);
  expect(settings.hooks.SessionStart[0].hooks.map((hook: { command: string }) => hook.command.split(' ').pop())).toEqual(['register', 'wait']);
});

it('stop pushes back once per turn even after an asyncRewake', async () => {
  const { bridge, approvePlan, hookPayload, transcript } = await bridgeFixture();
  const waiting = 'The deploy is ready.\n\nWhich region should I use?';
  await writeFile(transcript, userPrompt('u1', 'Deploy the report.', { origin: { kind: 'human' } }) + reply('a1'));
  expect(await bridge('stop', hookPayload({ stop_hook_active: false, last_assistant_message: waiting }))).toEqual({ code: 0, stdout: '', stderr: '' });
  await approvePlan();
  const first = await bridge('stop', hookPayload({ stop_hook_active: false, last_assistant_message: waiting }));
  expect(first.code).toBe(2);
  expect(first.stderr).toContain('Plans `weekly-report` are approved. You are delivering them.');
  expect(first.stderr).toContain(ESCALATION_MESSAGE);
  // The push back's feedback and a compaction summary in the same turn keep the turn key.
  await writeFile(transcript, userPrompt('m1', 'Stop hook feedback:\n' + first.stderr, { isMeta: true })
    + userPrompt('c1', 'This session is being continued from a previous conversation.', { isCompactSummary: true, isVisibleInTranscriptOnly: true }) + reply('a2'), { flag: 'a' });
  expect(await bridge('stop', hookPayload({ stop_hook_active: true, last_assistant_message: waiting }))).toMatchObject({ code: 0 });
  // A cockpit message woken through asyncRewake is a new turn; stop_hook_active stays true from now on.
  await writeFile(transcript, userPrompt('u2', '<task-notification>\n<summary>Stop hook feedback</summary>\n</task-notification>', { origin: { kind: 'task-notification' } }) + reply('a3'), { flag: 'a' });
  expect(await bridge('stop', hookPayload({ stop_hook_active: true, last_assistant_message: waiting }))).toMatchObject({ code: 2 });
  expect(await bridge('stop', hookPayload({ stop_hook_active: true, last_assistant_message: waiting }))).toMatchObject({ code: 0 });
  // A finished delivery is not pushed back.
  await writeFile(transcript, userPrompt('u3', 'Status?') + reply('a4'), { flag: 'a' });
  expect(await bridge('stop', hookPayload({ stop_hook_active: true, last_assistant_message: 'The report is live.' }))).toMatchObject({ code: 0 });
});

it('a pushed-back stop leaves the accepted wake ticket open until the turn really ends', async () => {
  const { bridge, approvePlan, hookPayload, transcript, screen, store, id, session, project, root } = await bridgeFixture();
  const token = await readFile(join(project.dir, 'terminal', screen.generation + '-claude-token'), 'utf8');
  const call = (input: ClaudeBridgeRequest) => screen.handle(input, token, store, m => { store.persistMessage(id, m); });
  const ring = () => call({ action: 'wait', generation: screen.generation, session, watcher: randomUUID(), start: true });
  const activity = async (status: 'busy' | 'idle') => {
    await mkdir(join(temp!, 'sessions'), { recursive: true });
    await writeFile(join(temp!, 'sessions', '19.json'), JSON.stringify({ kind: 'interactive', pid: 19, sessionId: session, cwd: root, status }));
  };
  await approvePlan();
  await activity('idle');
  const message = randomUUID();
  store.persistMessage(id, { id: message, seq: store.nextSeq(id), kind: 'user', text: 'Deploy the report', at: new Date().toISOString(),
    terminalDelivery: { status: 'queued', generation: screen.deliveryGeneration } });
  const ticket = (await ring())!.ticket!;
  expect(await call({ action: 'read', generation: screen.generation, session, ticket })).toHaveProperty('text');
  expect(await call({ action: 'ack', generation: screen.generation, session, ticket })).toEqual({ ready: true });
  await writeFile(transcript, userPrompt('u1', '<task-notification>ticket</task-notification>', { origin: { kind: 'task-notification' } }) + reply('a1'));
  const second = randomUUID();
  store.persistMessage(id, { id: second, seq: store.nextSeq(id), kind: 'user', text: 'Then send the summary', at: new Date().toISOString(),
    terminalDelivery: { status: 'queued', generation: screen.deliveryGeneration } });

  // Claude reads busy through its Stop hooks and the continued turn: no ticket goes out meanwhile.
  await activity('busy');
  const pushed = await bridge('stop', hookPayload({ stop_hook_active: true, last_assistant_message: 'Which region should I deploy to?' }));
  expect(pushed.code).toBe(2);
  expect(pushed.stderr).toContain(ESCALATION_MESSAGE);
  expect(await ring()).toEqual({ ready: false });
  expect(store.message(id, 'claude-answer:' + message)).toBeUndefined();

  // The stop that really ends the turn credits the reply written after the push back.
  await writeFile(transcript, userPrompt('m1', 'Stop hook feedback:\n' + pushed.stderr, { isMeta: true }) + reply('a2'), { flag: 'a' });
  expect(await bridge('stop', hookPayload({ stop_hook_active: true, last_assistant_message: 'Deployed to eu-west.' }))).toMatchObject({ code: 0 });
  expect(store.message(id, 'claude-answer:' + message)).toMatchObject({ kind: 'assistant', text: 'Deployed to eu-west.' });
  await activity('idle');
  expect(await ring()).toEqual({ ticket: expect.any(String) });
});

it('pretool denies the first delivery question with the owner\'s message', async () => {
  const { bridge, approvePlan, hookPayload, transcript, root, project, screen } = await bridgeFixture();
  const ask = hookPayload({ tool_name: 'AskUserQuestion', tool_input: { questions: [question] } });
  await writeFile(transcript, userPrompt('u1', 'Plan the deploy with me.'));
  expect(await bridge('pretool', ask)).toEqual({ code: 0, stdout: '', stderr: '' });
  await approvePlan();
  await writeFile(transcript, userPrompt('u2', 'Deploy the report.'), { flag: 'a' });
  const denied = await bridge('pretool', ask);
  expect(denied.code).toBe(2);
  expect(denied.stderr).toBe('Plans `weekly-report` are approved. You are delivering them. New work from the client goes through intake.\n\n' + ESCALATION_MESSAGE);
  expect(await bridge('pretool', ask)).toMatchObject({ code: 0 });
  // While the cockpit restarts, the bridge decides from the plan files.
  await writeFile(transcript, userPrompt('u3', 'Deploy again.'), { flag: 'a' });
  expect(await bridge('pretool', ask, 'http://127.0.0.1:1')).toMatchObject({ code: 2 });
  expect(await bridge('pretool', ask, 'http://127.0.0.1:1')).toMatchObject({ code: 0 });
  // A cockpit that closed its screen on the way down deleted the token; the checks still decide locally.
  await rm(join(project.dir, 'terminal', screen.generation + '-claude-token'));
  await writeFile(transcript, userPrompt('u4', 'Deploy once more.'), { flag: 'a' });
  expect(await bridge('pretool', ask)).toMatchObject({ code: 2 });
  expect(await bridge('stop', hookPayload({ last_assistant_message: 'Which region should I use?' }))).toMatchObject({ code: 2 });
  expect(await bridge('question', ask)).toEqual({ code: 0, stdout: '', stderr: '' });
  // Unreadable input lets the question through.
  expect(await bridge('pretool', { cwd: root })).toMatchObject({ code: 0 });
});

it('a passed question becomes a card and the chosen answer path resumes the session', async () => {
  const { bridge, hookPayload, cards, port, screen, session, root, project, store } = await bridgeFixture();
  const input = { questions: [question, { question: 'Notify the client?', header: 'Notify', multiSelect: true,
    options: [{ label: 'Email' }, { label: 'Phone' }] }] };
  const ask = hookPayload({ hook_event_name: 'PermissionRequest', tool_name: 'AskUserQuestion', tool_input: input });
  const waiting = bridge('question', ask);
  await vi.waitFor(() => expect(cards.size).toBe(1), { timeout: 5000 });
  const [card] = cards.values();
  // Long headers and single options are mirrored as they are.
  expect(card!.questions).toEqual([
    { id: '0', header: 'Deploy region', question: question.question, multiSelect: false, options: question.options },
    { id: '1', header: 'Notify', question: 'Notify the client?', multiSelect: true, options: [{ label: 'Email' }, { label: 'Phone' }] },
  ]);
  card!.answers = { 0: { answers: ['eu-west'] }, 1: { answers: ['Email', 'Phone'] } };
  for (const wake of [...card!.wake]) wake();
  const answered = await waiting;
  expect(answered.code).toBe(0);
  expect(JSON.parse(answered.stdout)).toEqual({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow',
    updatedInput: { ...input, answers: { [question.question]: 'eu-west', 'Notify the client?': 'Email, Phone' } } } } });
  await bridge('question-closed', hookPayload({ tool_name: 'AskUserQuestion', tool_input: { ...input, answers: {} } }));

  // The same question asked again gets a new card; answering in the terminal closes it and ends the wait.
  const again = bridge('question', ask);
  await vi.waitFor(() => expect(cards.size).toBe(2), { timeout: 5000 });
  const second = [...cards.values()][1]!;
  await bridge('question-closed', hookPayload({ tool_name: 'AskUserQuestion', tool_input: { ...input, answers: { [question.question]: 'eu-west' } } }));
  expect(second.closed).toBe(true);
  expect(await again).toEqual({ code: 0, stdout: '', stderr: '' });

  // Esc closes the dialog with no PostToolUse or Stop; once Claude reports the session idle, the card closes.
  const cancelled = bridge('question', ask);
  await vi.waitFor(() => expect(cards.size).toBe(3), { timeout: 5000 });
  await mkdir(join(temp!, 'sessions'), { recursive: true });
  await writeFile(join(temp!, 'sessions', '19.json'), JSON.stringify({ kind: 'interactive', pid: 19, sessionId: session, cwd: root, status: 'idle' }));
  const token = await readFile(join(project.dir, 'terminal', screen.generation + '-claude-token'), 'utf8');
  await screen.handle({ action: 'wait', generation: screen.generation, session, watcher: randomUUID(), start: true }, token, store, () => {}, () => true, async () => {}, port);
  expect([...cards.values()][2]!.closed).toBe(true);
  expect(await cancelled).toEqual({ code: 0, stdout: '', stderr: '' });
});

it('register returns the role with the mode line for clear and compact sources', async () => {
  const { bridge, approvePlan, hookPayload, foreground, transcript, root } = await bridgeFixture();
  const context = (result: { stdout: string }) => JSON.parse(result.stdout).hookSpecificOutput.additionalContext as string;
  expect(context(await bridge('register', hookPayload({ source: 'compact' })))).toContain('No plan is approved. You are planning with the client.');
  await approvePlan();
  expect(context(await bridge('register', hookPayload({ source: 'compact' })))).toContain('Plans `weekly-report` are approved. You are delivering them.');
  const cleared = randomUUID();
  await foreground(cleared);
  expect(context(await bridge('register', { session_id: cleared, transcript_path: transcript, cwd: root, source: 'clear' })))
    .toContain('Plans `weekly-report` are approved. You are delivering them.');
});
