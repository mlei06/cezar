import {
  appendFileSync,
  chmodSync,
  closeSync,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { z } from 'zod';
import {
  managerMessageSchema,
  managerOriginSchema,
  managerSchema,
  sanitizeAttachmentName,
  storedAttachmentExtension,
  type AttachmentInput,
  type Manager,
  type ManagerAttachment,
  type ManagerMessage,
} from '@open-mercato/cezar-contract';
import { collectSecretValues, redactDeep, redactSecrets } from '../core/secret-redaction.ts';
import { assertCezarHomeWriteIsSandboxed, managersDir, managersPath } from '../paths.ts';
import { atomicWriteJsonSync } from '../workspace/config.ts';

/**
 * `~/.cezar/managers.json` plus `~/.cezar/managers/<id>/` (spec 2026-10-31-managers § Model).
 *
 * Nothing is cached across calls except the chat tail, and that is re-synced from the file before
 * every read: `~/.cezar` is shared by every cezar process on the machine, so a second cockpit's
 * write must show up here without an event.
 */

const sessionMetaSchema = z
  .object({
    startedAt: z.string(),
    lastAt: z.string(),
    turns: z.number().int().min(0),
    contextTokens: z.number().int().min(0).optional(),
    /** The open cards this transcript was last shown in full (`openCardsDigest`). */
    cardsDigest: z.string().optional(),
    guidanceDigest: z.string().optional(),
    recordsDigest: z.string().optional(),
    recoverAfterNative: z.boolean().optional(),
  })
  .optional()
  .catch(undefined);

/** A list whose unreadable entries are dropped one by one, not the whole list. */
function salvaged<T extends z.ZodType>(entry: T) {
  return z.array(z.unknown()).optional().catch(undefined)
    .transform((list) => list?.flatMap((item) => { const parsed = entry.safeParse(item); return parsed.success ? [parsed.data as z.output<T>] : []; }));
}

const heldItemSchema = z.object({
  id: z.string(),
  at: z.string(),
  kind: z.enum(['message', 'followup', 'attention', 'manager-message']),
  text: z.string(),
  /** The event's identity: one event is held once. */
  ledger: z.string().optional(),
  /** A `message` item's chat message. */
  messageId: z.string().optional(),
});
export type HeldItem = z.infer<typeof heldItemSchema>;

const stateSchema = z
  .object({
    sessionId: z.string().optional().catch(undefined),
    /** Own transcripts: text a watch or job read must not be live in the next chat turn. */
    watchSessionId: z.string().optional().catch(undefined),
    jobSessionId: z.string().optional().catch(undefined),
    /** `runner|account` the session belongs to: a transcript does not follow either change. */
    sessionKey: z.string().optional().catch(undefined),
    /** Per transcript: when it started, its last turn, how many turns and how much context it holds
     *  (spec 2026-11-21-manager-short-sessions-and-memory § 2.2–2.3). */
    sessions: z.object({ chat: sessionMetaSchema, watch: sessionMetaSchema, job: sessionMetaSchema }).catch({}),
    lastCheckAt: z.string().optional().catch(undefined),
    /** Attention keys already spoken about, → when. A key that disappears is forgotten. */
    reported: z.record(z.string(), z.string()).catch({}),
    costUsd: z.number().min(0).catch(0),
    /** Highest `seq` the user has opened; -1 so a first message at seq 0 still counts as unread. */
    readSeq: z.number().int().min(-1).catch(-1),
    /** Replies still streaming at that read: at or under `readSeq`, yet unread once they settle. */
    readStreaming: z.array(z.string()).catch([]),
    watchFailures: z.number().int().min(0).catch(0),
    /** Diagnostics: the newest failed turn's cause, as the agent printed it. Never shown raw. */
    lastFailure: z
      .object({ at: z.string(), turn: z.string(), kind: z.string(), cause: z.string() })
      .optional()
      .catch(undefined),
    /** The one notice a run of failed watch checks keeps rewriting, rather than adding lines. */
    watchNoticeId: z.string().optional().catch(undefined),
    /** What the chat session has not heard yet (a decision, a question asked elsewhere). */
    notes: z.array(z.string()).catch([]),
    /** Tasks this manager hears about, `<projectId>/<runId>` → since when (spec § Followed tasks). */
    follows: z.record(z.string(), z.object({
      at: z.string(),
      created: z.boolean().optional(),
      unreadableIndexReported: z.boolean().optional(),
    })).catch({}),
    /** Tasks it created, `<projectId>/<runId>` → when: kept past an unfollow (the Tasks table's manager facet). */
    created: z.record(z.string(), z.string()).catch({}),
    /** Followed-task events the follow-up turn has not taken up yet; `ledger` is the event's identity. */
    followups: z.array(z.object({ ledger: z.string(), line: z.string(), recoveryPlans: z.array(z.string()).optional() })).catch([]),
    /** Most recently queued credential-wait ID per project plan, committed with its follow-up. */
    connectionRetryReceipts: z.record(z.string(), z.string()).default({}),
    credentialReceipts: z.record(z.string(), z.string()).default({}),
    /** Work waiting for the manager's session, oldest first (spec 2026-12-08-terminal-only-managers § Holding work
     *  for the session). An item leaves only when a session acknowledges it. */
    held: z.array(heldItemSchema).optional().catch(undefined),
    /** Messages from other managers this one has not answered yet (spec 2026-12-08-terminal-only-managers § Messages
     *  between managers): `messageId` is the user message in this chat. Its next settled reply answers them. */
    inbound: salvaged(z.object({ messageId: z.string(), from: managerOriginSchema })),
    /** Messages this manager sent: one unanswered per recipient (`messageId` set); later ones wait here without it.
     *  `id` is the chat message id a waiting one gets once it is sent. */
    outbound: salvaged(z.object({
      id: z.string(), to: z.string(), messageId: z.string().optional(), text: z.string(), hop: z.number().int().min(1),
    })),
    /** Replies from other managers routed to this one, by held item, with their hop: the turn that takes one carries
     *  its hop, so a message sent in that turn goes one deeper. Cleared when that turn ends. */
    replyHops: salvaged(z.object({ heldId: z.string(), hop: z.number().int().min(1) })),
    /** The native turns (Codex, OpenCode) already handled as ended, newest last. */
    endedTurns: z.array(z.string()).optional().catch(undefined),
    /** Per OpenCode session, the newest input already handled as an ended turn. */
    openCodeTurnMarks: z.record(z.string(), z.string()).optional().catch(undefined),
    /** The newest chat `seq` when the last Claude turn ended: that turn's reply comes after it. */
    turnEndSeq: z.number().int().optional().catch(undefined),
    /** A submitted batch remains owed until its native turn finishes. Other arrivals retain their own ledger. */
    terminalWake: z.object({
      id: z.string().uuid(), ledgers: z.array(z.string()), text: z.string(), generation: z.string(),
      /** The held items this wake carries; its acknowledgement removes them. */
      held: z.array(z.string()).optional(),
      job: z.object({ id: z.string(), name: z.string(), runAt: z.string() }).optional(),
      status: z.enum(['queued', 'submitting', 'accepted', 'uncertain']), threadId: z.string().optional(),
      receiptId: z.string().optional(), turnId: z.string().optional(), retryAt: z.number().finite().positive().optional(),
      serviceFailures: z.number().int().nonnegative().optional(),
    }).optional(),
    /** The MCP servers the last Claude session reported (spec 2026-11-12-manager-connectors). */
    connectors: z
      .object({
        observedAt: z.string(),
        servers: z.array(z.object({ key: z.string(), name: z.string(), status: z.string(), tools: z.array(z.string()) })),
      })
      .optional()
      .catch(undefined),
    /** Bash commands the policy refused, newest first (spec 2026-10-31-managers, Safety). */
    bashDenials: z
      .array(z.object({ command: z.string(), reason: z.string(), at: z.string(), count: z.number().int().min(1) }))
      .catch([]),
    /** A usage limit's reset: no timed turn runs before it, then the chat it cut off replays. */
    resume: z
      .object({
        at: z.string(),
        /** The assistant messages showing the hint, cleared when it fires or is cancelled. */
        messageIds: z.array(z.string()),
        chat: z.object({ text: z.string(), paths: z.array(z.string()), messageIds: z.array(z.string()) }).optional(),
      })
      .optional()
      .catch(undefined),
    /** The chat a rejected login cut off (spec 2026-11-18-inline-account-reconnect): a reconnect
     *  of that account replays it once. Cleared by the next chat turn either way. */
    authRetry: z
      .object({
        messageId: z.string(),
        chat: z.object({ text: z.string(), paths: z.array(z.string()), messageIds: z.array(z.string()) }),
      })
      .optional()
      .catch(undefined),
    /** The agent chain (spec 2026-11-25-manager-agent-chain): the row answering now and the rows that cannot. */
    chain: z
      .object({
        /** Absent = #1. */
        active: z.object({ slot: z.number().int().min(0).max(3), reason: z.string(), since: z.string() }).optional(),
        /** `runner|account` → why that row is skipped and until when. */
        holds: z.record(z.string(), z.object({
          until: z.string(),
          reason: z.enum(['usage-limit', 'held', 'auth', 'billing', 'missing-cli']),
          streak: z.number().int().min(1).optional(),
          accountKey: z.string().optional(),
        })).catch({}),
      })
      .optional()
      .catch(undefined),
    /** Transcripts of the other chain rows, by session key: going back resumes a still-young one. */
    parkedSessions: z
      .record(z.string(), z.object({
        sessionId: z.string().optional(),
        watchSessionId: z.string().optional(),
        jobSessionId: z.string().optional(),
        sessions: z.object({ chat: sessionMetaSchema, watch: sessionMetaSchema, job: sessionMetaSchema }).catch({}),
        /** The chat's last seq when it was parked: a reply after it means the transcript missed turns. */
        parkedSeq: z.number().int().optional(),
      }))
      .optional()
      .catch(undefined),
  })
  .passthrough();

export type ManagerState = z.infer<typeof stateSchema>;

const EMPTY_STATE = (): ManagerState => stateSchema.parse({});

const managersFileSchema = z.object({ managers: z.array(z.unknown()).catch([]) }).passthrough();

interface Row {
  raw: Record<string, unknown>;
  manager?: Manager;
}

/** A newer cezar's keys survive an older one: only the keys this version knows are overwritten. */
function mergeRow(row: Row): Record<string, unknown> {
  if (!row.manager) return row.raw;
  const extras = Object.fromEntries(Object.entries(row.raw).filter(([key]) => !(key in managerSchema.shape)));
  return { ...extras, ...row.manager };
}

class ChatLog {
  private readonly messages = new Map<string, ManagerMessage>();
  private offset = 0;
  private tail = '';

  constructor(
    private readonly path: string,
    private readonly warn: (message: string) => void,
  ) {}

  /** Read what was appended since last time, by anyone. Unparseable lines are skipped. */
  private sync(): void {
    let fd: number;
    try {
      fd = openSync(this.path, 'r');
    } catch {
      return;
    }
    try {
      const { size } = fstatSync(fd);
      if (size < this.offset) {
        this.messages.clear();
        this.offset = 0;
        this.tail = '';
      }
      if (size === this.offset) return;
      const buffer = Buffer.alloc(size - this.offset);
      readSync(fd, buffer, 0, buffer.length, this.offset);
      this.offset = size;
      const lines = `${this.tail}${buffer.toString('utf8')}`.split('\n');
      this.tail = lines.pop() ?? '';
      let corrupt = 0;
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const parsed = managerMessageSchema.safeParse(JSON.parse(line));
          if (parsed.success) this.messages.set(parsed.data.id, parsed.data);
          else corrupt += 1;
        } catch {
          corrupt += 1;
        }
      }
      if (corrupt > 0) this.warn(`[cezar] ${this.path}: skipped ${corrupt} unreadable line(s)`);
    } finally {
      closeSync(fd);
    }
  }

  all(): ManagerMessage[] {
    this.sync();
    return [...this.messages.values()].sort((a, b) => a.seq - b.seq);
  }

  get(id: string): ManagerMessage | undefined {
    this.sync();
    return this.messages.get(id);
  }

  nextSeq(): number {
    this.sync();
    let max = -1;
    for (const message of this.messages.values()) if (message.seq > max) max = message.seq;
    return max + 1;
  }

  /** The newest write of an id wins on replay, so a replace is one more appended line. */
  persist(message: ManagerMessage): void {
    this.sync();
    assertCezarHomeWriteIsSandboxed(this.path);
    appendFileSync(this.path, `${JSON.stringify(message)}\n`, { encoding: 'utf8', mode: 0o600 });
    this.messages.set(message.id, message);
  }

  /** A streaming frame: visible to this process now, written when the turn settles. */
  setLive(message: ManagerMessage): void {
    this.messages.set(message.id, message);
  }
}

