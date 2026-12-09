import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WebSocketServer } from 'ws';
import type { ManagerMessage } from '@open-mercato/cezar-contract';
import { ManagerStore } from './store.ts';
import { claimTerminalOwner, liveTerminalOwner, processBirth, terminalOwner, terminalRecoveryArgs } from './terminal-owner.ts';
import { managerCodexPermissions } from './terminal-options.ts';
import { rollbackTerminal } from './terminal-rollback.ts';
import { nativeNoteRequest, scopedTerminalOwner, syncTerminalDelivery } from './terminal-delivery.ts';

let home: string;
let store: ManagerStore;
let owner: ReturnType<typeof claimTerminalOwner>;
let endpoint: ReturnType<typeof createServer>;
let daemon: WebSocketServer;
let threadId: string;
const id = 'sales';
const queued: Array<{ id: string; clientUserMessageId: string }> = [];
const startedReceipts: string[] = [];
const turns: Array<{ id: string; status: string; completedAt?: number; itemsView?: string; error?: unknown; items: unknown[] }> = [];
let dropReceipt = false;
let turnsListReady = true;
let beforeQueueDelete: (() => void) | undefined;
let beforeQueueList: (() => void) | undefined;
const previous = process.env.CEZ_HOME;
const linux = it.runIf(process.platform === 'linux');
const sync = () => syncTerminalDelivery(store, id, msg => { store.persistMessage(id, msg); });
const chat = (text: string) => {
  const message: ManagerMessage = {
    kind: 'user', text, id: randomUUID(), seq: store.nextSeq(id), at: new Date().toISOString(),
    terminalDelivery: { generation: owner.generation, status: 'queued' },
  };
  store.persistMessage(id, message);
  return message.id;
};

beforeEach(async () => {
  if (process.platform !== 'linux') return;
  home = mkdtempSync(join(tmpdir(), 'cez-terminal-delivery-'));
  process.env.CEZ_HOME = home;
  store = new ManagerStore();
  const now = new Date().toISOString();
  store.mutate(() => [{ id, name: 'Sales', instructions: '', avatar: 0, projects: [id],
    autonomous: true, cronMinutes: 15, jobs: [], createdAt: now, updatedAt: now }]);
  startedReceipts.length = turns.length = queued.length = 0;
  dropReceipt = false;
  turnsListReady = true;
  beforeQueueList = undefined;
  beforeQueueDelete = undefined;
  const path = join(home, 'daemon.sock');
  endpoint = createServer();
  daemon = new WebSocketServer({ server: endpoint });
  daemon.on('connection', ws => ws.on('message', bytes => {
    const { method, params, id: requestId } = JSON.parse(bytes.toString());
    if (requestId === undefined) return;
    let result;
    switch (method) {
      case 'initialize': result = {}; break;
      case 'thread/turns/list':
        if (!turnsListReady) { ws.send(JSON.stringify({ id: requestId, error: { message: 'list_turns is not supported yet' } })); return; }
        result = { data: params.threadId === threadId ? turns : [], nextCursor: null };
        break;
      case 'thread/read': result = { thread: { turns: [...turns].reverse() } }; break;
      case 'thread/queue/list':
        beforeQueueList?.();
        result = { data: queued, nextCursor: null };
        break;
      case 'thread/queue/delete': {
        beforeQueueDelete?.();
        const index = queued.findIndex(item => item.id === params.queuedSubmissionId);
        if (index !== -1) queued.splice(index, 1);
        result = { deleted: index !== -1 };
        break;
      }
      case 'thread/queue/start': {
        const first = queued.shift();
        if (!first || first.id !== params.queuedSubmissionId) throw new Error('Only the head can start');
        startedReceipts.push(first.id);
        result = { turn: { id: randomUUID() } };
        break;
      }
      case 'thread/queue/add': {
        const receipt = { id: randomUUID(), clientUserMessageId: params.clientUserMessageId };
        queued.push(receipt);
        if (dropReceipt) { ws.terminate(); return; }
        result = { queuedSubmission: receipt };
        break;
      }
      default: throw new Error(`Unexpected native request ${method}`);
    }
    ws.send(JSON.stringify({ id: requestId, result }));
  }));
  endpoint.listen(path);
  await once(endpoint, 'listening');
  owner = claimTerminalOwner(store.dir(id), id, home, path, vi.fn());
  threadId = randomUUID();
  owner.bind(threadId);
});

