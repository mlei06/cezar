import { execFile } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { managerAccessOf, type Manager, type ManagerMessage } from '@open-mercato/cezar-contract';
import { resolveClaudeExecutable } from '../core/claude-cli-runner.ts';
import { shellQuote } from '../core/shell-env.ts';
import { atomicWriteJsonSync } from '../workspace/config.ts';
import { commandPrefix } from './terminal-hook.ts';
import { takeManagerLease } from './terminal-owner.ts';
import { terminalOptOutFile, terminalRole, terminalProject } from './terminal-cli.ts';
import type { ManagerStore } from './store.ts';

const activeAgent = z.object({ kind: z.string(), pid: z.int(), sessionId: z.string(), cwd: z.string() });
const actor = { generation: z.uuid(), session: z.uuid() };
export const claudeBridgeRequest = z.discriminatedUnion('action', [
  z.object({ action: z.literal('register'), ...actor }),
  z.object({ action: z.literal('wait'), ...actor, watcher: z.uuid(), start: z.boolean() }),
  z.object({ action: z.literal('tool'), ...actor }),
  z.object({ action: z.literal('read'), ...actor, ticket: z.uuid() }),
  z.object({ action: z.literal('ack'), ...actor, ticket: z.uuid() }),
  z.object({ action: z.literal('stop'), ...actor, text: z.string() }),
]);
export type ClaudeBridgeRequest = z.infer<typeof claudeBridgeRequest>;
type Project = NonNullable<Awaited<ReturnType<typeof terminalProject>>>;
type User = Extract<ManagerMessage, { kind: 'user' }>;
type Reply = { text?: string; ticket?: string; ready?: boolean; finished?: boolean };
type Publish = (message: ManagerMessage) => void;
const saved = z.object({ binding: z.string(), session: z.uuid(), resumable: z.boolean() });

export class ClaudeScreen {
  readonly generation = randomUUID();
  readonly binding: string;
  private readonly token = randomBytes(32).toString('hex');
  private session?: string;
  private retired = new Set<string>();
  private announced?: string;
  private awaitingReply?: string;
  private watcher?: { session: string; id: string };
  private resumable = false;
  private stopped = false;
  private release?: () => void;
  private constructor(private project: Project, private profileEnv: Record<string, string>, private pid: () => number | undefined) {
    this.binding = 'claude:' + createHash('sha256').update(JSON.stringify([
      project.project.id, project.root, project.manager.agentProfile ?? '',
      profileEnv.CLAUDE_CONFIG_DIR || process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'),
    ])).digest('hex') + ':';
  }
  get deliveryGeneration() { return this.binding + this.generation; }
  private get checkpoint() { return join(this.project.dir, 'terminal/claude-session.json'); }
  private get shim() { return join(this.project.dir, 'terminal', this.generation + '-cez-manager'); }
  private get tokenFile() { return join(this.project.dir, 'terminal', this.generation + '-claude-token'); }
  private get settings() { return join(this.project.dir, 'terminal', this.generation + '-claude-settings.json'); }

