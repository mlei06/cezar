import { execFile } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { closeSync, constants, existsSync, fstatSync, openSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { mkdir, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { managerAccessOf, type Manager, type ManagerAsk, type ManagerMessage, type ManagerTerminalAnswers } from '@open-mercato/cezar-contract';
import { agentModelsLocked } from '../core/agent-model-policy.ts';
import { loadConfig } from '../config.ts';
import { resolveClaudeExecutable } from '../core/claude-cli-runner.ts';
import { shellQuote } from '../core/shell-env.ts';
import { atomicWriteJsonSync } from '../workspace/config.ts';
import { commandPrefix } from './terminal-hook.ts';
import { processBirth, takeManagerLease } from './terminal-owner.ts';
import { managerHookCheck, terminalOptOutFile, terminalProject, type ProjectTerminal } from './terminal-cli.ts';
import { ClaudeTranscript } from './claude-transcript.ts';
import { interruptClientDelivery } from './terminal-wake.ts';
import { ClaudeWakeInbox } from './claude-wake.ts';
import type { ManagerStore } from './store.ts';
import { mainProjectId } from './home.ts';
import { claudeManagerTool } from './folder-hooks.ts';
import { cezarHomeDir } from '../paths.ts';

const activeAgent = z.object({ kind: z.string(), pid: z.int(), sessionId: z.string(), cwd: z.string() });
const activityRecord = activeAgent.extend({ status: z.enum(['busy', 'idle']) });
const actor = { generation: z.uuid(), session: z.uuid() };
export const claudeBridgeRequest = z.discriminatedUnion('action', [
  // A folder hook asks the cockpit to make this session the manager; the cockpit issues generation and token.
  z.object({ action: z.literal('adopt'), session: z.uuid(), pid: z.int().positive(), cwd: z.string().max(4096), transcript: z.string().max(4096).optional(),
    source: z.string().max(40).optional(), startToken: z.string().max(200).optional(), readopt: z.boolean().optional() }),
  // The adopt hook printed the recap: its held items reached the session.
  z.object({ action: z.literal('recap'), ...actor }),
  z.object({ action: z.literal('register'), ...actor, transcript: z.string().optional() }),
  z.object({ action: z.literal('wait'), ...actor, watcher: z.uuid(), start: z.boolean() }),
  z.object({ action: z.literal('tool'), ...actor }),
  z.object({ action: z.literal('read'), ...actor, ticket: z.uuid() }),
  z.object({ action: z.literal('ack'), ...actor, ticket: z.uuid() }),
  z.object({ action: z.literal('stop'), ...actor, text: z.string(), turnKey: z.string().max(1000).optional() }),
  z.object({ action: z.literal('pretool'), ...actor, turnKey: z.string().max(1000), questions: z.unknown() }),
  z.object({ action: z.literal('question'), ...actor, questions: z.unknown(), start: z.boolean() }),
  z.object({ action: z.literal('question-closed'), ...actor, questions: z.unknown() }),
]);
export type ClaudeBridgeRequest = z.infer<typeof claudeBridgeRequest>;
type Project = ProjectTerminal;
type User = Extract<ManagerMessage, { kind: 'user' }>;
type Reply = { text?: string; ticket?: string; ready?: boolean; finished?: boolean; deny?: string; answers?: Record<string, string> };
export type ClaudeAdoptRequest = Extract<ClaudeBridgeRequest, { action: 'adopt' }>;
/** What an adopted session asks of its screen. */
export type ClaudeScreenRequest = Exclude<ClaudeBridgeRequest, ClaudeAdoptRequest | { action: 'recap' }>;
/** Where a manager session runs: a cockpit **Start** terminal, or a plain launch in the owner's own terminal. */
export type ClaudeSessionLocation = { where: 'cockpit' | 'external'; pid?: number };
type Publish = (message: ManagerMessage) => void;
/** The engine's terminal question cards, as `openTerminalQuestion` and friends serve them. */
export interface ClaudeQuestionPort {
  open(requestId: string, questions: ManagerAsk['questions']): void;
  wait(requestId: string, ms: number): Promise<ManagerTerminalAnswers | 'pending' | 'closed'>;
  close(requestId: string): void;
}
const QUESTION_POLL_MS = 20_000;
/** An adopt hook confirms its recap within seconds; after this its items go to the session as a wake instead. */
const RECAP_CONFIRM_MS = 60_000;

/** Claude's `AskUserQuestion` input as card questions. Long headers and single options are kept; only malformed input is skipped. */
export function claudeTerminalQuestionsOf(questions: unknown): { questions: ManagerAsk['questions'] } | { skipped: string } {
  if (!Array.isArray(questions) || questions.length === 0) return { skipped: 'no questions' };
  if (questions.length > 20) return { skipped: 'more than 20 questions' };
  const mapped: ManagerAsk['questions'] = [];
  for (const [index, raw] of questions.entries()) {
    const q = z.object({ question: z.string().min(1), header: z.string().optional(), multiSelect: z.boolean().optional(), isSecret: z.boolean().optional(),
      options: z.array(z.object({ label: z.string(), description: z.string().optional() })).nullish() }).safeParse(raw);
    if (!q.success) return { skipped: 'a malformed question' };
    if (q.data.isSecret) return { skipped: 'a secret question' };
    // A `kind: "text"` or `"number"` question has no options and takes the card's free text.
    const options = (q.data.options ?? []).filter(o => o.label).map(o => ({ label: o.label, ...(o.description ? { description: o.description } : {}) }));
    mapped.push({ id: String(index), header: q.data.header || q.data.question.slice(0, 40), question: q.data.question, multiSelect: q.data.multiSelect ?? false, options });
  }
  return { questions: mapped };
}

/** The card's per-question answers as Claude's `answers`, keyed by question text. */
function claudeAnswers(questions: ManagerAsk['questions'], answers: ManagerTerminalAnswers): Record<string, string> {
  return Object.fromEntries(questions.flatMap((q, index) => {
    const chosen = answers[q.id ?? String(index)]?.answers ?? [];
    return chosen.length ? [[q.question, chosen.join(', ')]] : [];
  }));
}
const fingerprint = (session: string, questions: unknown) => createHash('sha256').update(session + '\0' + JSON.stringify(questions ?? null)).digest('hex');

export class ClaudeScreen {
  static async supportsAutomaticLaunch(cwd: string, profileEnv: NodeJS.ProcessEnv) {
    try {
      const { stdout } = await promisify(execFile)(resolveClaudeExecutable(), ['--version'], {
        cwd, env: { ...process.env, ...profileEnv }, timeout: 5000,
      });
      // The native cockpit fixture covers this release's foreground identity, hooks and transcript.
      return ['2.1.333 (Claude Code)', '2.1.336 (Claude Code)', '2.1.337 (Claude Code)', '2.1.346 (Claude Code)'].includes(stdout.trim());
    } catch { return false; }
  }

  readonly generation = randomUUID();
  readonly binding: string;
  private readonly token = randomBytes(32).toString('hex');
  private session?: string;
  private registeredSession?: string;
  private transcript?: ClaudeTranscript;
  private account: string;
  private retired = new Set<string>();
  private announced?: string;
  private awaitingReply?: string;
  private watcher?: { session: string; id: string };
  private wake: ClaudeWakeInbox;
  private resumable = false;
  private stopped = false;
  private release?: () => void;
  /** Held items the adopted session's recap carries, acknowledged on that session's next bridge call. */
  private recapHeld?: { session: string; ids: string[]; at: number };
  /** A **Start** launch passes this to its process, so its folder hook adopts into this screen. */
  readonly startToken?: string;
  private birth?: string;
  /** The manager's runner as the store holds it: a verified session on another agent writes this one. */
  private runner: string | undefined;
  /** Makes Claude the manager's agent once this session is verified (spec 2026-12-08-terminal-only-managers). */
  private switching?: () => void;
  /** Open terminal questions by session and questions, so PermissionRequest and PostToolUse find the card PreToolUse passed. */
  private questions = new Map<string, string>();
  private constructor(readonly project: Project, private profileEnv: Record<string, string>, private pid: () => number | undefined, private onChange?: () => void,
    private syncPlans?: () => Promise<unknown>, readonly where: ClaudeSessionLocation['where'] = 'cockpit') {
    this.runner = project.manager.runner;
    if (where === 'cockpit') this.startToken = randomBytes(24).toString('hex');
    this.account = profileEnv.CLAUDE_CONFIG_DIR || process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
    this.binding = 'claude:' + createHash('sha256').update(JSON.stringify([
      project.project?.id ?? '', project.root, project.manager.agentProfile ?? '',
      this.account,
    ])).digest('hex') + ':';
    this.wake = new ClaudeWakeInbox(project.manager.id, this.deliveryGeneration);
  }
  get deliveryGeneration() { return this.binding + this.generation; }
  private get checkpoint() { return join(this.project.dir, 'terminal/claude-session.json'); }
  private get shim() { return join(this.project.dir, 'terminal', this.generation + '-cez-manager'); }
  private get tokenFile() { return join(this.project.dir, 'terminal', this.generation + '-claude-token'); }
  /** The stable tool path the role names; it finds this generation through the session map. */
  get toolPath() { return claudeManagerTool(this.project.dir); }
  get capability() { return this.token; }

  /**
   * **Start**: plain `claude` in the home. The folder hook adopts it into this screen through `startToken`;
   * `--resume` only for **Continue last conversation** (spec 2026-12-08-terminal-only-managers rule 5a).
   */
  static async open(project: Project, profileEnv: Record<string, string>, origin: string, pid: () => number | undefined, lost: () => void,
    options: { resume?: string; onChange?: () => void; syncPlans?: () => Promise<unknown> } = {}) {
    const screen = new ClaudeScreen(project, profileEnv, pid, options.onChange, options.syncPlans);
    screen.release = takeManagerLease(project.dir, () => { lost(); void screen.close(); });
    try {
      await screen.issue(origin);
      const args = project.home.extraRoots.flatMap(root => ['--add-dir', root]);
      if (!agentModelsLocked(project.root)) {
        if (project.manager.model) args.push('--model', project.manager.model);
        if (project.manager.effort) args.push('--effort', project.manager.effort);
      }
      if (options.resume) args.push('--resume', options.resume);
      const program = { file: resolveClaudeExecutable(), args };
      return { screen, program, env: { CEZ_START_TOKEN: screen.startToken! } };
    } catch (error) { await screen.close(); throw error; }
  }

  /** A plain `claude` started in the home, in the owner's own terminal: tracked by its pid, with no pty. */
  static async adopt(project: Project, profileEnv: Record<string, string>, origin: string, pid: number, lost: () => void,
    options: { onChange?: () => void; syncPlans?: () => Promise<unknown>; switching?: () => void } = {}) {
    const birth = processBirth(pid);
    if (!birth) return;
    const screen = new ClaudeScreen(project, profileEnv, () => pid, options.onChange, options.syncPlans, 'external');
    screen.birth = birth;
    screen.switching = options.switching;
    screen.release = takeManagerLease(project.dir, () => { lost(); void screen.close(); });
    try {
      await screen.issue(origin);
      return screen;
    } catch (error) { await screen.close(); throw error; }
  }

  /** Token and tools for this generation; the hooks find the generation through `terminal/sessions/<session>.json`. */
  private async issue(origin: string) {
    await mkdir(join(this.project.dir, 'terminal', 'sessions'), { mode: 0o700, recursive: true });
    const prefix = [...commandPrefix(), 'manager', 'terminal', 'claude-bridge', origin, this.project.manager.id, this.generation]
      .map(shellQuote).join(' ');
    await writeFile(this.tokenFile, this.token, { mode: 0o600, flag: 'wx' });
    await writeFile(this.shim, '#!/bin/sh\nexec ' + prefix + ' tool "$@"\n', { mode: 0o700, flag: 'wx' });
    const stable = [...commandPrefix(), 'manager', 'hook', 'claude', 'tool', this.project.manager.id].map(shellQuote).join(' ');
    await writeFile(this.toolPath + '.tmp', `#!/bin/sh\nexport CEZ_HOME=${shellQuote(cezarHomeDir())}\nexec ${stable} "$@"\n`, { mode: 0o700 });
    await rename(this.toolPath + '.tmp', this.toolPath);
  }

  private sessionFile(session: string) { return join(this.project.dir, 'terminal', 'sessions', session + '.json'); }

  /** Later hooks of `session` reach this generation. Only the current session stays listed. */
  private async bindSession(session: string) {
    const dir = join(this.project.dir, 'terminal', 'sessions');
    for (const name of await readdir(dir).catch(() => [])) if (name !== session + '.json') await unlink(join(dir, name)).catch(() => undefined);
    this.saveBinding(session);
  }

  /** The binding keeps the recap's unconfirmed held items, so a restarted cockpit neither repeats nor loses them. */
  private saveBinding(session: string) {
    const recap = this.recapHeld?.session === session ? { ids: this.recapHeld.ids, at: this.recapHeld.at } : undefined;
    atomicWriteJsonSync(this.sessionFile(session), { generation: this.generation, root: this.project.root, ...(recap ? { recap } : {}) });
  }

  location(): ClaudeSessionLocation {
    const pid = this.pid();
    return pid === undefined ? { where: this.where } : { where: this.where, pid };
  }

  /** Claude's API error rows (a usage limit, a rejected login) the transcript showed since the last call. */
  takeAgentErrors(): Array<{ key: string; text: string }> {
    return this.transcript?.takeAgentErrors() ?? [];
  }

  /** A Start screen lives while its pty does; an adopted one while its process does. */
  alive(): boolean {
    if (this.stopped) return false;
    if (this.where === 'cockpit') return true;
    const pid = this.pid();
    return pid !== undefined && processBirth(pid) === this.birth;
  }

  /** Whether this adopt hook belongs to this screen's own process. */
  owns(input: ClaudeAdoptRequest): boolean {
    return (this.startToken !== undefined && input.startToken === this.startToken) || (this.pid() !== undefined && this.pid() === input.pid);
  }

  /** Verifies and registers an adopted session. A fresh conversation's recap acknowledges its held items later. */
  async register(input: ClaudeAdoptRequest, store: ManagerStore, publish: Publish, prepareHistory?: () => Promise<void>, questions?: ClaudeQuestionPort) {
    const reply = await this.handle({ action: 'register', generation: this.generation, session: input.session, transcript: input.transcript },
      this.token, store, publish, () => true, prepareHistory, questions);
    if (reply?.ready) await this.bindSession(input.session);
    return reply;
  }

  recapIncludes(session: string, ids: string[]) {
    this.recapHeld = ids.length ? { session, ids, at: Date.now() } : undefined;
    this.saveBinding(session);
  }

  /** A re-adopted session's unconfirmed recap items, from its binding. */
  restoreRecap(session: string): string[] {
    try {
      const saved = z.object({ recap: z.object({ ids: z.array(z.string()), at: z.number() }) })
        .parse(JSON.parse(readFileSync(this.sessionFile(session), 'utf8')));
      this.recapHeld = { session, ...saved.recap };
      return saved.recap.ids;
    } catch { return []; }
  }

  /** The recap's held items, once the adopt hook confirms it printed them; or, `expired`, once nothing confirmed them in time. */
  takeRecapHeld(session: string, mode: 'confirmed' | 'expired'): string[] | undefined {
    const pending = this.recapHeld;
    if (pending?.session !== session || this.registeredSession !== session) return;
    if (mode === 'expired' && Date.now() - pending.at < RECAP_CONFIRM_MS) return;
    this.recapHeld = undefined;
    this.saveBinding(session);
    return pending.ids;
  }

  private saveSession(session: string) {
    atomicWriteJsonSync(this.checkpoint, { binding: this.binding, session, resumable: this.resumable, generation: this.deliveryGeneration,
      root: this.project.root, projectId: this.project.project?.id ?? '', profile: this.project.manager.agentProfile });
  }

  /** Still this manager's session: the same home (its main project, or the Workspace folder), agent and account. */
  matches(manager?: Manager) {
    const projectId = this.project.project?.id;
    return !this.stopped && !existsSync(terminalOptOutFile(this.project.root)) && !!manager && !manager.inactive && !!manager.autonomous
      && mainProjectId(manager) === projectId && !!manager.workspace === !!this.project.manager.workspace
      && manager.runner === this.runner && manager.agentProfile === this.project.manager.agentProfile
      && (projectId === undefined || managerAccessOf(manager, projectId) === 'write');
  }

  async close() {
    if (this.stopped) return;
    this.stopped = true;
    this.transcript?.close();
    try { await Promise.all([this.shim, this.tokenFile].map(p => unlink(p).catch(() => undefined))); }
    finally { try { this.release?.(); } catch { /* The compromised lease has a new owner. */ } }
  }

  ownsCapability(token: string | undefined) { return token === this.token; }

  /** Claude writes the same per-process session entry that its agents command displays. */
  activity(): 'busy' | 'idle' | 'unknown' | undefined {
    const pid = this.pid();
    if (this.stopped || !pid || !this.session) return;
    let fd: number | undefined;
    try {
      fd = openSync(join(this.account, 'sessions', pid + '.json'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.size > 256 * 1024) return 'unknown';
      const record = activityRecord.parse(JSON.parse(readFileSync(fd, 'utf8')));
      return record.pid === pid && record.kind === 'interactive' && record.cwd === this.project.root && record.sessionId === this.session
        ? record.status : 'unknown';
    } catch { return 'unknown'; }
    finally { if (fd !== undefined) closeSync(fd); }
  }

  private async foreground(session: string) {
    const pid = this.pid();
    if (!pid) return undefined;
    const inventory = await promisify(execFile)(resolveClaudeExecutable(), ['agents', '--json'], {
      cwd: this.project.root, env: { ...process.env, ...this.profileEnv }, timeout: 5000, maxBuffer: 2 * 1024 * 1024,
    }).catch(() => undefined);
    if (!inventory) return undefined;
    const registered = await terminalProject(this.project.root);
    if (registered?.manager.id !== this.project.manager.id || registered.project?.id !== this.project.project?.id) return false;
    if (!this.switching && (registered.manager.runner ?? (await loadConfig(this.project.root)).defaultRunner) !== 'claude') return false;
    // Claude also lists background agents that have no terminal PID.
    const identity = z.object({ kind: z.literal('interactive'), pid: z.literal(pid) });
    const rows = z.array(z.unknown()).parse(JSON.parse(inventory.stdout)).filter(row => identity.safeParse(row).success);
    const owner = rows.length === 1 && activeAgent.safeParse(rows[0]);
    return !this.stopped && this.pid() === pid && !!owner && owner.success
      && owner.data.sessionId === session && owner.data.cwd === this.project.root;
  }

  async currentClientInput(store: ManagerStore) {
    const history = this.transcript;
    if (!history || this.activity() !== 'busy' || !await this.foreground(history.session)) return;
    const current = () => this.transcript === history && this.session === history.session && !this.stopped;
    const input = await history.currentClientInput(current);
    if (!input || !current() || !this.matches(store.get(this.project.manager.id)) || this.activity() !== 'busy') return;
    if ('id' in input) return input;
    const original = store.messages(this.project.manager.id).find(m => m.kind === 'user'
      && m.terminalDelivery?.generation === this.deliveryGeneration && m.terminalDelivery.threadId === history.session
      && m.terminalDelivery.receiptId === input.ticket && ['accepted', 'delivered'].includes(m.terminalDelivery.status));
    if (original?.kind === 'user') return { id: original.id, text: original.text };
  }

  async syncHistory(store: ManagerStore, publish: Publish, prepare: () => Promise<void>) {
    const history = this.transcript;
    if (!history) return;
    const current = () => this.transcript === history && this.session === history.session && this.matches(store.get(this.project.manager.id));
    await history.sync(store, this.project.manager.id, publish, async () => {
      if (!current() || !await this.foreground(history.session)) return false;
      await prepare();
      return current();
    }, current);
  }

  private closeQuestions(port: ClaudeQuestionPort | undefined, key?: string) {
    for (const [k, requestId] of this.questions) {
      if (key !== undefined && k !== key) continue;
      this.questions.delete(k);
      port?.close(requestId);
    }
  }

  async handle(input: ClaudeScreenRequest, token: string | undefined, store: ManagerStore, publish: Publish, mayStart = () => true,
    prepareHistory: () => Promise<void> = async () => {}, questions?: ClaudeQuestionPort): Promise<Reply | undefined> {
    const id = this.project.manager.id;
    const current = () => this.matches(store.get(id)) && input.generation === this.generation && !this.retired.has(input.session);
    if (!current() || !this.ownsCapability(token)) return;
    const ours = (m: ManagerMessage): m is User => m.kind === 'user' && !!m.terminalDelivery?.generation?.startsWith(this.binding);
    const pending = () => store.messages(id).find((m): m is User => ours(m)
      && (m.terminalDelivery?.status === 'queued' || m.terminalDelivery?.status === 'accepted'));
    if (input.action === 'wait') {
      if (input.start) {
        if (this.session && this.session !== input.session && (!await this.foreground(input.session) || !current())) return { finished: true };
        this.watcher = { session: input.session, id: input.watcher };
      }
      if (this.watcher?.id !== input.watcher || this.watcher.session !== input.session) return { finished: true };
      // Claude reports `waiting` while its dialog is open, so an idle session left a question behind (Esc sends no Stop).
      if (this.questions.size && this.activity() === 'idle') this.closeQuestions(questions);
      const head = pending()?.terminalDelivery;
      if (this.registeredSession !== input.session || head?.status === 'accepted') return { ready: false };
      // A message waits behind an open question; it reaches the session after the answer. Claude reads `busy`
      // through Stop hooks and a pushed-back turn, so a ticket only goes to a turn that has really ended.
      if ((!head && !this.wake.canOffer(store)) || !mayStart() || this.activity() === 'busy' || this.wake.active(store) || this.awaitingReply || this.questions.size || this.session !== input.session || (head?.generation === this.deliveryGeneration && head.threadId === input.session
        && head.receiptId && this.announced === head.receiptId)) return { ready: false };
    }
    const foreground = await this.foreground(input.session);
    if (!current()) return;
    // A busy CLI can time out before it lists the new PTY. No role has been issued yet.
    if (foreground === undefined && input.action === 'register') return { ready: false };
    if (!foreground) return;
    if (input.action === 'register') {
      if (this.switching) {
        const commit = this.switching;
        this.switching = undefined;
        this.runner = 'claude';
        commit();
      }
      if (this.session && this.session !== input.session) {
        // The replacement's verified SessionStart seals the previous transcript before releasing it.
        const previous = this.transcript;
        if (previous) {
          const stillOurs = () => current() && this.transcript === previous;
          await previous.flush(store, id, publish, async () => { await prepareHistory(); return stillOurs(); }, stillOurs)
            .catch(() => { /* A missing old transcript must not prevent a new manager charter. */ });
          if (!current()) return;
        }
        previous?.close();
        this.closeQuestions(questions);
        this.transcript = undefined;
        this.wake.reset(store);
        this.retired.add(this.session);
        this.awaitingReply = undefined;
        this.resumable = false;
      }
      this.session = input.session;
      if (input.transcript && !this.transcript) this.transcript = new ClaudeTranscript(input.session, this.project.root, this.account, input.transcript, this.onChange);
      for (const message of store.messages(id)) {
        if (!ours(message) || message.terminalDelivery?.status !== 'accepted') continue;
        const delivery = message.terminalDelivery;
        if (delivery.generation !== this.deliveryGeneration || delivery.threadId !== input.session) {
          interruptClientDelivery(store, id, message, publish);
        }
      }
      this.wake.recover(store, this.binding);
      this.saveSession(input.session);
      this.registeredSession = input.session;
      return { ready: true };
    }
    if (this.session !== input.session) return;
    if (input.action === 'tool') return { ready: true };
    if (input.action === 'pretool') {
      const decision = await managerHookCheck(this.project, { kind: 'question', turnKey: input.turnKey });
      if (!current() || this.session !== input.session) return;
      if (!decision.allow) return { deny: decision.reason };
      // A passed question gets a fresh card, even when the same question was asked before.
      const key = fingerprint(input.session, input.questions);
      this.closeQuestions(questions, key);
      this.questions.set(key, randomUUID());
      return { ready: true };
    }
    if (input.action === 'question' || input.action === 'question-closed') {
      const key = fingerprint(input.session, input.questions);
      if (input.action === 'question-closed') {
        this.closeQuestions(questions, key);
        return { ready: true };
      }
      if (!questions) return { finished: true };
      const mapped = claudeTerminalQuestionsOf(input.questions);
      if ('skipped' in mapped) {
        console.warn(`[cezar] A Claude terminal question was not mirrored to the cockpit: ${mapped.skipped}.`);
        return { finished: true };
      }
      let requestId = this.questions.get(key);
      if (!requestId && input.start) this.questions.set(key, requestId = randomUUID());
      if (!requestId) return { finished: true };
      if (input.start) questions.open(requestId, mapped.questions);
      const answer = await questions.wait(requestId, QUESTION_POLL_MS);
      if (!current() || this.session !== input.session) return;
      if (answer === 'pending') return { ready: false };
      if (answer === 'closed') return { finished: true };
      const answers = claudeAnswers(mapped.questions, answer);
      return Object.keys(answers).length ? { answers } : { finished: true };
    }
    if (input.action === 'stop') {
      const same = () => current() && this.session === input.session;
      if (input.turnKey) {
        const decision = await managerHookCheck(this.project, { kind: 'turnEnd', turnKey: input.turnKey, lastMessage: input.text }, this.syncPlans);
        if (!same()) return;
        // A pushed-back turn continues: its reply, wake and awaited answer stay open until the stop that ends it.
        if (!decision.allow) return { deny: decision.reason };
      }
      const complete = await this.transcript?.flush(store, id, publish, async () => { await prepareHistory(); return same(); }, same)
        .catch(() => { /* The periodic reader will retry. */ });
      if (!same()) return;
      // The turn ended, so no question of it still waits.
      this.closeQuestions(questions);
      const answerId = complete && this.transcript?.projectedAnswer(input.text);
      const projected = answerId ? store.message(id, answerId) : undefined;
      this.wake.finish(store, input.session, input.text, publish, projected?.kind === 'assistant' ? projected : undefined);
      if (!this.resumable) {
        this.resumable = true;
        this.saveSession(input.session);
      }
      const last = this.awaitingReply && store.message(id, this.awaitingReply);
      this.awaitingReply = undefined;
      if (!projected && last && input.text.trim() && !store.message(id, 'claude-answer:' + last.id)) {
        publish({ kind: 'assistant', id: 'claude-answer:' + last.id, text: input.text, at: new Date().toISOString(),
          seq: store.nextSeq(id), turn: 'chat', commands: [], streaming: false });
      }
      return { ready: true };
    }
    if (input.action === 'read' || input.action === 'ack') {
      const result = this.wake.consume(store, input.session, input.ticket, input.action, mayStart());
      if (result) return result;
    }
    if (input.action === 'ack' && store.messages(id).some(m => ours(m) && m.terminalDelivery?.status === 'delivered'
      && m.terminalDelivery.generation === this.deliveryGeneration && m.terminalDelivery.threadId === input.session
      && m.terminalDelivery.receiptId === input.ticket)) return { ready: true };
    const message = pending();
    if (input.action === 'wait') {
      if (this.watcher?.id !== input.watcher || this.watcher.session !== input.session) return { finished: true };
      if (this.registeredSession !== input.session || message?.terminalDelivery?.status === 'accepted'
        || !mayStart() || this.wake.active(store) || this.awaitingReply) return { ready: false };
    }
    if (!message) {
      if (input.action !== 'wait') return;
      const ticket = this.wake.offer(store, input.session);
      return ticket ? { ticket } : { ready: false };
    }
    const delivery = message.terminalDelivery!;
    const bound = delivery.generation === this.deliveryGeneration && delivery.threadId === this.session;
    if (input.action === 'wait') {
      const ticket = (bound && delivery.receiptId) || randomUUID();
      if (this.announced === ticket) return { ready: false };
      publish({ ...message, terminalDelivery: { status: 'queued', generation: this.deliveryGeneration, threadId: this.session, receiptId: ticket } });
      this.announced = ticket;
      return { ticket };
    }
    if (!bound || delivery.receiptId !== input.ticket) return;
    if (input.action === 'ack' && delivery.status !== 'accepted') return;
    publish({ ...message, terminalDelivery: { ...delivery, status: input.action === 'read' ? 'accepted' : 'delivered' } });
    if (input.action === 'ack') {
      this.awaitingReply = message.id;
      return { ready: true };
    }
    return { text: JSON.stringify({ id: message.id, text: message.text, attachments: message.attachments?.map(a => join(store.attachmentsDir(id), a.file)) }) };
  }
}