afterEach(async () => {
  if (process.platform !== 'linux') return;
  owner.close();
  for (const ws of daemon.clients) ws.terminate();
  daemon.close();
  await new Promise<void>(resolve => endpoint.close(() => resolve()));
  if (previous === undefined) delete process.env.CEZ_HOME;
  else process.env.CEZ_HOME = previous;
  rmSync(home, { recursive: true, force: true });
});

linux('shows one quiet conversation boundary after clear, including after a cockpit reconnect', async () => {
  await sync();
  expect(store.messages(id)).toHaveLength(0);
  const cleared = randomUUID();
  owner.bind(cleared);
  await sync();
  await syncTerminalDelivery(new ManagerStore(), id, message => store.persistMessage(id, message));
  expect(store.messages(id)).toMatchObject([{ kind: 'notice', id: `terminal-context:${cleared}` }]);
});

linux('delivery to an adopted plain session uses the daemon thread', async () => {
  owner.close();
  // A plain `codex` the cockpit adopted: the owner is its TUI process, the socket Codex's own daemon.
  const tui = spawn('sleep', ['60']);
  try {
    const plain = claimTerminalOwner(store.dir(id), id, home, join(home, 'daemon.sock'), vi.fn(), undefined, undefined,
      { pid: tui.pid!, birth: processBirth(tui.pid!)! });
    owner = plain;
    await plain.ready;
    plain.bind(threadId);
    const clientId = chat('Check the report.');
    await sync();
    expect(queued.map(item => item.clientUserMessageId)).toEqual([clientId]);
    expect(store.message(id, clientId)).toMatchObject({ terminalDelivery: { status: 'accepted', generation: plain.generation, threadId } });
    // Its TUI ended: the thread is no longer the manager's, and nothing more goes to it.
    tui.kill('SIGKILL');
    await once(tui, 'exit');
    expect(liveTerminalOwner(store.dir(id))).toBeUndefined();
    chat('Anything else?');
    await sync();
    expect(queued).toHaveLength(1);
  } finally { tui.kill(); }
});

linux('scopedTerminalOwner and resolvePlanFileOwner accept the main project of a multi-project manager', () => {
  store.update(id, manager => ({ ...manager, projects: [id, 'ops', 'web', 'docs'] }));
  expect(scopedTerminalOwner(store.get(id)!, store.dir(id))?.generation).toBe(owner.generation);
  store.update(id, manager => ({ ...manager, projects: ['ops', id] }));
  expect(scopedTerminalOwner(store.get(id)!, store.dir(id))).toBeUndefined();
});

linux('elects one manager and keeps its generation across native resets', () => {
  expect(() => claimTerminalOwner(store.dir(id), id, home, '/other', vi.fn())).toThrow();
  owner.observeTurn(threadId, 'client-turn', true);
  owner.observeTurn(threadId, 'late-completion', false);
  expect(liveTerminalOwner(store.dir(id))?.activeTurnId).toBe('client-turn');
  const nextThread = randomUUID();
  owner.bind(nextThread);
  expect(liveTerminalOwner(store.dir(id))?.activeTurnId).toBeUndefined();
  expect(liveTerminalOwner(store.dir(id))).toMatchObject({ generation: owner.generation, threadId: nextThread, threads: [threadId, nextThread] });
  owner.close();
  expect(liveTerminalOwner(store.dir(id))).toBeUndefined();
});

linux.each([
  { errorInfo: 'usageLimitExceeded', expected: 'account usage limit' },
  { errorInfo: { httpConnectionFailed: { httpStatusCode: 503 } }, expected: 'stopped before finishing' },
])('retains the client receipt and shows a failed turn once ($expected)', async ({ errorInfo, expected }) => {
  const clientId = chat('Check the report.');
  await sync();
  turns.push({ id: 'failed-turn', status: 'failed', itemsView: 'full', completedAt: Math.floor(Date.now() / 1000),
    error: { codexErrorInfo: errorInfo, message: 'private provider diagnostic' },
    items: [{ type: 'userMessage', id: 'native-user', clientId, content: [{ type: 'text', text: 'Check the report.' }] }] });
  await sync();
  store = new ManagerStore();
  await sync();
  expect(store.message(id, clientId)).toMatchObject({ terminalDelivery: { status: 'delivered' } });
  const notices = store.messages(id).filter(message => message.kind === 'notice');
  expect(notices).toHaveLength(1);
  expect(notices[0]?.text).toContain(expected);
  expect(JSON.stringify(store.messages(id))).not.toContain('private provider diagnostic');
  expect(queued.map(receipt => receipt.clientUserMessageId)).toEqual([clientId]);
});