  static async open(project: Project, profileEnv: Record<string, string>, origin: string, pid: () => number | undefined, lost: () => void) {
    const screen = new ClaudeScreen(project, profileEnv, pid);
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
      } });
      let resume: string | undefined;
      try {
        const prior = saved.parse(JSON.parse(await readFile(screen.checkpoint, 'utf8')));
        if (prior.binding === screen.binding && prior.resumable) {
          resume = prior.session;
          screen.session = resume;
          screen.resumable = true;
        }
      } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      const program = { file: resolveClaudeExecutable(), args: ['--settings', screen.settings, ...(resume ? ['--resume', resume] : [])] };
      return { screen, program };
    } catch (error) { await screen.close(); throw error; }
  }

  matches(manager?: Manager) {
    return !this.stopped && !existsSync(terminalOptOutFile(this.project.root)) && !!manager && !manager.inactive && manager.autonomous && manager.projects !== 'all'
      && manager.projects.length === 1 && manager.projects[0] === this.project.project.id
      && manager.runner === this.project.manager.runner && manager.agentProfile === this.project.manager.agentProfile && managerAccessOf(manager, this.project.project.id) === 'write';
  }

  async close() {
    if (this.stopped) return;
    this.stopped = true;
    try { await Promise.all([this.shim, this.settings, this.tokenFile].map(p => unlink(p).catch(() => undefined))); }
    finally { try { this.release?.(); } catch { /* The compromised lease has a new owner. */ } }
  }

  ownsCapability(token: string | undefined) { return token === this.token; }

  private async foreground(session: string) {
    const pid = this.pid();
    if (!pid) return false;
    const { stdout } = await promisify(execFile)(resolveClaudeExecutable(), ['agents', '--json'], {
      cwd: this.project.root, env: { ...process.env, ...this.profileEnv }, timeout: 5000, maxBuffer: 2 * 1024 * 1024,
    });
    const registered = await terminalProject(this.project.root);
    if (registered?.manager.id !== this.project.manager.id || registered.project.id !== this.project.project.id) return false;
    const rows = z.array(activeAgent).parse(JSON.parse(stdout)).filter(row => row.pid === pid && row.kind === 'interactive');
    return !this.stopped && this.pid() === pid && rows.length === 1 && rows[0]?.sessionId === session && rows[0].cwd === this.project.root;
  }

  async handle(input: ClaudeBridgeRequest, token: string | undefined, store: ManagerStore, publish: Publish): Promise<Reply | undefined> {
    const id = this.project.manager.id;
    const current = () => this.matches(store.get(id)) && input.generation === this.generation && !this.retired.has(input.session);
    if (!current() || !this.ownsCapability(token)) return;
    const ours = (m: ManagerMessage): m is User => m.kind === 'user' && !!m.terminalDelivery?.generation.startsWith(this.binding);
    const pending = () => store.messages(id).find((m): m is User => ours(m) && m.terminalDelivery?.status !== 'delivered');
    if (input.action === 'wait') {
      if (input.start) {
        if (this.session && this.session !== input.session && (!await this.foreground(input.session) || !current())) return { finished: true };
        this.watcher = { session: input.session, id: input.watcher };
      }
      if (this.watcher?.id !== input.watcher || this.watcher.session !== input.session) return { finished: true };
      const head = pending()?.terminalDelivery;
      if (!head || this.awaitingReply || this.session !== input.session || (head.generation === this.deliveryGeneration && head.threadId === input.session
        && head.receiptId && this.announced === head.receiptId)) return { ready: false };
    }
    if (!await this.foreground(input.session) || !current()) return;
    if (input.action === 'register') {
      if (this.session && this.session !== input.session) {
        this.retired.add(this.session);
        this.awaitingReply = undefined;
        this.resumable = false;
      }
      this.session = input.session;
      atomicWriteJsonSync(this.checkpoint, { binding: this.binding, session: this.session, resumable: this.resumable });
      return { text: terminalRole(this.project, this.shim) + '\nWhen notified of a cockpit inbox ticket, read it with ' + shellQuote(this.shim)
        + ' inbox read <ticket>. Handle the client’s message, acknowledge that ticket with ' + shellQuote(this.shim)
        + ' inbox ack <ticket>, then give the client your answer in the terminal.' };
    }
    if (this.session !== input.session) return;
    if (input.action === 'tool') return { ready: true };
    if (input.action === 'stop') {
      if (!this.resumable) {
        this.resumable = true;
        atomicWriteJsonSync(this.checkpoint, { binding: this.binding, session: this.session, resumable: true });
      }
      const last = this.awaitingReply && store.message(id, this.awaitingReply);
      this.awaitingReply = undefined;
      if (last && input.text.trim() && !store.message(id, 'claude-answer:' + last.id)) {
        publish({ kind: 'assistant', id: 'claude-answer:' + last.id, text: input.text, at: new Date().toISOString(),
          seq: store.nextSeq(id), turn: 'chat', commands: [], streaming: false });
      }
      return { ready: true };
    }
    if (input.action === 'ack' && store.messages(id).some(m => ours(m) && m.terminalDelivery?.status === 'delivered'
      && m.terminalDelivery.generation === this.deliveryGeneration && m.terminalDelivery.threadId === input.session
      && m.terminalDelivery.receiptId === input.ticket)) return { ready: true };
    const message = pending();
    if (!message) return input.action === 'wait' ? { ready: false } : undefined;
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
