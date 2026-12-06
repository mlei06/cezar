import { execFile } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { closeSync, constants, existsSync, fstatSync, openSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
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
import { takeManagerLease } from './terminal-owner.ts';
import { managerHookCheck, terminalOptOutFile, terminalRole, terminalProject } from './terminal-cli.ts';
import { claudeCheckpoint } from './claude-registration.ts';
import { ClaudeTranscript } from './claude-transcript.ts';
import { interruptClientDelivery } from './terminal-wake.ts';
import { ClaudeWakeInbox } from './claude-wake.ts';
import { projectManagerSkills, writeManagerSkillPlugin } from './manager-skills.ts';
import type { ManagerStore } from './store.ts';

const activeAgent = z.object({ kind: z.string(), pid: z.int(), sessionId: z.string(), cwd: z.string() });
const activityRecord = activeAgent.extend({ status: z.enum(['busy', 'idle']) });
const actor = { generation: z.uuid(), session: z.uuid() };
export const claudeBridgeRequest = z.discriminatedUnion('action', [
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
type Project = NonNullable<Awaited<ReturnType<typeof terminalProject>>>;
type User = Extract<ManagerMessage, { kind: 'user' }>;
type Reply = { text?: string; ticket?: string; ready?: boolean; finished?: boolean; deny?: string; answers?: Record<string, string> };
type Publish = (message: ManagerMessage) => void;
/** The engine's terminal question cards, as `openTerminalQuestion` and friends serve them. */
export interface ClaudeQuestionPort {
  open(requestId: string, questions: ManagerAsk['questions']): void;
  wait(requestId: string, ms: number): Promise<ManagerTerminalAnswers | 'pending' | 'closed'>;
  close(requestId: string): void;
}
const QUESTION_POLL_MS = 20_000;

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
      return ['2.1.333 (Claude Code)', '2.1.336 (Claude Code)', '2.1.337 (Claude Code)'].includes(stdout.trim());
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
  /** Open terminal questions by session and questions, so PermissionRequest and PostToolUse find the card PreToolUse passed. */
  private questions = new Map<string, string>();
  private constructor(private project: Project, private profileEnv: Record<string, string>, private pid: () => number | undefined, private onChange?: () => void,
    private syncPlans?: () => Promise<unknown>) {
    this.account = profileEnv.CLAUDE_CONFIG_DIR || process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
    this.binding = 'claude:' + createHash('sha256').update(JSON.stringify([
      project.project.id, project.root, project.manager.agentProfile ?? '',
      this.account,
    ])).digest('hex') + ':';
    this.wake = new ClaudeWakeInbox(project.manager.id, this.deliveryGeneration);
  }
  get deliveryGeneration() { return this.binding + this.generation; }
  private get checkpoint() { return join(this.project.dir, 'terminal/claude-session.json'); }
  private get shim() { return join(this.project.dir, 'terminal', this.generation + '-cez-manager'); }
  private get tokenFile() { return join(this.project.dir, 'terminal', this.generation + '-claude-token'); }
  private get settings() { return join(this.project.dir, 'terminal', this.generation + '-claude-settings.json'); }
  private get plugin() { return join(this.project.dir, 'terminal', 'claude-plugin'); }

  static async open(project: Project, profileEnv: Record<string, string>, origin: string, pid: () => number | undefined, lost: () => void, expectedSession?: string, onChange?: () => void,
    syncPlans?: () => Promise<unknown>) {
    const screen = new ClaudeScreen(project, profileEnv, pid, onChange, syncPlans);
    screen.release = takeManagerLease(project.dir, () => { lost(); void screen.close(); });
    try {
      await mkdir(join(project.dir, 'terminal'), { mode: 0o700, recursive: true });
      const prefix = [...commandPrefix(), 'manager', 'terminal', 'claude-bridge', origin, project.manager.id, screen.generation]
        .map(shellQuote).join(' ');
      await writeFile(screen.tokenFile, screen.token, { mode: 0o600, flag: 'wx' });
      await writeFile(screen.shim, '#!/bin/sh\nexec ' + prefix + ' tool "$@"\n', { mode: 0o700, flag: 'wx' });
      const hook = (action: string) => ({ type: 'command', command: prefix + ' ' + action });
      const wake = { ...hook('wait'), asyncRewake: true, timeout: 86400 };
      const inboxTools = ['read', 'ack'].map(action => 'Bash(' + screen.shim + ' inbox ' + action + ' *)');
      atomicWriteJsonSync(screen.settings, { permissions: { allow: inboxTools }, hooks: {
        SessionStart: [{ hooks: [hook('register'), wake] }], Stop: [{ hooks: [hook('stop'), wake] }],
        PreToolUse: [{ matcher: 'AskUserQuestion', hooks: [hook('pretool')] }],
        // Claude shows its question dialog while this hook waits, so the cockpit and the terminal race to answer.
        PermissionRequest: [{ matcher: 'AskUserQuestion', hooks: [{ ...hook('question'), timeout: 86400 }] }],
        PostToolUse: [{ matcher: 'AskUserQuestion', hooks: [hook('question-closed')] }],
      } });
      let resume: string | undefined;
      try {
        const prior = claudeCheckpoint.parse(JSON.parse(await readFile(screen.checkpoint, 'utf8')));
        if (prior.binding === screen.binding && prior.resumable) {
          resume = prior.session;
          screen.session = resume;
          screen.resumable = true;
        }
      } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      if (expectedSession && expectedSession !== resume) throw new Error('The saved Claude manager session or account changed before recovery.');
      const args = ['--settings', screen.settings];
      try {
        // Refreshed every launch, so a new bundle, an override or a HARNESS change reaches the next session.
        writeManagerSkillPlugin(screen.plugin, projectManagerSkills(project.root));
        args.push('--plugin-dir', screen.plugin);
      } catch (error) {
        console.warn(`[cezar] manager skills plugin: ${error instanceof Error ? error.message : String(error)}`);
      }
      if (!agentModelsLocked(project.root)) {
        if (project.manager.model) args.push('--model', project.manager.model);
        if (project.manager.effort) args.push('--effort', project.manager.effort);
      }
      if (resume) args.push('--resume', resume);
      const program = { file: resolveClaudeExecutable(), args };
      return { screen, program };
    } catch (error) { await screen.close(); throw error; }
  }

  private saveSession(session: string) {
    atomicWriteJsonSync(this.checkpoint, { binding: this.binding, session, resumable: this.resumable, generation: this.deliveryGeneration,
      root: this.project.root, projectId: this.project.project.id, profile: this.project.manager.agentProfile });
  }

  matches(manager?: Manager) {
    return !this.stopped && !existsSync(terminalOptOutFile(this.project.root)) && !!manager && !manager.inactive && !!manager.autonomous && manager.projects !== 'all'
      && manager.projects.length === 1 && manager.projects[0] === this.project.project.id
      && manager.runner === this.project.manager.runner && manager.agentProfile === this.project.manager.agentProfile && managerAccessOf(manager, this.project.project.id) === 'write';
  }

  async close() {
    if (this.stopped) return;
    this.stopped = true;
    this.transcript?.close();
    try { await Promise.all([this.shim, this.settings, this.tokenFile].map(p => unlink(p).catch(() => undefined))); }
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
    if (registered?.manager.id !== this.project.manager.id || registered.project.id !== this.project.project.id) return false;
    if ((registered.manager.runner ?? (await loadConfig(this.project.root)).defaultRunner) !== 'claude') return false;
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

  async handle(input: ClaudeBridgeRequest, token: string | undefined, store: ManagerStore, publish: Publish, mayStart = () => true,
    prepareHistory: () => Promise<void> = async () => {}, questions?: ClaudeQuestionPort): Promise<Reply | undefined> {
    const id = this.project.manager.id;
    const current = () => this.matches(store.get(id)) && input.generation === this.generation && !this.retired.has(input.session);
    if (!current() || !this.ownsCapability(token)) return;
    const ours = (m: ManagerMessage): m is User => m.kind === 'user' && !!m.terminalDelivery?.generation.startsWith(this.binding);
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
      return { text: terminalRole(this.project, this.shim) + '\nWhen notified of a cockpit inbox ticket, read it with ' + shellQuote(this.shim)
        + ' inbox read <ticket>. Carry out the request or follow-up, acknowledge the ticket after handling it with ' + shellQuote(this.shim)
        + ' inbox ack <ticket> silently. In your terminal reply, tell the client the outcome and what it means for them.' };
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