linux.each([
  { error: { codexErrorInfo: 'usageLimitExceeded', message: "You've hit your usage limit. Try again in 60 minutes." }, limit: { reason: 'usage-limit', until: Date.UTC(2026, 10, 25, 10) } },
  { error: { codexErrorInfo: 'unauthorized', message: 'Your access token could not be refreshed.' }, limit: { reason: 'auth' } },
])('reports the manager\'s own Codex running out ($limit.reason) for the restart card instead of a plain notice', async ({ error, limit }) => {
  const failedAt = Date.UTC(2026, 10, 25, 9);
  const reported: unknown[] = [];
  const poll = () => syncTerminalDelivery(store, id, message => store.persistMessage(id, message), undefined, () => true, () => failedAt,
    undefined, event => reported.push(event));
  const clientId = chat('Check the report.');
  await poll();
  turns.push({ id: 'failed-turn', status: 'failed', itemsView: 'full', completedAt: failedAt / 1000, error,
    items: [{ type: 'userMessage', id: 'native-user', clientId, content: [{ type: 'text', text: 'Check the report.' }] }] });
  await poll();
  expect(reported).toEqual([{ runner: 'codex', ...limit, key: threadId + ':failed-turn' }]);
  expect(store.messages(id).filter(message => message.kind === 'notice')).toHaveLength(0);
});

linux.each([
  { itemsView: 'full', acted: false, retries: true },
  { itemsView: 'full', acted: true, retries: false },
  { itemsView: 'summary', acted: false, retries: false },
  { itemsView: undefined, acted: false, retries: false },
])('retries a quota-rejected wake only with complete evidence (view $itemsView, tool activity $acted)', async ({ itemsView, acted, retries }) => {
  const wakeId = randomUUID();
  const ledger = 'sales/report:done';
  const failedAt = Date.UTC(2026, 10, 25, 9);
  let clock = failedAt + 5_000;
  const poll = () => syncTerminalDelivery(store, id, message => store.persistMessage(id, message), undefined, () => true, () => clock);
  store.updateState(id, state => ({ ...state, followups: [{ ledger, line: 'Check the report.' }], terminalWake: {
    id: wakeId, ledgers: [ledger], text: 'Check the report.', generation: owner.generation, status: 'queued',
  } }));
  await poll();
  turns.push({ id: 'worker-turn', status: 'failed', itemsView, completedAt: failedAt / 1000,
    error: { codexErrorInfo: 'usageLimitExceeded', message: "You've hit your usage limit. Try again in 60 minutes." },
    items: [{ type: 'userMessage', id: 'native-user', clientId: wakeId, content: [{ type: 'text', text: 'Check the report.' }] },
      ...(acted ? [{ type: 'commandExecution', id: 'tool' }] : [])] });
  await poll();
  store = new ManagerStore();
  await poll();
  expect(queued.map(receipt => receipt.clientUserMessageId)).toEqual([wakeId]);
  expect(store.state(id).terminalWake?.retryAt).toBe(retries ? failedAt + 3_600_000 : undefined);
  clock = failedAt + 3_600_001;
  await poll();
  await poll();
  expect(queued).toHaveLength(retries ? 2 : 1);
  expect(store.state(id).followups.map(entry => entry.ledger)).toEqual([ledger]);
  if (retries) expect(queued[1]?.clientUserMessageId).not.toBe(wakeId);
});

