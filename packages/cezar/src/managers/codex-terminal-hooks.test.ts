import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import WebSocket, { WebSocketServer } from 'ws';
import { openCodexTerminalConnection } from './codex-terminal-launch.ts';
import { ESCALATION_MESSAGE } from './escalation-check.ts';
import { configureTerminalHook, runTerminalCommand } from './terminal-cli.ts';
import { hookCommand } from './terminal-hook.ts';
import { claimTerminalOwner } from './terminal-owner.ts';
import { cockpitQuestionMirror } from './terminal-questions.ts';
import { ManagerStore } from './store.ts';

const linux = it.runIf(process.platform === 'linux');
let home: string;
let root: string;
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'cezar-codex-hooks-')));
  root = join(home, 'sales');
  mkdirSync(root);
  vi.stubEnv('CEZ_HOME', home);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); rmSync(home, { recursive: true, force: true }); });

function registerLead() {
  writeFileSync(join(home, 'config.json'), JSON.stringify({ projects: [{ root, id: 'sales', name: 'Sales' }] }));
  const now = new Date().toISOString();
  new ManagerStore().mutate(() => [{ id: 'lead', name: 'Lead', instructions: '', avatar: 0,
    projects: ['sales'], autonomous: true, cronMinutes: 15, jobs: [], createdAt: now, updatedAt: now }]);
}

function approvePlan() {
  mkdirSync(join(root, '.ai', 'cezar', 'plans'), { recursive: true });
  writeFileSync(join(root, '.ai', 'cezar', 'plans', 'weekly-report.md'),
    '# Weekly sales report\nStatus: approved\n\n## Approval\nClient said go.\n\n## Goal and success\nThe client gets a weekly report.\n\n## Steps\n- [ ] build: Build the report. Done when: it renders.\n');
}

/** Runs one hook command with `payload` on stdin and returns what it printed. */
async function hook(command: string, payload: unknown) {
  vi.spyOn(process, 'stdin', 'get').mockReturnValue(Readable.from([Buffer.from(JSON.stringify(payload))]) as typeof process.stdin);
  let stdout = '';
  let stderr = '';
  const out = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => { stdout += String(chunk); return true; });
  const err = vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => { stderr += String(chunk); return true; });
  try {
    const exitCode = await runTerminalCommand([command]);
    return { exitCode, stdout, stderr };
  } finally { out.mockRestore(); err.mockRestore(); }
}

it('install adds the cezar PreToolUse and Stop groups and keeps user hooks; remove drops them', async () => {
  const path = join(root, '.codex', 'hooks.json');
  const original = { hooks: {
    PreToolUse: [{ matcher: 'shell', hooks: [{ type: 'command', command: 'echo check' }] }],
    Stop: [{ hooks: [{ type: 'command', command: 'echo finished' }] }],
  } };
  mkdirSync(join(root, '.codex'));
  writeFileSync(path, JSON.stringify(original));
  const read = () => JSON.parse(readFileSync(path, 'utf8'));
  // An install from before this change had only the SessionStart group; `auto` upgrades it.
  writeFileSync(path, JSON.stringify({ hooks: { ...original.hooks, SessionStart: [{ hooks: [{ type: 'command', command: hookCommand() }] }] } }));
  await Promise.all([configureTerminalHook(root, 'auto'), configureTerminalHook(root, 'auto')]);
  expect(read().hooks).toEqual({
    SessionStart: [{ hooks: [{ type: 'command', command: hookCommand('context') }] }],
    PreToolUse: [original.hooks.PreToolUse[0], { matcher: 'request_user_input', hooks: [{ type: 'command', command: hookCommand('pretool') }] }],
    Stop: [original.hooks.Stop[0], { hooks: [{ type: 'command', command: hookCommand('stop') }] }],
  });
  await configureTerminalHook(root, 'install');
  expect(read().hooks.PreToolUse).toHaveLength(2);
  await configureTerminalHook(root, 'remove');
  expect(read()).toEqual(original);
});

