import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ManagerStore } from './store.ts';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { runManagerCommand } from './manager-cli.ts';
import type { ClaudeBridgeRequest } from './claude-screen.ts';

const reply = z.object({ text: z.string().optional(), ticket: z.uuid().optional(), ready: z.boolean().optional(), finished: z.boolean().optional() });
const hook = z.object({ session_id: z.uuid(), transcript_path: z.string().optional(), last_assistant_message: z.string().optional() });

export async function runClaudeBridge(args: string[]): Promise<number> {
  const [origin, managerId, generation, action, ...words] = args;
  if (!origin || !managerId || !generation || !z.uuid().safeParse(managerId).success || !z.uuid().safeParse(generation).success) return 1;
  const token = await readFile(join(new ManagerStore().dir(managerId), 'terminal', generation + '-claude-token'), 'utf8');
  const url = new URL('/api/v1/workspace/managers/' + encodeURIComponent(managerId) + '/claude-bridge', origin);
  if (url.protocol !== 'http:' || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) return 1;
  const call = async (body: ClaudeBridgeRequest) => {
    const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-cezar-claude-screen': token }, body: JSON.stringify(body),
      signal: AbortSignal.timeout(8000), redirect: 'error' });
    return res.ok ? reply.parse(await res.json()) : undefined;
  };
  if (action === 'tool') {
    const session = process.env.CLAUDE_CODE_SESSION_ID;
    if (!session || process.env.CEZ_TASK_ID || process.env.CEZ_RUN_ID) return 1;
    if (words[0] === 'inbox') {
      const [, op, ticket] = words;
      if ((op !== 'read' && op !== 'ack') || !ticket || words.length !== 3) return 1;
      const result = await call({ action: op, generation, session, ticket });
      if (!result) return 1;
      if (result.text) console.log(result.text);
      return 0;
    }
    if (!(await call({ action: 'tool', generation, session }))?.ready) return 1;
    return runManagerCommand(words, { ...process.env, CEZ_API_URL: url.origin, CEZ_MANAGER_ID: managerId, CEZ_MANAGER_TURN: 'chat' });
  }
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const event = hook.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
  const base = { generation, session: event.session_id };
  if (action === 'register') {
    for (const wait of [0, 250, 750]) {
      if (wait) await delay(wait);
      const result = await call({ action, ...base, transcript: event.transcript_path });
      if (result?.ready === false) continue;
      if (result?.text) console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: result.text } }));
      return 0;
    }
    console.error('Cezar could not verify the foreground Claude session.');
    return 1;
  } else if (action === 'stop') {
    await call({ action, ...base, text: event.last_assistant_message ?? '' });
  } else if (action === 'wait') {
    const watcher = randomUUID();
    let start = true;
    for (;;) {
      const result = await call({ action, ...base, watcher, start });
      if (!result || result.finished) return 0;
      start = false;
      if (result.ticket) {
        console.error('Cezar cockpit inbox ticket ' + result.ticket + '. Read and acknowledge this ticket using the manager tool in your project charter.');
        return 2;
      }
      await delay(1000);
    }
  }
  return 0;
}
