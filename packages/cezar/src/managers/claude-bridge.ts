import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ManagerStore } from './store.ts';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { runManagerCommand } from './manager-cli.ts';
import { managerHookCheck, terminalProject } from './terminal-cli.ts';
import type { ClaudeBridgeRequest } from './claude-screen.ts';
import { hookAdapter } from './harness-adapter.ts';

const reply = z.object({ text: z.string().optional(), ticket: z.uuid().optional(), ready: z.boolean().optional(), finished: z.boolean().optional(),
  deny: z.string().optional(), answers: z.record(z.string(), z.string()).optional() });
const hook = z.object({ session_id: z.uuid(), transcript_path: z.string().optional(), last_assistant_message: z.string().optional() });
const toolHook = hook.extend({ cwd: z.string().optional(), tool_input: z.record(z.string(), z.unknown()).optional() });
const CHECKS = new Set(['pretool', 'stop', 'question', 'question-closed']);

export async function runClaudeBridge(args: string[]): Promise<number> {
  const [origin, managerId, generation, action, ...words] = args;
  if (!origin || !managerId || !generation || !z.uuid().safeParse(managerId).success || !z.uuid().safeParse(generation).success) return 1;
  const token = await readFile(join(new ManagerStore().dir(managerId), 'terminal', generation + '-claude-token'), 'utf8').catch((error: unknown) => {
    if (CHECKS.has(action!)) return undefined;
    throw error;
  });
  const url = new URL('/api/v1/workspace/managers/' + encodeURIComponent(managerId) + '/claude-bridge', origin);
  if (url.protocol !== 'http:' || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) return 1;
  const call = async (body: ClaudeBridgeRequest, ms = 8000) => {
    // A closed screen deletes its token: treat it as an unreachable cockpit, so the checks decide locally.
    if (token === undefined) throw new Error('The Claude screen has closed.');
    const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-cezar-claude-screen': token }, body: JSON.stringify(body),
      signal: AbortSignal.timeout(ms), redirect: 'error' });
    return res.ok ? reply.parse(await res.json()) : undefined;
  };
  if (CHECKS.has(action!)) {
    // These hooks fail open: anything unexpected lets Claude carry on as if no hook ran.
    try { return await toolCheck(action!, managerId, generation, call, token); } catch { return 0; }
  }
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

type Call = (body: ClaudeBridgeRequest, ms?: number) => Promise<z.infer<typeof reply> | undefined>;

async function toolCheck(action: string, managerId: string, generation: string, call: Call, token: string | undefined): Promise<number> {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const payload: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  const event = toolHook.parse(payload);
  const base = { generation, session: event.session_id };
  const questions = event.tool_input?.questions;
  const adapter = hookAdapter('claude');
  if (action === 'pretool' || action === 'stop') {
    // One stop hook both checks and finishes the turn: hooks in a group run in parallel, so a separate check could not hold back the finish.
    const turnKey = action === 'pretool' ? adapter.questionTurnKey(payload) : adapter.turnEnd(payload)?.turnKey;
    if (action === 'pretool' && !turnKey) return 0;
    const text = event.last_assistant_message ?? '';
    let deny: string | undefined;
    try {
      deny = (await call(action === 'pretool' ? { action, ...base, turnKey: turnKey!, questions } : { action, ...base, text, turnKey }))?.deny;
    } catch {
      // The cockpit is restarting: decide from the plan files, which the check reads anyway.
      deny = turnKey && await localDecision(event.cwd, managerId, action === 'pretool' ? { kind: 'question', turnKey } : { kind: 'turnEnd', turnKey, lastMessage: text }) || undefined;
    }
    if (!deny) return 0;
    process.stderr.write(adapter.reply({ allow: false, reason: deny }).stderr ?? deny);
    return 2;
  }
  if (token === undefined) return 0;
  if (action === 'question-closed') {
    await call({ action, ...base, questions });
    return 0;
  }
  // PermissionRequest: Claude's dialog is open while this waits. Claude does not stop this hook when the
  // terminal answers (question-closed then closes the card), but it sends SIGTERM when the dialog is cancelled.
  const cancelled = () => { void call({ action: 'question-closed', ...base, questions }, 2000).finally(() => process.exit(0)); };
  process.once('SIGTERM', cancelled);
  try {
    let failures = 0;
    for (let start = true; ;) {
      const result = await call({ action: 'question', ...base, questions, start }, 30_000).catch(() => null);
      if (result === null) {
        // A cockpit that does not come back leaves the question to the terminal.
        if (++failures >= 3) return 0;
        await delay(2000);
        continue;
      }
      failures = 0;
      start = false;
      if (!result || result.finished) return 0;
      if (result.answers) {
        process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest',
          decision: { behavior: 'allow', updatedInput: { ...event.tool_input, answers: result.answers } } } }));
        return 0;
      }
    }
  } finally { process.off('SIGTERM', cancelled); }
}

async function localDecision(cwd: string | undefined, managerId: string, check: Parameters<typeof managerHookCheck>[1]) {
  if (!cwd) return undefined;
  const project = await terminalProject(cwd);
  if (project?.manager.id !== managerId) return undefined;
  const decision = await managerHookCheck(project, check);
  return decision.allow ? undefined : decision.reason;
}