linux('pretool denies the first delivery question; stop pushes back once and allows when stop_hook_active', async () => {
  registerLead();
  const owner = claimTerminalOwner(new ManagerStore().dir('lead'), 'sales', root, '/unused', vi.fn());
  try {
    const session = randomUUID();
    owner.bind(session);
    const base = { session_id: session, cwd: root, model: 'gpt', permission_mode: 'default', transcript_path: null };
    const question = { ...base, hook_event_name: 'PreToolUse', turn_id: 'turn-1', tool_name: 'request_user_input', tool_use_id: 'call_1', tool_input: { questions: [] } };
    const stop = (turn: string, active: boolean) => ({ ...base, hook_event_name: 'Stop', turn_id: turn, stop_hook_active: active,
      last_assistant_message: 'Could you confirm the deploy target?' });

    // Planning: questions reach the client.
    expect(await hook('pretool', question)).toEqual({ exitCode: 0, stdout: '', stderr: '' });
    approvePlan();
    const denied = await hook('pretool', { ...question, turn_id: 'turn-2' });
    expect(denied.exitCode).toBe(2);
    expect(denied.stderr).toContain('Plans `weekly-report` are approved. You are delivering them.');
    expect(denied.stderr).toContain(ESCALATION_MESSAGE);
    expect((await hook('pretool', { ...question, turn_id: 'turn-2' })).exitCode).toBe(0);

    const pushed = await hook('stop', stop('turn-3', false));
    expect(pushed.exitCode).toBe(2);
    expect(pushed.stderr).toContain(ESCALATION_MESSAGE);
    expect((await hook('stop', stop('turn-3', true))).exitCode).toBe(0);
    expect((await hook('stop', stop('turn-4', true))).exitCode).toBe(0);

    // Another Codex session in the same root is not the manager, and unreadable input allows.
    expect((await hook('stop', { ...stop('turn-5', false), session_id: randomUUID() })).exitCode).toBe(0);
    vi.spyOn(process, 'stdin', 'get').mockReturnValue(Readable.from([Buffer.from('not json')]) as typeof process.stdin);
    expect(await runTerminalCommand(['stop'])).toBe(0);
  } finally { owner.close(); }
});

linux('with Cezar down, SessionStart in the home says the session is not the manager', async () => {
  registerLead();
  vi.stubEnv('CEZ_API_URL', 'http://127.0.0.1:9');
  const lines: string[] = [];
  const log = vi.spyOn(console, 'log').mockImplementation((line: string) => { lines.push(line); });
  const payload = { hook_event_name: 'SessionStart', session_id: randomUUID(), source: 'startup', model: 'gpt', permission_mode: 'default', transcript_path: null };
  expect((await hook('context', { ...payload, cwd: root })).exitCode).toBe(0);
  const notice = 'Cezar isn\'t running, so this session is not the Lead manager. Start Cezar and relaunch.';
  expect(lines.map(line => JSON.parse(line))).toEqual([{ systemMessage: notice, hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: notice } }]);
  // A subfolder is not the home: nothing at all.
  mkdirSync(join(root, 'docs'));
  expect((await hook('context', { ...payload, cwd: join(root, 'docs') })).exitCode).toBe(0);
  expect(lines).toHaveLength(1);
  log.mockRestore();
});

/** A stand-in for the cockpit's three terminal-question routes. */
function fakeCockpit() {
  const cards = new Map<string, { body: unknown; answers?: unknown; closed?: boolean }>();
  const deleted: string[] = [];
  const read = async (req: IncomingMessage) => { let text = ''; for await (const chunk of req) text += chunk; return JSON.parse(text); };
  const server: Server = createServer(async (req, res) => {
    const url = new URL(req.url!, 'http://127.0.0.1');
    const match = /^\/api\/v1\/workspace\/managers\/lead\/terminal-questions(?:\/([^/]+)(\/answer)?)?$/.exec(url.pathname);
    if (!match) { res.writeHead(404).end(); return; }
    const requestId = match[1] && decodeURIComponent(match[1]);
    if (req.method === 'POST' && !requestId) {
      const body = await read(req) as { requestId: string };
      cards.set(body.requestId, { body });
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ cardId: 'card-' + body.requestId }));
    } else if (req.method === 'GET' && requestId && match[2]) {
      const card = cards.get(requestId);
      if (!card || card.closed) res.writeHead(410).end('{}');
      else if (card.answers) res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ answers: card.answers }));
      else setTimeout(() => res.writeHead(204).end(), 20);
    } else if (req.method === 'DELETE' && requestId) {
      deleted.push(requestId);
      const card = cards.get(requestId);
      if (card) card.closed = true;
      res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}');
    } else res.writeHead(405).end();
  });
  return { server, cards, deleted };
}

async function until(check: () => boolean, ms = 2000) {
  for (let i = 0; i < ms / 10 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 10));
  expect(check()).toBe(true);
}