export class ManagerStore {
  private readonly logs = new Map<string, ChatLog>();
  private readonly warned = new Set<string>();
  private secrets = collectSecretValues();

  /** Stored secret values a turn was handed: redacted from every message from now on. */
  addSecretValues(values: readonly string[]): void {
    const fresh = values.filter((value) => value.length >= 8 && !this.secrets.includes(value));
    if (fresh.length) this.secrets = [...this.secrets, ...fresh].sort((a, b) => b.length - a.length);
  }

  constructor(private readonly warn: (message: string) => void = (message) => console.warn(message)) {}

  private warnOnce(message: string): void {
    if (this.warned.has(message)) return;
    this.warned.add(message);
    this.warn(message);
  }

  private readRows(): { file: Record<string, unknown>; rows: Row[]; corrupt: boolean } {
    const path = managersPath();
    if (!existsSync(path)) return { file: {}, rows: [], corrupt: false };
    let parsed: z.infer<typeof managersFileSchema>;
    try {
      parsed = managersFileSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
    } catch {
      this.warnOnce(`[cezar] ${path} is unreadable; managers start empty`);
      return { file: {}, rows: [], corrupt: true };
    }
    const { managers, ...file } = parsed;
    const rows = managers.flatMap((entry): Row[] => {
      if (typeof entry !== 'object' || entry === null) return [];
      const result = managerSchema.safeParse(entry);
      if (!result.success) this.warnOnce(`[cezar] ${path}: skipped an invalid manager entry`);
      return [{ raw: entry as Record<string, unknown>, ...(result.success ? { manager: result.data } : {}) }];
    });
    return { file, rows, corrupt: false };
  }