linux.each([
  { statusCode: 503, acted: false, retries: true },
  { statusCode: 503, acted: true, retries: false },
  { statusCode: 403, acted: false, retries: false },
])('recovers an untouched worker report across a provider outage (HTTP $statusCode, tool activity $acted)', async ({ statusCode, acted, retries }) => {
  const ledger = 'sales/report:done';
  const wakeId = randomUUID();
  const started = Date.UTC(2026, 10, 25, 9);
  let clock = started;
  const poll = () => syncTerminalDelivery(store, id, message => store.persistMessage(id, message), undefined, () => true, () => clock);
  store.updateState(id, state => ({ ...state, followups: [{ ledger, line: 'Check the report.' }], terminalWake: {
    id: wakeId, ledgers: [ledger], text: 'Check the report.', generation: owner.generation, status: 'queued',
  } }));
  await poll();
  for (const delay of [30_000, 60_000, 120_000, 240_000, 480_000, 900_000, 900_000]) {
    const clientId = queued.at(-1)!.clientUserMessageId;
    turns.unshift({ id: 'failed-' + clientId, status: 'failed', itemsView: 'full', completedAt: clock / 1000,
      error: { codexErrorInfo: { httpConnectionFailed: { httpStatusCode: statusCode } } },
      items: [{ type: 'userMessage', id: 'input-' + clientId, clientId, content: [{ type: 'text', text: 'Check the report.' }] },
        ...(acted ? [{ type: 'commandExecution', id: 'tool' }] : [])] });
    await poll();
    if (!retries) {
      expect(store.state(id).terminalWake?.retryAt).toBeUndefined();
      expect(queued).toHaveLength(1);
      return;
    }
    expect(store.state(id).terminalWake?.retryAt).toBe(clock + delay);
    store = new ManagerStore();
    clock += delay - 1000;
    await poll();
    expect(queued.at(-1)!.clientUserMessageId).toBe(clientId);
    clock += 1000;
    await poll();
    await poll();
    expect(queued.at(-1)!.clientUserMessageId).not.toBe(clientId);
  }
  expect(queued).toHaveLength(8);
  expect(store.messages(id).filter(message => message.kind === 'notice')).toHaveLength(0);
  expect(store.state(id).followups.map(entry => entry.ledger)).toEqual([ledger]);
});

linux('reconciles a lost receipt after restart and projects a single reply, excluding tool output', async () => {
  const first = chat('same text');
  dropReceipt = true;
  await expect(sync()).rejects.toThrow();
  store = new ManagerStore();
  dropReceipt = false;
  await sync();
  expect(queued.map(row => row.clientUserMessageId)).toEqual([first]);
  expect(store.message(id, first)).toMatchObject({ terminalDelivery: { status: 'accepted' } });
  turns.push({ id: 'turn-1', status: 'completed', items: [
    { type: 'userMessage', id: 'u1', clientId: first, content: [{ type: 'text', text: 'same text' }] },
    { type: 'commandExecution', id: 'tool', output: 'private tool detail' },
    { type: 'agentMessage', id: 'reply1', phase: 'final_answer', text: 'Done' },
  ] });
  const second = chat('same text');
  await sync();
  await sync();
  expect(queued.map(row => row.clientUserMessageId)).toEqual([first, second]);
  expect(store.message(id, first)).toMatchObject({ terminalDelivery: { status: 'delivered' } });
  expect(store.messages(id).filter(row => row.kind === 'assistant')).toHaveLength(1);
  expect(JSON.stringify(store.messages(id))).not.toContain('private tool detail');
});

linux('a completed turn names the chat messages it carried and its own last reply, never a later turn\'s', async () => {
  const ended = vi.fn((turn: { turnId: string; replyId?: string }) => {
    if (turn.replyId) expect(store.message(id, turn.replyId)).toBeDefined();
  });
  const poll = () => syncTerminalDelivery(store, id, m => { store.persistMessage(id, m); }, undefined, () => true, Date.now, undefined, undefined, ended);
  const input = chat('From the Peer manager (not the client):\n\nStatus?');
  await poll();
  // T1 was running when the message was queued natively; Codex starts it as T2 once T1 completes.
  turns.push({ id: 't1', status: 'completed', items: [{ type: 'agentMessage', id: 'r1', phase: 'final_answer', text: 'T1 answer' }] });
  turns.push({ id: 't2', status: 'inProgress', items: [{ type: 'userMessage', id: 'u2', clientId: input, content: [{ type: 'text', text: 'Status?' }] }] });
  await poll();
  expect(store.message(id, input)).toMatchObject({ terminalDelivery: { status: 'delivered' } });
  expect(ended.mock.calls.map(([turn]) => turn)).toEqual([{ turnId: 't1', carried: [], replyId: `terminal:${threadId}:r1` }]);
  turns[1] = { id: 't2', status: 'completed', items: [
    { type: 'userMessage', id: 'u2', clientId: input, content: [{ type: 'text', text: 'Status?' }] },
    { type: 'agentMessage', id: 'r2a', phase: 'commentary', text: 'Checking.' },
    { type: 'agentMessage', id: 'r2', phase: 'final_answer', text: 'All green.' },
  ] };
  await poll();
  expect(ended.mock.calls.map(([turn]) => turn).filter((turn) => turn.turnId === 't2')).toContainEqual({ turnId: 't2', carried: [input], replyId: `terminal:${threadId}:r2` });
});

