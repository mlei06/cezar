import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { ManagerStore } from './store.ts';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { runManagerCommand } from './manager-cli.ts';
import { managerHookCheck, terminalProject } from './terminal-cli.ts';
import type { ClaudeBridgeRequest } from './claude-screen.ts';
import { hookAdapter } from './harness-adapter.ts';
import { localCockpitOrigin } from '../workspace/local-cockpit.ts';

const reply = z.object({ text: z.string().optional(), ticket: z.uuid().optional(), ready: z.boolean().optional(), finished: z.boolean().optional(),
  deny: z.string().optional(), answers: z.record(z.string(), z.string()).optional(), generation: z.uuid().optional(), notice: z.string().optional() });
type Reply = z.infer<typeof reply>;
const hook = z.object({ session_id: z.uuid(), transcript_path: z.string().optional(), last_assistant_message: z.string().optional(),
  cwd: z.string().optional(), source: z.string().optional() });
const toolHook = hook.extend({ tool_input: z.record(z.string(), z.unknown()).optional() });
const CHECKS = new Set(['pretool', 'stop', 'question', 'question-closed']);
const sessionEntry = z.object({ generation: z.uuid(), root: z.string() });
const ADOPT_MS = 8000;
/** SessionStart runs `adopt` and `wait` side by side: `wait` waits this long for the binding adopt writes. */
const BINDING_WAIT_MS = 4 * ADOPT_MS;

type Body = ClaudeBridgeRequest extends infer R ? R extends { generation: string } ? Omit<R, 'generation'> : never : never;

/** The cockpit did not answer at all: it is stopped or restarting. */
class CockpitUnreachable extends Error {}

/** How long an idle session's watch keeps looking for a restarted cockpit, and its longest pause between looks. */
const REACH_AGAIN_MS = 10 * 60_000;
const REACH_AGAIN_MAX_DELAY_MS = 30_000;

/** One cockpit generation as a hook process sees it. `adopt` replaces it after a cockpit restart. */
class Link {
  private token?: string;
  private readopted = false;
  constructor(readonly managerId: string, public generation: string, private origin: string | undefined,
    private readonly readopt?: () => Promise<string | undefined>) {}

  private get url() {
    if (!this.origin) throw new Error('Cezar is not running.');
    const url = new URL('/api/v1/workspace/managers/' + encodeURIComponent(this.managerId) + '/claude-bridge', this.origin);
    if (url.protocol !== 'http:' || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) throw new Error('Not a local cockpit.');
    return url;
  }

  get apiOrigin() { return this.url.origin; }

  /** A restarted cockpit may listen on another port. */
  async refreshOrigin() { this.origin = await localCockpitOrigin(process.env) ?? this.origin; }

  async loadToken() {
    this.token = await readFile(join(new ManagerStore().dir(this.managerId), 'terminal', this.generation + '-claude-token'), 'utf8').catch(() => undefined);
    return this.token !== undefined;
  }

  /** `undefined`: the cockpit refused. Throws when it is unreachable. */
  async call(body: Body, ms = 8000): Promise<Reply | undefined> {
    for (;;) {
      // A closed screen deletes its token, like a restarted cockpit that never issued it.
      const res = this.token === undefined ? undefined : await fetch(this.url, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(ms),
        headers: { 'content-type': 'application/json', 'x-cezar-claude-screen': this.token }, body: JSON.stringify({ ...body, generation: this.generation }) })
        .catch((error: unknown) => { throw new CockpitUnreachable(error instanceof Error ? error.message : String(error)); });
      if (res?.ok) {
        // The re-adopted generation answers: a later restart may re-adopt again.
        this.readopted = false;
        return reply.parse(await res.json());
      }
      if (res && res.status !== 410) return undefined;
      // The cockpit restarted, or its screen closed: re-adopt this session once per answer, without a new recap (spec rule 5b).
      if (!this.readopt || this.readopted) throw new Error('The Claude screen has closed.');
      this.readopted = true;
      const generation = await this.readopt();
      if (!generation) throw new Error('This session could not be re-adopted.');
      this.generation = generation;
      this.origin = await localCockpitOrigin(process.env);
      await this.loadToken();
    }
  }
}

/** `cezar manager terminal claude-bridge <origin> <manager> <generation> <action>`, the per-generation shim's entry. */
export async function runClaudeBridge(args: string[]): Promise<number> {
  const [origin, managerId, generation, action, ...words] = args;
  if (!origin || !managerId || !generation || !action || !z.uuid().safeParse(managerId).success || !z.uuid().safeParse(generation).success) return 1;
  const link = new Link(managerId, generation, origin);
  if (!await link.loadToken() && !CHECKS.has(action)) return 1;
  if (action === 'tool') return toolCommand(link, words);
  return hookEvent(action, link, await readStdin());
}

/**
 * `cezar manager hook claude <event>`: the folder hooks in `<home>/.claude/settings.local.json`
 * (spec 2026-12-08-terminal-only-managers § Folder hooks). `tool <manager> …` is the stable `cez-manager`.
 */
