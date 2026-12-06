import { createHash } from 'node:crypto';
import { canonicalJson } from './connectors.ts';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket, { WebSocketServer } from 'ws';
import { z } from 'zod';
import type { TerminalQuestionMirror } from './terminal-questions.ts';

const frame = z.object({
  method: z.string().optional(), id: z.union([z.number(), z.string()]).optional(),
  result: z.object({
    thread: z.unknown().optional(), sandbox: z.unknown(), approvalPolicy: z.unknown(), approvalsReviewer: z.unknown(),
  }).optional(),
});
const thread = z.object({
  id: z.string().uuid(), cwd: z.string(), threadSource: z.literal('user'),
  forkedFromId: z.null(), parentThreadId: z.null(),
  turns: z.array(z.object({ id: z.string(), status: z.string() })).optional(),
});

function permissionFingerprint(sandbox: unknown, approvalPolicy: unknown, reviewer: unknown) {
  if (!sandbox || !approvalPolicy || !reviewer) return;
  return createHash('sha256').update(canonicalJson([sandbox, approvalPolicy, reviewer])).digest('hex');
}

const turnEvent = z.object({
  method: z.enum(['turn/started', 'turn/completed']),
  params: z.object({ threadId: z.string().uuid(), turn: z.object({ id: z.string().min(1) }) }),
});

const userInputRequest = z.object({
  id: z.union([z.number(), z.string()]), method: z.literal('item/tool/requestUserInput'),
  params: z.object({ threadId: z.string(), turnId: z.string().optional(), itemId: z.string().optional() }).passthrough(),
});
const resolvedRequest = z.object({ method: z.literal('serverRequest/resolved'), params: z.object({ requestId: z.union([z.number(), z.string()]) }) });
const MIRROR_RETRY_MS = 2000;

const changedSettings = z.object({
  method: z.literal('thread/settings/updated'),
  params: z.object({ threadId: z.string().uuid(), threadSettings: z.object({
    sandboxPolicy: z.unknown(), approvalPolicy: z.unknown(), approvalsReviewer: z.unknown(),
  }) }),
});

/** Observe thread selection on one terminal connection. The shared daemon can keep a cleared
 * conversation loaded for a while. Only this connection proves which conversation replaced it. */