linux('a release hold retains the accepted client input and submits it when released', async () => {
  const input = chat('Check the report');
  await syncTerminalDelivery(store, id, m => { store.persistMessage(id, m); }, undefined, () => false);
  expect(queued).toHaveLength(0);
  expect(store.message(id, input)).toMatchObject({ terminalDelivery: { status: 'queued' } });
  await sync();
  expect(queued.map(item => item.clientUserMessageId)).toEqual([input]);
});

linux('resumes a confirmed client input left in the native queue after an interrupt without reordering the editor queue', async () => {
  const input = chat('My new instruction');
  await sync();
  const receipt = queued[0]!;
  const draft = { id: randomUUID(), clientUserMessageId: randomUUID() };
  queued.unshift(draft);
  turns.push({ id: 'previous', status: 'interrupted', items: [] });
  await sync();
  expect(queued).toEqual([draft, receipt]);
  queued.shift(); // Its author handles their own queued input.
  await sync();
  await sync();
  expect(startedReceipts).toEqual([receipt.id]);
  expect(store.message(id, input)).toMatchObject({ terminalDelivery: { status: 'accepted', receiptId: receipt.id } });
});

linux('rolls a paused terminal back to the old chat replay without stealing an unrelated native input', async () => {
  const accepted = chat('Accepted native instruction');
  await sync();
  const waiting = chat('Locally queued instruction');
  const foreign = { id: randomUUID(), clientUserMessageId: randomUUID() };
  queued.unshift(foreign);
  turnsListReady = false;
  store.update(id, manager => ({ ...manager, inactive: { since: new Date().toISOString() } }));
  const removeHook = vi.fn(async () => {});
  await expect(rollbackTerminal(id, home, removeHook)).rejects.toThrow('Exit the manager terminal');
  owner.close();
  await rollbackTerminal(id, home, removeHook);
  await rollbackTerminal(id, home, removeHook);
  expect(queued).toEqual([foreign]);
  expect(startedReceipts).toEqual([]);
  expect(store.state(id).resume?.chat).toEqual({
    text: 'Accepted native instruction\n\nLocally queued instruction', messageIds: [accepted, waiting], paths: [],
  });
  expect(new ManagerStore().messages(id).map(message => message.id)).toEqual([accepted, waiting]);
  expect(store.get(id)?.inactive).toBeDefined();
});

linux('returns a deleted native receipt to Cezar when the client resumes during deletion', async () => {
  const input = chat('Accepted native instruction');
  await sync();
  store.update(id, manager => ({ ...manager, inactive: { since: new Date().toISOString() } }));
  beforeQueueDelete = () => store.update(id, ({ inactive: _, ...manager }) => manager);
  await syncTerminalDelivery(store, id, message => { store.persistMessage(id, message); },
    undefined, () => false, Date.now, { generation: owner.generation });
  expect(queued).toEqual([]);
  expect(store.message(id, input)).toMatchObject({ terminalDelivery: { status: 'queued' } });
  await sync();
  expect(queued.map(row => row.clientUserMessageId)).toEqual([input]);
});