export async function runClaudeHook(args: string[], options: { pid?: () => number | undefined } = {}): Promise<number> {
  const [event, ...rest] = args;
  // A worker's session is never the manager.
  if (process.env.CEZ_TASK_ID || process.env.CEZ_RUN_ID) return event === 'tool' ? 1 : 0;
  if (event === 'tool') {
    const [managerId, ...words] = rest;
    const session = process.env.CLAUDE_CODE_SESSION_ID;
    const link = managerId && session && z.uuid().safeParse(managerId).success ? await sessionLink(managerId, session, {}, options) : undefined;
    return link ? toolCommand(link, words) : 1;
  }
  if (!event || !['adopt', 'wait', ...CHECKS].includes(event)) return 0;
  const payload = await readStdin();
  const parsed = toolHook.safeParse(payload);
  if (!parsed.success) return 0;
  const input = parsed.data;
  if (event === 'adopt') return adopt(input, options);
  // Every other event belongs to a session the cockpit adopted; a second session has no entry.
  const bound = () => new ManagerStore().list().find(manager => sessionFile(manager.id, input.session_id) !== undefined)?.id;
  let managerId = bound();
  for (const until = Date.now() + BINDING_WAIT_MS; !managerId && event === 'wait' && Date.now() < until; managerId = bound()) await delay(250);
  const link = managerId && await sessionLink(managerId, input.session_id, input, options);
  return link ? hookEvent(event, link, payload) : 0;
}

function sessionFile(managerId: string, session: string) {
  try {
    return sessionEntry.parse(JSON.parse(readFileSync(join(new ManagerStore().dir(managerId), 'terminal', 'sessions', session + '.json'), 'utf8')));
  } catch { return undefined; }
}

async function sessionLink(managerId: string, session: string, input: { transcript_path?: string }, options: { pid?: () => number | undefined }) {
  const entry = sessionFile(managerId, session);
  if (!entry) return;
  const link = new Link(managerId, entry.generation, await localCockpitOrigin(process.env), async () => {
    const result = await requestAdopt(managerId, { session, cwd: entry.root, transcript: input.transcript_path, readopt: true }, options);
    return result?.generation;
  });
  await link.loadToken();
  return link;
}

export async function runningCockpit(): Promise<string | undefined> {
  const origin = await localCockpitOrigin(process.env);
  if (!origin) return;
  const health = await fetch(new URL('/api/v1/health', origin), { signal: AbortSignal.timeout(1500), redirect: 'error' }).catch(() => undefined);
  return health?.ok ? origin : undefined;
}

async function requestAdopt(managerId: string, fields: { session: string; cwd: string; transcript?: string; source?: string; readopt?: boolean },
  options: { pid?: () => number | undefined }): Promise<Reply | undefined> {
  const origin = await runningCockpit();
  const pid = (options.pid ?? (() => claudePid(fields.session)))();
  if (!origin || !pid) return;
  const url = new URL('/api/v1/workspace/managers/' + encodeURIComponent(managerId) + '/claude-bridge', origin);
  const body = { action: 'adopt', ...fields, pid, startToken: process.env.CEZ_START_TOKEN || undefined };
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    signal: AbortSignal.timeout(ADOPT_MS), redirect: 'error' });
  return res.ok ? reply.parse(await res.json()) : undefined;
}

export function sessionStart(context: string, notice?: string) {
  console.log(JSON.stringify({ ...(notice ? { systemMessage: notice } : {}), hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: context } }));
}

/** SessionStart in the home: this session becomes the manager, or learns why it is not (rules 4 and 5b). */
async function adopt(input: z.infer<typeof toolHook>, options: { pid?: () => number | undefined }): Promise<number> {
  const project = await terminalProject(input.cwd ?? process.cwd()).catch(() => undefined);
  // A subfolder, a task worktree or another folder: nothing to do. The Workspace folder is a home too.
  if (!project) return 0;
  const name = project.manager.name;
  if (!await runningCockpit()) {
    const notice = `Cezar isn't running, so this session is not the ${name} manager. Start Cezar and relaunch.`;
    sessionStart(notice, notice);
    return 0;
  }
  for (const wait of [0, 250, 750, 2000]) {
    if (wait) await delay(wait);
    // A lost reply is asked again: the cockpit answers the same session with the same unconfirmed recap.
    const result = await requestAdopt(project.manager.id, { session: input.session_id, cwd: project.root, transcript: input.transcript_path, source: input.source }, options)
      .catch((): Reply => ({ ready: false }));
    if (result?.notice) sessionStart(result.notice, result.notice);
    if (!result || result.notice) return 0;
    if (result.ready === false) continue;
    if (!result.text) return 0;
    sessionStart(result.text);
    // Printed: its held items reached the session, and only this confirmation acknowledges them.
    const link = await sessionLink(project.manager.id, input.session_id, input, options);
    await link?.call({ action: 'recap', session: input.session_id }).catch(() => undefined);
    return 0;
  }
  console.error('Cezar could not verify the foreground Claude session.');
  return 1;
}

