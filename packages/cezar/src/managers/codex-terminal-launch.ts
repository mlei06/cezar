import { createHash } from 'node:crypto';
import { canonicalJson } from './connectors.ts';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket, { WebSocketServer } from 'ws';
import { z } from 'zod';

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

const changedSettings = z.object({
  method: z.literal('thread/settings/updated'),
  params: z.object({ threadId: z.string().uuid(), threadSettings: z.object({
    sandboxPolicy: z.unknown(), approvalPolicy: z.unknown(), approvalsReviewer: z.unknown(),
  }) }),
});

/** Observe thread selection on one terminal connection. The shared daemon can keep a cleared
 * conversation loaded for a while. Only this connection proves which conversation replaced it. */
export async function openCodexTerminalConnection(daemonPath: string | Promise<string>, projectRoot: string, bind: (id?: string, policy?: string) => void,
  observeTurn: (threadId: string, turnId: string, started: boolean) => void, previousThreads: readonly string[] = []) {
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
    daemon.on('open', () => client.resume());
    const terminate = () => { client.terminate(); daemon.terminate(); };
    daemon.on('error', terminate);
    client.once('close', () => daemon.terminate());
    daemon.on('close', () => client.close());
    client.on('message', (data, binary) => {
      try {
        const request = JSON.parse(data.toString());
        if (request.method === 'initialize' && terminalClient === undefined) terminalClient = request.params?.clientInfo?.name === 'codex-tui';
        if (terminalClient && ['thread/start', 'thread/resume', 'thread/fork'].includes(request.method)
          && (!request.params?.threadSource || request.params.threadSource === 'user')) {
          selecting.set(request.id, request.method);
        }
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
          }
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