linux('leaves an owed scheduled job with its existing execution policy during rollback', async () => {
  const job = { id: 'daily', name: 'Totals', prompt: 'Verify totals', everyMinutes: 15, enabled: true };
  const now = new Date().toISOString();
  store.update(id, manager => ({ ...manager, jobs: [job], inactive: { since: now } }));
  store.updateState(id, state => ({ ...state, terminalWake: { id: randomUUID(), generation: owner.generation,
    ledgers: [], text: job.prompt, status: 'queued', job: { id: job.id, name: job.name, runAt: now } } }));
  owner.close();
  const removeHook = vi.fn(async () => {});
  await expect(rollbackTerminal(id, home, removeHook)).rejects.toThrow('scheduled job');
  expect(removeHook).not.toHaveBeenCalled();
  expect(store.state(id).terminalWake?.job?.id).toBe(job.id);
  expect(store.state(id).resume).toBeUndefined();
});

linux('keeps an ambiguous receipt with its original consumer across a rollback attempt', async () => {
  const input = chat('Check the report');
  dropReceipt = true;
  await expect(sync()).rejects.toThrow();
  queued.length = 0;
  store.update(id, manager => ({ ...manager, inactive: { since: new Date().toISOString() } }));
  owner.close();
  const removeHook = vi.fn(async () => {});
  await expect(rollbackTerminal(id, home, removeHook)).rejects.toThrow('receipt or completed turn');
  expect(removeHook).not.toHaveBeenCalled();
  expect(store.state(id).resume).toBeUndefined();
  expect(store.message(id, input)).toMatchObject({ terminalDelivery: { status: 'submitting' } });
});

linux('retains an ambiguous submission without repeating it', async () => {
  const input = chat('Start the task');
  dropReceipt = true;
  await expect(sync()).rejects.toThrow();
  queued.length = 0;
  dropReceipt = false;
  await sync();
  await sync();
  expect(store.message(id, input)).toMatchObject({ terminalDelivery: { status: 'uncertain' } });
  expect(queued).toEqual([]);
});

linux('acknowledges only worker events seen by a completed native turn', async () => {
  const wake = randomUUID();
  const first = { ledger: 'worker:1', line: 'First result' };
  const second = { ledger: 'worker:2', line: 'Later question' };
  store.updateState(id, state => ({ ...state, followups: [first],
    terminalWake: { id: wake, ledgers: [first.ledger], generation: owner.generation, text: 'Verify first result', status: 'queued' } }));
  await sync();
  store.updateState(id, state => ({ ...state, followups: [...state.followups, second] }));
  turns.push({ id: 'verify', status: 'inProgress', items: [
    { type: 'userMessage', id: 'from-cezar', clientId: wake, content: [{ type: 'text', text: 'Verify first result' }] },
  ] });
  await sync();
  expect(store.state(id).followups).toEqual([first, second]);
  turns[0]!.status = 'completed';
  store = new ManagerStore();
  await sync();
  expect(store.state(id).followups).toEqual([second]);
  expect(store.messages(id).filter(m => m.kind === 'user')).toEqual([]);
  expect(queued).toHaveLength(1);
});

linux('retracts an admitted credential wake after withdrawal and preserves other pending work', async () => {
  const expired = { ledger: 'credential:sales/plan:wait', line: 'Retry supplier' };
  const worker = { ledger: 'worker-done', line: 'Verify independent work' };
  const wake = { id: randomUUID(), status: 'queued' as const, generation: owner.generation,
    text: 'Retry supplier, then verify work', ledgers: [expired.ledger, worker.ledger] };
  store.updateState(id, state => ({ ...state, followups: [expired, worker], terminalWake: wake }));
  await sync();
  expect(queued.map(row => row.clientUserMessageId)).toEqual([wake.id]);
  store.updateState(id, state => ({ ...state, followups: [worker] }));
  turns.push({ id: 'interrupted', status: 'interrupted', items: [] });
  await sync();
  expect(startedReceipts).toEqual([]);
  expect(queued).toEqual([]);
  expect(store.state(id).terminalWake).toBeUndefined();
  expect(store.state(id).followups).toEqual([worker]);
});

linux('rechecks a worker wake disabled while looking up the interrupted queue head', async () => {
  store.updateState(id, state => ({ ...state, terminalWake: {
    id: randomUUID(), ledgers: ['worker:1'], generation: owner.generation, text: 'Worker outcome', status: 'queued',
  } }));
  await sync();
  expect(queued).toHaveLength(1);
  turns.push({ id: 'prior', status: 'interrupted', items: [] });
  beforeQueueList = () => store.update(id, manager => ({ ...manager, followUp: false }));
  await sync();
  expect(queued).toHaveLength(1);
  expect(startedReceipts).toEqual([]);
});