export async function openCodexTerminalConnection(daemonPath: string | Promise<string>, projectRoot: string, bind: (id?: string, policy?: string) => void,
  observeTurn: (threadId: string, turnId: string, started: boolean) => void, previousThreads: readonly string[] = [],
  questions?: TerminalQuestionMirror) {
  const dir = await mkdtemp(join(tmpdir(), 'cez-manager-'));
  const path = join(dir, 'terminal.sock');
  const server = createServer();
  const clients = new WebSocketServer({ server });
  const knownThreads = new Set(previousThreads);
  let connected: WebSocket | undefined;
  clients.on('connection', async (client) => {
    if (connected) { client.close(1008, 'Terminal already connected'); return; }
    connected = client;
    client.pause();
    client.on('error', () => client.terminate());
    client.once('close', () => { if (connected === client) connected = undefined; });
    let endpoint: string;
    try { endpoint = await daemonPath; }
    catch { client.close(1011, 'The selected Codex account is unavailable'); return; }
    if (client.readyState !== WebSocket.OPEN) return;
    const daemon = new WebSocket(`ws+unix://${endpoint}:/`, { handshakeTimeout: 5000 });
    let foreground: string | undefined;
    let terminalClient: boolean | undefined;
    const selecting = new Map<number | string, string>();
    // Questions mirrored to the cockpit, keyed by JSON-RPC ID. Settling one stops its poll and closes its card.
    const asked = new Map<string, { turnId?: string; stop: AbortController }>();
    const settle = (key: string) => {
      asked.get(key)?.stop.abort();
      asked.delete(key);
    };
    const mirror = (request: z.infer<typeof userInputRequest>) => {
      const key = JSON.stringify(request.id);
      const requestId = request.params.itemId && /^[A-Za-z0-9._:-]{1,200}$/.test(request.params.itemId) ? request.params.itemId : String(request.id);
      if (!questions || asked.has(key)) return;
      const stop = new AbortController();
      asked.set(key, { turnId: request.params.turnId, stop });
      void (async () => {
        try {
          // Loaded on first use: the hook commands share this module and should start fast.
          const { codexTerminalQuestionsOf, codexUserInputResult } = await import('../core/codex-app-server-runner.ts');
          const mapped = codexTerminalQuestionsOf(request.params);
          if ('skipped' in mapped) {
            console.warn(`[cezar] A Codex terminal question was not mirrored to the cockpit: ${mapped.skipped}.`);
            return;
          }
          if (stop.signal.aborted || !await questions.open(request.params.threadId, requestId, mapped.questions)) return;
          while (!stop.signal.aborted) {
            const answer = await questions.answer(requestId, stop.signal).catch(async () => {
              // Settled meanwhile: go straight to the close, not the retry wait.
              if (stop.signal.aborted) return 'pending' as const;
              // The cockpit may be restarting; the TUI can still answer meanwhile.
              await new Promise<void>((resolve) => {
                const timer = setTimeout(resolve, MIRROR_RETRY_MS);
                stop.signal.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
              });
              return 'pending' as const;
            });
            if (stop.signal.aborted || answer === 'closed') break;
            if (answer === 'pending') continue;
            asked.delete(key);
            if (daemon.readyState === WebSocket.OPEN) daemon.send(JSON.stringify({ id: request.id, result: codexUserInputResult(answer) }));
            return;
          }
          if (stop.signal.aborted) await questions.close(requestId);
        } catch { /* Mirroring is best effort; the TUI keeps its own question. */ }
        finally { if (asked.get(key)?.stop === stop) asked.delete(key); }
      })();
    };
    daemon.on('open', () => client.resume());
    const terminate = () => { client.terminate(); daemon.terminate(); };
    daemon.on('error', terminate);
    client.once('close', () => daemon.terminate());
    daemon.on('close', () => {
      for (const key of [...asked.keys()]) settle(key);
      client.close();
    });
    client.on('message', (data, binary) => {
      try {
        const request = JSON.parse(data.toString());
        if (request.method === 'initialize' && terminalClient === undefined) terminalClient = request.params?.clientInfo?.name === 'codex-tui';
        if (terminalClient && ['thread/start', 'thread/resume', 'thread/fork'].includes(request.method)
          && (!request.params?.threadSource || request.params.threadSource === 'user')) {
          selecting.set(request.id, request.method);
        }
        // The TUI answered first; its reply still goes through, and the card closes.
        if (asked.size && request.method === undefined && request.id !== undefined) settle(JSON.stringify(request.id));
        daemon.send(data, { binary });
      } catch { terminate(); }
    });
    daemon.on('message', (data, binary) => {
      try {
        const wire = data.toString();
        if (foreground && (wire.includes('"turn/started"') || wire.includes('"turn/completed"'))) {
          const event = turnEvent.safeParse(JSON.parse(wire));
          if (event.success && event.data.params.threadId === foreground) {
            observeTurn(foreground, event.data.params.turn.id, event.data.method === 'turn/started');
            if (event.data.method === 'turn/completed') {
              for (const [key, entry] of asked) if (entry.turnId === event.data.params.turn.id) settle(key);
            }
          }
        }
        if (foreground && questions && wire.includes('"item/tool/requestUserInput"')) {
          const request = userInputRequest.safeParse(JSON.parse(wire));
          if (request.success && request.data.params.threadId === foreground) mirror(request.data);
        }
        if (asked.size && wire.includes('"serverRequest/resolved"')) {
          const resolved = resolvedRequest.safeParse(JSON.parse(wire));
          if (resolved.success) settle(JSON.stringify(resolved.data.params.requestId));
        }
        if (foreground && wire.includes('"thread/settings/updated"')) {
          const event = changedSettings.safeParse(JSON.parse(wire));
          if (event.success && event.data.params.threadId === foreground) {
            const settings = event.data.params.threadSettings;
            bind(foreground, permissionFingerprint(settings.sandboxPolicy, settings.approvalPolicy, settings.approvalsReviewer));
          }
        }
        if (selecting.size) {
          const response = frame.safeParse(JSON.parse(wire));
          if (response.success && response.data.id !== undefined && selecting.has(response.data.id)) {
            const method = selecting.get(response.data.id);
            selecting.delete(response.data.id);
            const value = response.data.result?.thread;
            // A title, review or other background session never changes the foreground owner.
            if (z.object({ threadSource: z.literal('user') }).safeParse(value).success) {
              const selected = thread.safeParse(value);
              const settings = response.data.result;
              // A fresh daemon can stamp its first observer's name onto later TUI threads.
              // A start belongs to this editor's request. A resume also needs an ID the manager already owned.
              foreground = selected.success && selected.data.cwd === projectRoot
                && (method === 'thread/start' || knownThreads.has(selected.data.id))
                ? selected.data.id : undefined;
              if (foreground) knownThreads.add(foreground);
              bind(foreground, permissionFingerprint(settings?.sandbox, settings?.approvalPolicy, settings?.approvalsReviewer));
              const resumed = selected.success && selected.data.turns?.find(turn => turn.status === 'inProgress');
              if (foreground && resumed) observeTurn(foreground, resumed.id, true);
            }
          }
        }
        if (client.readyState === WebSocket.OPEN) client.send(data, { binary });
      } catch { terminate(); }
    });
  });
  try {
    server.listen(path);
    await once(server, 'listening');
  } catch (error) {
    clients.close();
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
  return { path, async close() {
    for (const client of clients.clients) client.terminate();
    clients.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(dir, { recursive: true, force: true });
  } };
}
