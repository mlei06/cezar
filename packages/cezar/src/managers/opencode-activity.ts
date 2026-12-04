import { z } from 'zod';
import { openOpencodeEventStream } from '../core/opencode-http.ts';

const started = 'session.execution.started';
const ended = ['session.execution.interrupted', 'session.execution.succeeded', 'session.execution.failed'];
const active = z.object({ data: z.record(z.string(), z.unknown()) });

/** Only OpenCode knows whether a keyboard turn is running. Its event stream is
 * volatile, so reconnect and ownership transfer each require a fresh snapshot. */
export function observeOpenCodeActivity(origin: URL, headers: Record<string, string>, owner: () => string, snapshot: () => Promise<unknown>, onTurn?: () => void) {
  const url = new URL('/api/event', origin);
  for (const type of [started, ...ended]) url.searchParams.append('types', type);
  let status: 'busy' | 'idle' | 'unknown' = 'unknown';
  let version = 0;
  let stream: AbortController | undefined;
  let connected = false;
  let retry: NodeJS.Timeout | undefined;
  let closed = false;

  function reconnect() {
    connected = false;
    status = 'unknown';
    version++;
    const previous = stream;
    stream = undefined;
    previous?.abort();
    if (!closed) retry = setTimeout(connect, 2000).unref();
  }

  function refresh() {
    status = 'unknown';
    const revision = ++version;
    const session = owner();
    if (!connected) return;
    void snapshot().then(value => {
      if (revision !== version) return;
      status = Object.hasOwn(active.parse(value).data, session) ? 'busy' : 'idle';
    }).catch(() => { if (revision === version) reconnect(); });
  }

  function connect() {
    const source = new AbortController();
    stream = source;
    const lost = () => { if (stream === source) reconnect(); };
    void openOpencodeEventStream(url.href, {
      headers, signal: source.signal, onClose: lost,
      onFrame(frame) {
        if (stream !== source) return;
        const data = frame.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5)).join('\n');
        if (!data) return;
        try {
          const event = JSON.parse(data);
          if (event.type === 'server.connected') {
            connected = true;
            refresh();
          } else if (event.data?.sessionID === owner() && (event.type === started || ended.includes(event.type))) {
            version++;
            status = event.type === started ? 'busy' : 'idle';
            onTurn?.();
          }
        } catch { lost(); }
      },
    }).then(ok => { if (!ok) lost(); });
  }
  connect();
  return {
    activity: () => status,
    revision: () => version,
    refresh,
    close() { closed = true; clearTimeout(retry); reconnect(); },
  };
}