  list(): Manager[] {
    return this.readRows().rows.flatMap((row) => (row.manager ? [row.manager] : []));
  }

  get(id: string): Manager | undefined {
    return this.list().find((manager) => manager.id === id);
  }

  /** The Workspace manager; of legacy duplicates, the oldest. */
  workspaceManager(): Manager | undefined {
    return this.list().filter((manager) => manager.workspace).sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
  }

  /** Read-modify-write in one tick, atomic rename. A corrupt file is kept aside, never overwritten. */
  mutate(change: (managers: Manager[]) => Manager[]): Manager[] {
    const { file, rows, corrupt } = this.readRows();
    const path = managersPath();
    if (corrupt) renameSync(path, `${path}.corrupt-${Date.now()}`);
    const invalid = rows.filter((row) => !row.manager);
    const byId = new Map(rows.flatMap((row) => (row.manager ? [[row.manager.id, row] as const] : [])));
    const next = change(rows.flatMap((row) => (row.manager ? [row.manager] : [])));
    atomicWriteJsonSync(path, {
      ...file,
      managers: [...next.map((manager) => mergeRow({ raw: byId.get(manager.id)?.raw ?? {}, manager })), ...invalid.map(mergeRow)],
    });
    return next;
  }

  update(id: string, change: (manager: Manager) => Manager): Manager | undefined {
    let updated: Manager | undefined;
    this.mutate((managers) => managers.map((manager) => (manager.id === id ? (updated = change(manager)) : manager)));
    return updated;
  }