/** The Claude process this hook runs under: the ancestor whose session record names `session`, else the nearest `claude`. */
export function claudePid(session: string): number | undefined {
  const account = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
  const chain: number[] = [];
  for (let pid = process.ppid; pid > 1 && chain.length < 12; pid = parentPid(pid) ?? 0) chain.push(pid);
  const recorded = chain.find(pid => {
    try { return JSON.parse(readFileSync(join(account, 'sessions', pid + '.json'), 'utf8')).sessionId === session; } catch { return false; }
  });
  return recorded ?? chain.find(pid => {
    try {
      if (readFileSync(`/proc/${pid}/comm`, 'utf8').trim() === 'claude') return true;
      return readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').slice(0, 2).some(arg => /(^|\/)claude(\.js)?$|claude-code\/cli/.test(arg));
    } catch { return false; }
  });
}

function parentPid(pid: number): number | undefined {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    return Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]);
  } catch { return undefined; }
}

async function readStdin(): Promise<unknown> {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

async function toolCommand(link: Link, words: string[]): Promise<number> {
  const session = process.env.CLAUDE_CODE_SESSION_ID;
  if (!session || process.env.CEZ_TASK_ID || process.env.CEZ_RUN_ID) return 1;
  if (words[0] === 'inbox') {
    const [, op, ticket] = words;
    if ((op !== 'read' && op !== 'ack') || !ticket || words.length !== 3) return 1;
    const result = await link.call({ action: op, session, ticket });
    if (!result) return 1;
    if (result.text) console.log(result.text);
    return 0;
  }
  if (!(await link.call({ action: 'tool', session }))?.ready) return 1;
  return runManagerCommand(words, { ...process.env, CEZ_API_URL: link.apiOrigin, CEZ_MANAGER_ID: link.managerId, CEZ_MANAGER_TURN: 'chat' });
}

async function hookEvent(action: string, link: Link, payload: unknown): Promise<number> {
  if (CHECKS.has(action)) {
    // These hooks fail open: anything unexpected lets Claude carry on as if no hook ran.
    try { return await toolCheck(action, link, payload); } catch { return 0; }
  }
  if (action !== 'wait') return 0;
  const event = hook.parse(payload);
  const watcher = randomUUID();
  let start = true;
  let unreachableSince: number | undefined;
  let pause = 1000;
  for (;;) {
    const generation = link.generation;
    let result: Reply | undefined;
    try {
      result = await link.call({ action, session: event.session_id, watcher, start });
    } catch (error) {
      // A restarting cockpit: keep looking for a while, then re-adopt through the link once it answers.
      if (!(error instanceof CockpitUnreachable)) return 0;
      unreachableSince ??= Date.now();
      if (Date.now() - unreachableSince >= REACH_AGAIN_MS) return 0;
      await delay(pause);
      pause = Math.min(pause * 2, REACH_AGAIN_MAX_DELAY_MS);
      await link.refreshOrigin();
      continue;
    }
    unreachableSince = undefined;
    pause = 1000;
    // A re-adopted generation knows no watcher yet: the call it retried says finished, and the next one registers it.
    start = link.generation !== generation;
    if (start && result?.finished) continue;
    if (!result || result.finished) return 0;
    if (result.ticket) {
      console.error('Cezar cockpit inbox ticket ' + result.ticket + '. Read and acknowledge this ticket using the manager tool in your project charter.');
      return 2;
    }
    await delay(1000);
  }
}

async function toolCheck(action: string, link: Link, payload: unknown): Promise<number> {
  const event = toolHook.parse(payload);
  const session = event.session_id;
  const questions = event.tool_input?.questions;
  const adapter = hookAdapter('claude');
  if (action === 'pretool' || action === 'stop') {
    // One stop hook both checks and finishes the turn: hooks in a group run in parallel, so a separate check could not hold back the finish.
    const turnKey = action === 'pretool' ? adapter.questionTurnKey(payload) : adapter.turnEnd(payload)?.turnKey;
    if (action === 'pretool' && !turnKey) return 0;
    const text = event.last_assistant_message ?? '';
    let deny: string | undefined;
    try {
      deny = (await link.call(action === 'pretool' ? { action, session, turnKey: turnKey!, questions } : { action, session, text, turnKey }))?.deny;
    } catch {
      // The cockpit is restarting: decide from the plan files, which the check reads anyway.
      deny = turnKey && await localDecision(event.cwd, link.managerId, action === 'pretool' ? { kind: 'question', turnKey } : { kind: 'turnEnd', turnKey, lastMessage: text }) || undefined;
    }
    if (!deny) return 0;
    process.stderr.write(adapter.reply({ allow: false, reason: deny }).stderr ?? deny);
    return 2;
  }
  if (action === 'question-closed') {
    await link.call({ action, session, questions });
    return 0;
  }
  // PermissionRequest: Claude's dialog is open while this waits. Claude does not stop this hook when the
  // terminal answers (question-closed then closes the card), but it sends SIGTERM when the dialog is cancelled.
  const cancelled = () => { void link.call({ action: 'question-closed', session, questions }, 2000).catch(() => undefined).finally(() => process.exit(0)); };
  process.once('SIGTERM', cancelled);
  try {
    let failures = 0;
    for (let start = true; ;) {
      const result = await link.call({ action: 'question', session, questions, start }, 30_000).catch(() => null);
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
