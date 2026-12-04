import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket, { WebSocketServer } from 'ws';
import { expect, it, vi } from 'vitest';
import { openCodexTerminalConnection } from './codex-terminal-launch.ts';

it.runIf(process.platform === 'linux').each([
  { clientName: 'codex-tui', originator: 'codex-tui', owns: true },
  { clientName: 'codex-tui', originator: 'cezar', owns: true },
  { clientName: 'cezar', originator: 'codex-tui', owns: false },
])('binds the client $clientName with daemon originator $originator according to its own terminal requests', async ({ clientName, originator, owns }) => {
  const root = await mkdtemp(join(tmpdir(), 'cezar-launch-test-'));
  const upstream = createServer();
  const daemon = new WebSocketServer({ server: upstream });
  const socket = join(root, 'daemon.sock');
  upstream.listen(socket);
  await once(upstream, 'listening');
  const bind = vi.fn();
  const activity = vi.fn();
  const previous = randomUUID();
  const proxy = await openCodexTerminalConnection(socket, root, bind, activity, [previous]);
  const connection = once(daemon, 'connection');
  const client = new WebSocket(`ws+unix://${proxy.path}:/`);
  const opened = once(client, 'open');
  try {
    const [peer] = await connection as [WebSocket];
    await opened;
    const threadId = randomUUID();
    const request = async (message: unknown) => {
      const received = once(peer, 'message');
      client.send(JSON.stringify(message));
      await received;
    };
    await request({ id: 'initialize', method: 'initialize', params: { clientInfo: { name: clientName } } });
    await request({ id: 1, method: 'thread/start', params: { threadSource: 'user' } });
    const send = async (message: unknown) => {
      const reply = once(client, 'message');
      peer.send(JSON.stringify(message));
      await reply;
    };
    const permission = { approvalPolicy: 'never', approvalsReviewer: 'user', sandbox: { type: 'readOnly' } };
    await send({ id: 1, result: { ...permission, thread: { id: threadId, cwd: root, originator,
      threadSource: 'user', forkedFromId: null, parentThreadId: null } } });
    if (!owns) {
      expect(bind).not.toHaveBeenCalled();
      return;
    }
    const turnId = randomUUID();
    const nativeTurn = (thread: string, method: string) => ({ method, params: { threadId: thread, turn: { id: turnId } } });
    await send(nativeTurn(randomUUID(), 'turn/started'));
    await send(nativeTurn(threadId, 'turn/started'));
    await send(nativeTurn(threadId, 'turn/completed'));
    expect(activity.mock.calls).toEqual([[threadId, turnId, true], [threadId, turnId, false]]);
    const first = bind.mock.calls[0]?.[1];
    expect(first).toMatch(/^[a-f0-9]{64}$/);
    const change = (id: string, type: string) => ({ method: 'thread/settings/updated', params: { threadId: id,
      threadSettings: { approvalPolicy: 'never', approvalsReviewer: 'user', sandboxPolicy: { type } } } });
    await send(change(randomUUID(), 'dangerFullAccess'));
    expect(bind).toHaveBeenCalledTimes(1);
    await send(change(threadId, 'dangerFullAccess'));
    expect(bind).toHaveBeenCalledTimes(2);
    expect(bind.mock.calls[1]?.[1]).not.toBe(first);
    await send(change(threadId, 'readOnly'));
    expect(bind).toHaveBeenLastCalledWith(threadId, first);
    const select = async (method: string, id: string, parentThreadId: string | null = null) => {
      await request({ id: 2, method, params: { threadSource: 'user' } });
      await send({ id: 2, result: { ...permission, thread: { id, cwd: root, originator,
        threadSource: 'user', forkedFromId: null, parentThreadId } } });
    };
    await select('thread/resume', randomUUID());
    expect(bind.mock.lastCall?.[0]).toBeUndefined();
    await select('thread/start', randomUUID(), threadId);
    expect(bind.mock.lastCall?.[0]).toBeUndefined();
    await select('thread/resume', previous);
    expect(bind.mock.lastCall?.[0]).toBe(previous);
    await select('thread/resume', threadId);
    expect(bind.mock.lastCall?.[0]).toBe(threadId);
  } finally {
    client.terminate();
    await proxy.close();
    for (const peer of daemon.clients) peer.terminate();
    daemon.close();
    await new Promise<void>(resolve => upstream.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});