  dir(id: string): string {
    return join(managersDir(), id);
  }

  attachmentsDir(id: string): string {
    return join(this.dir(id), 'attachments');
  }

  /** Keeps the bytes on disk; the chat file only names them. */
  saveAttachment(id: string, attachment: AttachmentInput, seq: number): { saved: ManagerAttachment; path: string } {
    const dir = this.attachmentsDir(id);
    assertCezarHomeWriteIsSandboxed(dir);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const name = attachment.name ? sanitizeAttachmentName(attachment.name, attachment.mediaType) : null;
    const file = `pasted-${seq}-${randomBytes(4).toString('hex')}.${storedAttachmentExtension(attachment.mediaType, name ?? undefined)}`;
    const path = join(dir, file);
    writeFileSync(path, Buffer.from(attachment.data, 'base64'), { mode: 0o600 });
    return { saved: { file, mediaType: attachment.mediaType, ...(name ? { name } : {}) }, path };
  }

  /** The agent's cwd. Created on demand: deleting the directory loses history, never a turn. */
  workdir(id: string): string {
    const dir = join(this.dir(id), 'workdir');
    assertCezarHomeWriteIsSandboxed(dir);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    return dir;
  }

  /** The one place a Claude manager may Write: files it hands to a task with `--file`. */
  filesDir(id: string): string {
    const dir = join(this.workdir(id), 'files');
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    return dir;
  }