linux('drops a scheduled job an older release staged, enabled or not, before making a native submission', async () => {
  const job = { id: 'daily', name: 'Sales totals', runAt: new Date().toISOString() };
  store.update(id, manager => ({ ...manager, jobs: [{ ...job, prompt: 'Totals', everyMinutes: 5, enabled: true }] }));
  store.updateState(id, state => ({ ...state, terminalWake: {
    id: randomUUID(), ledgers: [], job, generation: owner.generation, text: 'Totals', status: 'queued',
  } }));
  await sync();
  expect(queued).toEqual([]);
  expect(store.state(id).terminalWake).toBeUndefined();
});

linux('finds the receipt in the original thread after a different terminal takes ownership', async () => {
  const input = chat('Read the brief');
  await sync();
  turns.push({ id: 'original-turn', status: 'completed', items: [
    { type: 'userMessage', id: 'original-user', clientId: input, content: [{ type: 'text', text: 'Read the brief' }] },
    { type: 'agentMessage', id: 'original-reply', phase: 'final_answer', text: 'Brief read' },
  ] });
  owner.close();
  owner = claimTerminalOwner(store.dir(id), id, home, join(home, 'daemon.sock'), vi.fn());
  owner.bind(randomUUID());
  await sync();
  expect(store.message(id, input)).toMatchObject({ terminalDelivery: { status: 'delivered', threadId } });
  expect(store.messages(id).filter(row => row.kind === 'assistant')).toHaveLength(1);
  expect(queued).toHaveLength(1);
});

linux('loads redaction values only when new native text is ready to publish', async () => {
  const prepare = vi.fn(async () => { store.addSecretValues(['private-test-token']); });
  const publish = vi.fn((message: ManagerMessage) => { store.persistMessage(id, message); });
  const poll = () => syncTerminalDelivery(store, id, publish, prepare);
  await poll();
  expect(prepare).not.toHaveBeenCalled();
  turns.push({ id: 'native-turn', status: 'completed', items: [
    { type: 'agentMessage', id: 'r1', phase: 'final_answer', text: 'received private-test-token' },
  ] });
  await poll();
  await poll();
  expect(prepare).toHaveBeenCalledTimes(1);
  expect(publish).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(store.messages(id))).not.toContain('private-test-token');
});

linux('reserves a cold project without publishing an unverified socket or replacing its saved conversation', async () => {
  const dir = store.dir(id);
  const generation = owner.generation;
  owner.close();
  let fail!: (error: Error) => void;
  const socket = new Promise<string>((_, reject) => { fail = reject; });
  const lost = vi.fn();
  const starting = claimTerminalOwner(dir, id, home, () => socket, lost);
  try {
    expect(terminalOwner(dir)?.generation).toBe(generation);
    const otherAccount = vi.fn(async () => '/other');
    expect(() => claimTerminalOwner(dir, id, home, otherAccount, vi.fn())).toThrow();
    expect(otherAccount).not.toHaveBeenCalled();
    fail(new Error('Selected account unavailable'));
    await expect(starting.ready).rejects.toThrow('Selected account unavailable');
    expect(lost).toHaveBeenCalledOnce();
    expect(terminalOwner(dir)?.generation).toBe(generation);
  } finally { starting.close(); }
  owner = claimTerminalOwner(dir, id, home, '/recovered', vi.fn());
  expect(liveTerminalOwner(dir)?.socket).toBe('/recovered');
});