linux('the proxy mirrors a foreground requestUserInput, relays the cockpit answer, and closes the card when the TUI answers first', async () => {
  const upstream = createServer();
  const daemon = new WebSocketServer({ server: upstream });
  const socket = join(home, 'daemon.sock');
  upstream.listen(socket);
  await once(upstream, 'listening');
  const cockpit = fakeCockpit();
  cockpit.server.listen(0, '127.0.0.1');
  await once(cockpit.server, 'listening');
  const address = cockpit.server.address() as { port: number };
  const generation = randomUUID();
  const mirror = cockpitQuestionMirror(async () => `http://127.0.0.1:${address.port}`, 'lead', generation);
  const proxy = await openCodexTerminalConnection(socket, root, vi.fn(), vi.fn(), [], mirror);
  const connection = once(daemon, 'connection');
  const client = new WebSocket(`ws+unix://${proxy.path}:/`);
  const opened = once(client, 'open');
  const toDaemon: unknown[] = [];
  const toClient: unknown[] = [];
  client.on('message', (data) => toClient.push(JSON.parse(data.toString())));
  try {
    const [peer] = await connection as [WebSocket];
    peer.on('message', (data) => toDaemon.push(JSON.parse(data.toString())));
    await opened;
    const threadId = randomUUID();
    client.send(JSON.stringify({ id: 'init', method: 'initialize', params: { clientInfo: { name: 'codex-tui' } } }));
    client.send(JSON.stringify({ id: 1, method: 'thread/start', params: { threadSource: 'user' } }));
    await until(() => toDaemon.length === 2);
    peer.send(JSON.stringify({ id: 1, result: { approvalPolicy: 'never', approvalsReviewer: 'user', sandbox: { type: 'readOnly' },
      thread: { id: threadId, cwd: root, threadSource: 'user', forkedFromId: null, parentThreadId: null } } }));
    await until(() => toClient.length === 1);
    const ask = (id: number, thread = threadId) => ({ id, method: 'item/tool/requestUserInput', params: { threadId: thread, turnId: 'turn-1', itemId: `call_${id}`, isBlocking: true,
      questions: [{ id: 'target', header: 'Target', question: 'Which target?', isOther: true, isSecret: false, options: [{ label: 'Staging', description: 'safe' }, { label: 'Production', description: 'live' }] }] } });

    // The cockpit answers first: the daemon gets the answer and the TUI still saw the request.
    peer.send(JSON.stringify(ask(7)));
    await until(() => cockpit.cards.has('call_7'));
    expect(cockpit.cards.get('call_7')!.body).toEqual({ generation, threadId, requestId: 'call_7',
      questions: [{ id: 'target', header: 'Target', question: 'Which target?', multiSelect: false, options: [{ label: 'Staging', description: 'safe' }, { label: 'Production', description: 'live' }] }] });
    expect(toClient).toContainEqual(ask(7));
    cockpit.cards.get('call_7')!.answers = { target: { answers: ['Staging'] } };
    await until(() => toDaemon.some((frame) => (frame as { id?: unknown }).id === 7));
    expect(toDaemon.at(-1)).toEqual({ id: 7, result: { answers: { target: { answers: ['Staging'] } } } });

    // The TUI answers first: its reply goes through untouched and the card closes.
    peer.send(JSON.stringify(ask(8)));
    await until(() => cockpit.cards.has('call_8'));
    const tui = { id: 8, result: { answers: { target: { answers: ['Production'] } } } };
    client.send(JSON.stringify(tui));
    await until(() => cockpit.deleted.includes('call_8'), 500);
    expect(toDaemon.filter((frame) => (frame as { id?: unknown }).id === 8)).toEqual([tui]);

    // Another surface resolved it: the daemon says so and the card closes.
    peer.send(JSON.stringify(ask(9)));
    await until(() => cockpit.cards.has('call_9'));
    peer.send(JSON.stringify({ method: 'serverRequest/resolved', params: { threadId, requestId: 9 } }));
    await until(() => cockpit.deleted.includes('call_9'), 500);

    // A long header with one option is mirrored; a secret question never leaves the terminal.
    const single = { ...ask(11), params: { ...ask(11).params, questions: [{ id: 'go', header: 'Production deploy ok', question: 'Ship it?', isOther: false, isSecret: false, options: [{ label: 'Yes', description: 'ship' }] }] } };
    peer.send(JSON.stringify(single));
    await until(() => cockpit.cards.has('call_11'));
    expect((cockpit.cards.get('call_11')!.body as { questions: unknown }).questions).toEqual([{ id: 'go', header: 'Production deploy ok', question: 'Ship it?', multiSelect: false, options: [{ label: 'Yes', description: 'ship' }] }]);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const secret = { ...ask(12), params: { ...ask(12).params, questions: [{ id: 'token', header: 'Token', question: 'Paste the token', isOther: false, isSecret: true, options: null }] } };
    peer.send(JSON.stringify(secret));
    await until(() => warn.mock.calls.length === 1);
    expect(String(warn.mock.calls[0]?.[0])).toContain('a secret question');
    expect(cockpit.cards.has('call_12')).toBe(false);

    // A background thread's question is not mirrored.
    peer.send(JSON.stringify(ask(10, randomUUID())));
    await until(() => toClient.some((frame) => (frame as { id?: unknown }).id === 10));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(cockpit.cards.has('call_10')).toBe(false);
  } finally {
    client.terminate();
    await proxy.close();
    for (const ws of daemon.clients) ws.terminate();
    daemon.close();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
    cockpit.server.closeAllConnections();
    await new Promise<void>((resolve) => cockpit.server.close(() => resolve()));
  }
});