  /** Reads never create the directory: a read racing a delete must not bring the manager back. */
  private log(id: string): ChatLog {
    let log = this.logs.get(id);
    if (!log) {
      log = new ChatLog(join(this.dir(id), 'chat.ndjson'), (message) => this.warnOnce(message));
      this.logs.set(id, log);
    }
    return log;
  }

  private ensureDir(id: string): void {
    assertCezarHomeWriteIsSandboxed(this.dir(id));
    mkdirSync(this.dir(id), { recursive: true, mode: 0o700 });
    try {
      chmodSync(this.dir(id), 0o700);
    } catch {
      // best effort on filesystems without modes
    }
  }

  messages(id: string): ManagerMessage[] {
    return this.log(id).all();
  }

  message(id: string, messageId: string): ManagerMessage | undefined {
    return this.log(id).get(messageId);
  }

  nextSeq(id: string): number {
    return this.log(id).nextSeq();
  }

  redactText(text: string): string {
    return redactSecrets(text, this.secrets);
  }

  /** Command output and agent text can quote a token; the chat file outlives the turn. */
  persistMessage(id: string, message: ManagerMessage): ManagerMessage {
    const clean = redactDeep(message, this.secrets) as ManagerMessage;
    this.ensureDir(id);
    this.log(id).persist(clean);
    return clean;
  }

  setLiveMessage(id: string, message: ManagerMessage): ManagerMessage {
    const clean = redactDeep(message, this.secrets) as ManagerMessage;
    this.log(id).setLive(clean);
    return clean;
  }

  // A legacy cockpit may rewrite state.json during rollback. Keep the native receipts independently.
  private terminalCosts(id: string): Record<string, number> | undefined {
    const path = join(this.dir(id), 'terminal', 'costs.json');
    if (!existsSync(path)) return {};
    try {
      return z.record(z.string(), z.number().finite().positive()).parse(JSON.parse(readFileSync(path, 'utf8')));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
      this.warnOnce(`[cezar] Could not read terminal costs for manager ${id}.`);
    }
  }

  terminalCostUsd(id: string): number {
    return Object.values(this.terminalCosts(id) ?? {}).reduce((total, usd) => total + usd, 0);
  }

  /** Only the live screen holding the manager lease may record a provider's cumulative message costs. */
  observeTerminalCosts(id: string, session: string, costs: ReadonlyMap<string, number>): void {
    const receipts = this.terminalCosts(id);
    if (!receipts) return;
    let changed = false;
    for (const [message, usd] of costs) {
      const key = JSON.stringify([session, message]);
      if (usd <= (receipts[key] ?? 0)) continue;
      receipts[key] = usd;
      changed = true;
    }
    if (changed) {
      try { atomicWriteJsonSync(join(this.dir(id), 'terminal', 'costs.json'), receipts); }
      catch { this.warnOnce(`[cezar] Could not save terminal costs for manager ${id}.`); }
    }
  }

  state(id: string): ManagerState {
    const path = join(this.dir(id), 'state.json');
    if (!existsSync(path)) return EMPTY_STATE();
    try {
      return stateSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
    } catch {
      this.warnOnce(`[cezar] ${path} is unreadable; starting from an empty manager state`);
      return EMPTY_STATE();
    }
  }

  updateState(id: string, change: (state: ManagerState) => ManagerState): ManagerState {
    const next = change(this.state(id));
    atomicWriteJsonSync(join(this.dir(id), 'state.json'), next);
    return next;
  }

  removeFiles(id: string): void {
    this.logs.delete(id);
    assertCezarHomeWriteIsSandboxed(this.dir(id));
    rmSync(this.dir(id), { recursive: true, force: true });
  }
}