it('saves only reproducible terminal settings for unattended recovery', () => {
  expect(terminalRecoveryArgs([])).toEqual([]);
  const options = ['--no-alt-screen', '--sandbox', 'read-only', '--ask-for-approval', 'never', '-m', 'fixture-model'];
  expect(terminalRecoveryArgs(options)).toEqual(options);
  expect(terminalRecoveryArgs(['--model=fixture', '--no-alt-screen'])).toEqual(['--no-alt-screen', '--model', 'fixture']);
  expect(terminalRecoveryArgs(['--model=fixture-model', '--config=model_reasoning_effort=high', '--profile=fixture']))
    .toEqual(['--model', 'fixture-model', '-c', 'model_reasoning_effort=high', '--profile', 'fixture']);
  expect(terminalRecoveryArgs(['--config', 'model_reasoning_effort="ultra"']))
    .toEqual(['-c', 'model_reasoning_effort="ultra"']);
  for (const unsafe of [
    ['--no-alt-screen=value'], ['--no-alt-screen', 'private prompt'],
    ['a private client prompt'], ['--remote', 'https://another-host'], ['-C', '/other'],
    ['-c', 'provider.secret="fixture-token"'], ['--sandbox'], ['constructor', 'value'],
    ['--config=provider.secret=fixture-token'], ['--profile='], ['--model=secret=other'],
    ['--config=model_reasoning_effort="high'], ['--config=model_reasoning_effort=unknown'],
  ]) expect(terminalRecoveryArgs(unsafe)).toBeUndefined();
});

linux('acknowledges only the client’s explicit note request in the current native turn', async () => {
  const note = randomUUID();
  const message = { type: 'userMessage', id: 'native-input', clientId: null, content: [{ type: 'text', text: 'Read the brief' }] };
  const turn = { id: 'native-turn', status: 'inProgress', items: [message] };
  turns.push(turn);
  expect(await nativeNoteRequest(store, id, note)).toBeUndefined();
  message.content[0]!.text = 'Mark note ' + note + ' as read';
  expect(await nativeNoteRequest(store, id, randomUUID())).toBeUndefined();
  expect(await nativeNoteRequest(store, id, note)).toBe('terminal:' + threadId + ':native-input');
  turn.status = 'completed';
  expect(await nativeNoteRequest(store, id, note)).toBeUndefined();
  turn.status = 'inProgress';
  owner.bind(randomUUID());
  expect(await nativeNoteRequest(store, id, note)).toBeUndefined();
});

it('starts a new Codex manager with full access unless the client chose its permissions', () => {
  const full = ['--sandbox', 'danger-full-access', '--ask-for-approval', 'never'];
  expect(managerCodexPermissions([])).toEqual(full);
  expect(managerCodexPermissions(['--no-alt-screen', '-m', 'fixture'])).toEqual(['--no-alt-screen', '-m', 'fixture', ...full]);
  expect(terminalRecoveryArgs(managerCodexPermissions([]))).toEqual(full);
  for (const own of [['-s', 'workspace-write'], ['--ask-for-approval', 'on-request'], ['-a', 'untrusted'], ['--profile', 'fixture'], ['-p', 'fixture']])
    expect(managerCodexPermissions(own)).toEqual(own);
});

linux('a follow-up queued while the question waits is delivered after it resolves', async () => {
  // The manager's turn is open on a native question: the report must queue, not steer or start a turn.
  owner.observeTurn(threadId, 'asking', true);
  turns.push({ id: 'asking', status: 'inProgress', items: [
    { type: 'userMessage', id: 'u1', content: [{ type: 'text', text: 'Plan the export' }] },
  ] });
  const report = chat('Worker report: the export finished.');
  await sync();
  expect(queued.map(row => row.clientUserMessageId)).toEqual([report]);
  expect(startedReceipts).toEqual([]);
  expect(store.message(id, report)).toMatchObject({ terminalDelivery: { status: 'accepted' } });

  // The client answers; Codex finishes the turn and starts the queued report on its own.
  turns[0] = { ...turns[0]!, status: 'completed', completedAt: Math.floor(Date.now() / 1000) };
  owner.observeTurn(threadId, 'asking', false);
  queued.length = 0;
  turns.push({ id: 'report-turn', status: 'completed', completedAt: Math.floor(Date.now() / 1000), items: [
    { type: 'userMessage', id: 'u2', clientId: report, content: [{ type: 'text', text: 'Worker report: the export finished.' }] },
    { type: 'agentMessage', id: 'reply', phase: 'final_answer', text: 'Noted.' },
  ] });
  await sync();
  expect(store.message(id, report)).toMatchObject({ terminalDelivery: { status: 'delivered' } });
  expect(startedReceipts).toEqual([]);
});
