import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Agent, request } from 'undici';
import { z } from 'zod';
import { resolveModelIdentity } from '../core/model-identity.ts';
import { resolveOpencodeExecutable } from '../core/opencode-model-catalog.ts';

import { observeOpenCodeActivity } from './opencode-activity.ts';
import { openCodeResetHook } from './opencode-reset.ts';

const run = promisify(execFile);
const cliSettings = z.looseObject({ plugins: z.array(z.unknown()).optional() });
const created = z.object({ data: z.object({ id: z.string().startsWith('ses_'), location: z.object({ directory: z.string() }) }) });
const endpoint = z.object({ url: z.url(), password: z.string().min(1) });
const promptReceipt = z.object({ sessionID: z.string(), id: z.string() });
const nativeMessage = z.object({
  type: z.string(), id: z.string(), text: z.string().optional(), outcome: z.string().optional(), finish: z.string().optional(),
  time: z.object({ created: z.number() }).optional(),
  cost: z.number().finite().positive().optional().catch(undefined),
  content: z.array(z.object({ type: z.string(), text: z.string().optional() })).optional(),
});
const page = z.object({ data: z.array(nativeMessage), cursor: z.object({ next: z.string().nullish() }) });

export function openCodeInputId(id: string) {
  return 'msg_cezar_' + createHash('sha256').update(id).digest('hex');
}

export class OpenCodeForegroundError extends Error {}

export interface OpenCodeTerminalMessage {
  id: string;
  kind: 'user' | 'assistant';
  text: string;
  at?: number;
  replyTo?: string;
  costUsd?: number;
  completed?: boolean;
  ended?: boolean;
  current?: boolean;
}

async function terminalSettings(env: NodeJS.ProcessEnv) {
  const inline = cliSettings.parse(JSON.parse(env.OPENCODE_CLI_CONFIG_CONTENT || '{}'));
  if (inline.plugins) return inline;
  const config = env.OPENCODE_CONFIG_DIR ?? join(env.XDG_CONFIG_HOME ?? join(env.HOME ?? homedir(), '.config'), 'opencode');
  try {
    const global = cliSettings.parse(JSON.parse(await readFile(join(config, 'cli.json'), 'utf8')));
    return { ...inline, plugins: global.plugins };
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
    return inline;
  }
}

/** The `{ sessionID, messageID, lastMessage? }` turn the OpenCode hook adapter reads. Returns the push back, or undefined to allow. */
export type OpenCodeHookCheck = (kind: 'question' | 'turnEnd', turn: { sessionID: string; messageID: string; lastMessage?: string }) => Promise<string | undefined>;

