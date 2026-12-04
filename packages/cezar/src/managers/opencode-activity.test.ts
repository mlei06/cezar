import { once } from 'node:events';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, it, vi } from 'vitest';
import { observeOpenCodeActivity } from './opencode-activity.ts';

it('recovers activity after disconnect and ignores stale snapshots and ordinary sessions', async () => {
  let channel: ServerResponse | undefined;
  function send(type: string, sessionID?: string) {
    channel?.write('data: ' + JSON.stringify({ type, data: { sessionID } }) + '\n\n');
  }
  const server = createServer((_req, res) => {
    channel = res;
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    send('server.connected');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = new URL('http://127.0.0.1:' + (server.address() as AddressInfo).port);
  let owner = 'ses_project';
  let resolveFirst!: (value: unknown) => void;
  const first = new Promise(resolve => { resolveFirst = resolve; });
  const snapshot = vi.fn(async (): Promise<unknown> => ({ data: { ses_replacement: { type: 'running' } } }))
    .mockReturnValueOnce(first);
  const onTurn = vi.fn();
  const monitor = observeOpenCodeActivity(origin, {}, () => owner, snapshot, onTurn);
  try {
    await vi.waitFor(() => expect(snapshot).toHaveBeenCalledTimes(1));
    expect(monitor.activity()).toBe('unknown');
    send('session.execution.started', owner);
    await vi.waitFor(() => expect(monitor.activity()).toBe('busy'));
    resolveFirst({ data: {} });
    await first;
    expect(monitor.activity()).toBe('busy');
    channel?.end();
    await vi.waitFor(() => expect(monitor.activity()).toBe('unknown'));
    owner = 'ses_replacement';
    monitor.refresh();
    await vi.waitFor(() => expect(monitor.activity()).toBe('busy'), { timeout: 5000 });
    send('session.execution.interrupted', 'ses_project');
    send('session.execution.succeeded', owner);
    await vi.waitFor(() => expect(monitor.activity()).toBe('idle'));
    send('session.execution.started', 'ses_other');
    // A fresh snapshot with only a sibling running keeps the owner idle.
    snapshot.mockResolvedValue({ data: { ses_other: { type: 'running' } } });
    monitor.refresh();
    await vi.waitFor(() => expect(monitor.activity()).toBe('idle'));
    expect(onTurn).toHaveBeenCalledTimes(2);
  } finally {
    monitor.close();
    server.closeAllConnections();
    server.close();
  }
}, 10_000);
