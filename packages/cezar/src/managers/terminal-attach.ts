import { setTimeout as delay } from 'node:timers/promises';
import { terminalOutputSchema, terminalSessionSchema } from '@open-mercato/cezar-contract/terminal';
import { z } from 'zod';

const connection = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('terminal'), created: z.boolean(), session: terminalSessionSchema }),
  z.object({ kind: z.literal('waiting'), reason: z.string() }),
  z.object({ kind: z.literal('external'), peer: z.object({ origin: z.string(), sessionId: z.string().min(1) }).optional() }), z.object({ kind: z.literal('ordinary') }),
]);

export function attachLocatedTerminal(origin: string, raw: unknown, codexArgs: string[]) {
  const target = z.object({ managerId: z.uuid().nullable(), screen: connection.optional() }).parse(raw);
  if (!target.managerId || !target.screen) return 'ordinary' as const;
  return attachProjectTerminal(origin, target.managerId, { codexArgs }, false, target.screen);
}

/** Attach the host shell to the cockpit's PTY. Closing this viewer keeps the owner alive. */
export async function attachProjectTerminal(origin: string, managerId: string, launch: { codexArgs: string[] } | { shellRunner: 'opencode' | 'claude' } | undefined, joinExisting: boolean, initial?: z.infer<typeof connection>): Promise<number | 'ordinary' | undefined> {
  let base = new URL('/api/v1/workspace/managers/' + encodeURIComponent(managerId) + '/', origin);
  const request = () => fetch(new URL('connect-terminal', base), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(launch ?? {}),
    redirect: 'error', signal: AbortSignal.timeout(15000),
  }).catch((reason: unknown) => {
    if (reason instanceof Error && (reason.cause as NodeJS.ErrnoException | undefined)?.code === 'ECONNREFUSED') return;
    throw reason;
  });
  let target = initial;
  if (!target) {
    const response = await request();
    if (!response || response.status === 404) return;
    if (!response.ok) throw new Error(`The cockpit could not open the manager terminal (HTTP ${response.status}).`);
    target = connection.parse(await response.json());
  }
  if (target.kind === 'waiting') {
    if (!joinExisting) return 'ordinary';
    process.stderr.write(target.reason + '\n');
    while (target.kind === 'waiting') {
      await delay(2000);
      const next = await request();
      if (!next) continue;
      if (!next.ok) throw new Error(`The cockpit could not open the manager terminal (HTTP ${next.status}).`);
      target = connection.parse(await next.json());
    }
  }
  let sessionId: string;
  if (target.kind === 'external' && joinExisting) {
    if (!target.peer) {
      process.stderr.write('This manager is open in another physical terminal. Use that terminal or its cockpit conversation.\n');
      return 0;
    }
    const { localOrigin } = await import('../workspace/local-cockpit.ts');
    if (localOrigin(target.peer.origin) !== target.peer.origin) throw new Error('The owning cockpit must have a local address.');
    base = new URL(base.pathname, target.peer.origin);
    sessionId = target.peer.sessionId;
  } else {
    if (target.kind !== 'terminal' || (!target.created && !joinExisting)) return 'ordinary';
    sessionId = target.session.id;
  }
  const path = 'native-terminal/' + encodeURIComponent(sessionId) + '/';
  const viewer = new AbortController();
  const stdin = process.stdin;
  const stdout = process.stdout;
  const raw = stdin.isRaw;
  let cursor = 0;
  let pending = Promise.resolve();
  let error: unknown;
  const send = async (operation: string, data: object) => {
    const result = await fetch(new URL(path + operation, base), { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data), signal: viewer.signal, redirect: 'error' });
    if (!result.ok) throw new Error(`Terminal ${operation} failed (HTTP ${result.status}).`);
  };
  const failed = (reason: unknown) => { error = reason; viewer.abort(); };
  const input = (value: string) => {
    for (let offset = 0; offset < value.length; offset += 32768) {
      const data = value.slice(offset, offset + 32768);
      pending = pending.then(() => send('input', { data })).catch(failed);
    }
  };
  const resize = () => {
    void send('resize', { cols: Math.min(500, stdout.columns || 80), rows: Math.min(500, stdout.rows || 24) }).catch(failed);
  };
  const detach = () => viewer.abort();
  stdin.setRawMode(true);
  stdin.setEncoding('utf8');
  stdin.on('data', input);
  stdin.once('end', detach);
  stdout.on('resize', resize);
  process.once('SIGHUP', detach);
  process.once('SIGTERM', detach);
  resize();
  try {
    while (!viewer.signal.aborted) {
      const res = await fetch(new URL(path + 'output?wait=1&cursor=' + cursor, base), { signal: viewer.signal, redirect: 'error' });
      if (!res.ok) throw new Error(`Terminal output unavailable (HTTP ${res.status}).`);
      const output = terminalOutputSchema.parse(await res.json());
      cursor = output.cursor;
      if (output.data) stdout.write(output.data);
      if (output.exitCode !== null) return output.exitCode;
      // Earlier cockpits answer immediately even when the terminal is idle.
      if (!res.headers.has('X-Cezar-Terminal-Wait')) await delay(40, undefined, { signal: viewer.signal });
    }
    return 0;
  } catch (reason) {
    if (!viewer.signal.aborted) throw reason;
    if (error) throw error;
    return 0;
  } finally {
    viewer.abort();
    stdin.off('data', input);
    stdin.off('end', detach);
    stdin.pause();
    stdin.setRawMode(raw);
    stdout.off('resize', resize);
    process.off('SIGHUP', detach);
    process.off('SIGTERM', detach);
    stdout.write('\x1b[?2004l\x1b[?1000l\x1b[?1002l\x1b[?1006l\x1b[?1049l\x1b[?25h');
  }
}
