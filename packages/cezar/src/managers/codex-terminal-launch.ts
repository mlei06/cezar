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
  id: z.string().uuid(), cwd: z.string(), originator: z.literal('codex-tui'), threadSource: z.literal('user'),
  forkedFromId: z.null(), parentThreadId: z.null(),
});

/** Observe thread selection on one terminal connection. The shared daemon can keep a cleared
 * conversation loaded for a while. Only this connection proves which conversation replaced it. */
export async function openCodexTerminalConnection(daemonPath: string, projectRoot: string, bind: (id?: string, policy?: string) => void) {
  const dir = await mkdtemp(join(tmpdir(), 'cez-manager-'));
  const path = join(dir, 'terminal.sock');
  const server = createServer();
  const clients = new WebSocketServer({ server });
  let connected: WebSocket | undefined;
  clients.on('connection', (client) => {
    if (connected) { client.close(1008, 'Terminal already connected'); return; }
    connected = client;
    const daemon = new WebSocket(`ws+unix://${daemonPath}:/`, { handshakeTimeout: 5000 });
    const selecting = new Map<number | string, string>();
    client.pause();
    daemon.on('open', () => client.resume());
    const terminate = () => { client.terminate(); daemon.terminate(); };
    client.on('error', terminate);
    daemon.on('error', terminate);
    client.on('close', () => {
      if (connected === client) connected = undefined;
      daemon.terminate();
    });
    daemon.on('close', () => client.close());
    client.on('message', (data, binary) => {
      try {
        const request = JSON.parse(data.toString());
        if (['thread/start', 'thread/resume', 'thread/fork'].includes(request.method)
          && (!request.params?.threadSource || request.params.threadSource === 'user')) {
          selecting.set(request.id, request.method);
        }
        daemon.send(data, { binary });
      } catch { terminate(); }
    });
    daemon.on('message', (data, binary) => {
      try {
        if (selecting.size) {
          const response = frame.safeParse(JSON.parse(data.toString()));
          if (response.success && response.data.id !== undefined && selecting.has(response.data.id)) {
            selecting.delete(response.data.id);
            const value = response.data.result?.thread;
            // A title, review or other background session never changes the foreground owner.
            if (z.object({ threadSource: z.literal('user') }).safeParse(value).success) {
              const selected = thread.safeParse(value);
              const settings = response.data.result;
              const policy = settings?.sandbox && settings.approvalPolicy && settings.approvalsReviewer
                ? createHash('sha256').update(canonicalJson([settings.sandbox, settings.approvalPolicy, settings.approvalsReviewer])).digest('hex')
                : undefined;
              bind(selected.success && selected.data.cwd === projectRoot ? selected.data.id : undefined, policy);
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