/** Prepare under the manager lease, then pass program and env to the owning PTY. */
export async function prepareOpenCodeTerminal(options: {
  onTurn?: () => void;
  reset?: { stateDir: string; role(): Promise<string | undefined>; commit(previous: string, next: string): void; check?: OpenCodeHookCheck };
  cwd: string; role: string; title: string; model?: string; resume?: string; env?: Record<string, string>; bin?: string;
}) {
  const cwd = await realpath(options.cwd);
  const bin = resolveOpencodeExecutable(options.bin);
  const env = { ...process.env, ...options.env };
  const api = async (operation: string, ...args: string[]): Promise<unknown> => {
    try {
      const { stdout } = await run(bin, ['api', operation, ...args], { cwd, env, timeout: 15_000, maxBuffer: 16_000_000 });
      return stdout.trim() ? JSON.parse(stdout) : undefined;
    } catch {
      throw new Error(`OpenCode could not complete ${operation}.`);
    }
  };
  const identity = resolveModelIdentity('opencode', options.model);
  const [modelId, variant] = identity?.model.split('#', 2) ?? [];
  const model = identity && { providerID: identity.provider, id: modelId, ...(variant ? { variant } : {}) };
  const settings = await terminalSettings(env);
  const session = created.parse(options.resume
    ? await api('session.get', '--param', 'sessionID=' + options.resume)
    : await api('session.create', '--data', JSON.stringify({ location: { directory: cwd }, title: options.title, model }))).data;
  if (options.resume && options.resume !== session.id) throw new Error('OpenCode returned a different saved session.');
  if (await realpath(session.location.directory) !== cwd) throw new Error('OpenCode created a session outside this project.');
  let sessionId = session.id;
  const state = env.XDG_STATE_HOME ?? join(env.HOME ?? homedir(), '.local/state');
  const service = endpoint.parse(JSON.parse(await readFile(join(state, 'opencode/service.json'), 'utf8')));
  const origin = new URL(service.url);
  if (origin.protocol !== 'http:' || !['127.0.0.1', '[::1]', 'localhost'].includes(origin.hostname) ||
    origin.username || origin.password) throw new Error('The managed OpenCode service must be local.');
  const headers = { authorization: 'Basic ' + Buffer.from('opencode:' + service.password).toString('base64'), 'content-type': 'application/json' };
  const sessionPath = '/api/session/' + encodeURIComponent(sessionId);
  const serviceRequest = async (path: string, method: 'GET' | 'PUT' | 'POST' | 'DELETE', body?: unknown): Promise<unknown> => {
    const response = await fetch(new URL(path, origin), { method, headers, body: JSON.stringify(body),
      redirect: 'error', signal: AbortSignal.timeout(15_000) });
    if (!response.ok) throw new Error(`The managed OpenCode service returned HTTP ${response.status}.`);
    if (method === 'GET') return response.json();
    await response.body?.cancel();
  };
  if (options.resume && model) await serviceRequest(sessionPath + '/model', 'POST', { model });
  const rolePath = (thread: string) => '/api/experimental/session/' + encodeURIComponent(thread) + '/instructions/entries/cezar-manager';
  await serviceRequest(rolePath(sessionId), 'PUT', { value: options.role });
  if (!options.resume) {
    const firstPage = page.parse(await serviceRequest(sessionPath + '/message?limit=1', 'GET'));
    if (firstPage.data.length) throw new Error('OpenCode received an input before the manager terminal was ready.');
  }

  const dir = await mkdtemp(join(tmpdir(), 'cez-oc-'));
  const socket = join(dir, 'tui.sock');
  const bridge = new Agent({ connect: { socketPath: socket } });
  const resetSocket = options.reset && join(dir, 'reset.sock');
  const plugin = { package: fileURLToPath(new URL('./opencode-tui/', import.meta.url)), options: { socket, sessionId, cwd, resetSocket } };
  let closed = false;
  async function confirms(path: string) {
    if (closed) return false;
    try {
      const response = await request('http://localhost/' + path, { dispatcher: bridge, signal: AbortSignal.timeout(2000) });
      await response.body.dump();
      return response.statusCode === 204;
    } catch { return false; }
  }
  const reset = options.reset;
  let activity: ReturnType<typeof observeOpenCodeActivity> | undefined;
  let closeHook: (() => Promise<void>) | undefined;
  if (reset && resetSocket) {
    try {
      const transfer = async (previous: string, next: string, proof: string) => {
        if (previous !== sessionId || closed) return;
        const role = await reset.role();
        if (!role) return;
        const row = created.parse(await api('session.get', '--param', 'sessionID=' + next)).data;
        if (row.id !== next || await realpath(row.location.directory) !== cwd || !await confirms(proof)) return;
        await serviceRequest(rolePath(next), 'PUT', { value: role });
        try {
          if (closed || sessionId !== previous || !await confirms(proof)) throw new Error('OpenCode left the replacement conversation.');
          reset.commit(previous, next);
          sessionId = next;
          activity?.refresh();
        } catch (error) {
          await serviceRequest(rolePath(next), 'DELETE');
          throw error;
        }
      };
      // Creation and the first prompt can arrive together. Commit one owner at a time.
      let pending = Promise.resolve();
      closeHook = await openCodeResetHook(cwd, reset.stateDir, resetSocket, async (next, message) => {
        const previous = sessionId;
        if (next === previous) return;
        const proof = ['candidate', previous, next, message].join('/');
        if (!await confirms(proof)) return;
        const ready = pending.then(() => transfer(previous, next, proof));
        pending = ready.catch(() => {});
        return ready;
      }, async (thread, kind) => {
        if (closed || thread !== sessionId || !reset.check) return;
        // A synthetic push back is not a user row, so the turn key stays put and the budget holds.
        const rows = await terminal.messages(thread);
        const start = rows.map(row => row.kind).lastIndexOf('user');
        if (start < 0) return;
        const lastMessage = rows.slice(start + 1).filter(row => row.kind === 'assistant' && row.text).pop()?.text;
        const turn = { sessionID: thread, messageID: rows[start]!.id, ...(lastMessage ? { lastMessage } : {}) };
        return reset.check(kind === 'idle' ? 'turnEnd' : 'question', turn);
      });
    } catch (error) {
      await bridge.destroy();
      await rm(dir, { recursive: true, force: true });
      throw error;
    }
  }
  activity = observeOpenCodeActivity(origin, headers, () => sessionId, () => serviceRequest('/api/session/active', 'GET'), options.onTurn);
  const terminal = {
    activity: activity.activity,
    activityRevision: activity.revision,
    get sessionId() { return sessionId; },
    program: { file: bin, args: ['--session', sessionId] },
    env: { ...options.env, OPENCODE_CLI_CONFIG_CONTENT: JSON.stringify({ ...settings, plugins: [...settings.plugins ?? [], plugin] }) },
    async retireRole(thread: string) {
      if (thread !== sessionId) await serviceRequest(rolePath(thread), 'DELETE');
    },
    foreground(expected = sessionId) { return confirms('foreground/' + expected); },
    async deliver(input: { id: string; text: string }, expected = sessionId) {
      if (closed) throw new Error('The managed OpenCode terminal has closed.');
      const id = openCodeInputId(input.id);
      const response = await request('http://localhost/prompt/' + expected, { dispatcher: bridge, method: 'POST',
        body: JSON.stringify({ id, text: input.text }), signal: AbortSignal.timeout(15_000) });
      const body = await response.body.text();
      if (response.statusCode === 409) throw new OpenCodeForegroundError('The managed OpenCode session is not in the foreground.');
      if (response.statusCode !== 200) throw new Error('OpenCode did not confirm delivery.');
      const receipt = promptReceipt.parse(JSON.parse(body));
      if (receipt.id !== id || receipt.sessionID !== expected) throw new Error('OpenCode returned a receipt for another input.');
      return id;
    },
    async messages(expected = sessionId): Promise<OpenCodeTerminalMessage[]> {
      const result: OpenCodeTerminalMessage[] = [];
      let cursor: string | null | undefined;
      let input: OpenCodeTerminalMessage | undefined;
      let turn: OpenCodeTerminalMessage[] = [];
      let overlapping = false;
      let finalReply = false;
      do {
        const query = new URLSearchParams(cursor ? { cursor } : { order: 'asc' });
        const next = page.parse(await serviceRequest('/api/session/' + encodeURIComponent(expected) + '/message?' + query, 'GET'));
        for (const row of next.data) {
          if (row.type === 'idle') {
            for (const user of turn) user.ended = true;
            turn = [];
            if (input && finalReply && !overlapping && row.outcome === 'succeeded') input.completed = true;
            input = undefined;
            overlapping = false;
            finalReply = false;
          }
          if (row.type !== 'user' && row.type !== 'assistant') continue;
          if (row.type === 'assistant' && row.finish === 'stop') finalReply = true;
          const text = row.type === 'user' ? row.text : row.content?.filter(p => p.type === 'text').map(p => p.text).join('\n');
          if (row.type === 'user') {
            overlapping ||= !!input;
            input = { kind: 'user', id: row.id, text: text ?? '', at: row.time?.created };
            turn.push(input);
            if (text) result.push(input);
          } else if (text || row.cost) {
            const costUsd = row.finish && row.finish !== 'error' ? row.cost : undefined;
            result.push({ kind: 'assistant', id: row.id, text: text ?? '', at: row.time?.created, costUsd,
              ...(input && !overlapping ? { replyTo: input.id } : {}) });
          }
        }
        cursor = next.cursor.next;
      } while (cursor);
      // A native command can issue multiple inputs before idle. Only a single outstanding
      // user row can identify the client instruction that authorized a records operation.
      if (input && !overlapping) input.current = true;
      return result;
    },
    async close() {
      closed = true;
      activity.close();
      try { await closeHook?.(); }
      finally {
        await bridge.destroy();
        await rm(dir, { recursive: true, force: true });
      }
    },
  };
  return terminal;
}

export type OpenCodeTerminal = Awaited<ReturnType<typeof prepareOpenCodeTerminal>>;
