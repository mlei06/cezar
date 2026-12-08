import { constants, watch, type FSWatcher } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { z } from 'zod';
import type { ManagerMessage } from '@open-mercato/cezar-contract';
import type { ManagerStore } from './store.ts';

const block = z.object({ type: z.string(), text: z.string().optional() });
const rowSchema = z.object({
  uuid: z.uuid(), parentUuid: z.uuid().nullish(), sessionId: z.uuid(), cwd: z.string(), type: z.string(), subtype: z.string().optional(),
  timestamp: z.iso.datetime({ offset: true }), isSidechain: z.boolean(), isMeta: z.boolean().optional(),
  promptId: z.string().optional(), turnCompanion: z.boolean().optional(), rowSource: z.string().optional(),
  origin: z.object({ kind: z.string() }).optional(), madeBy: z.string().optional(), isApiErrorMessage: z.boolean().optional(),
  message: z.object({ content: z.union([z.string(), z.array(block)]).optional() }).optional(),
});

type Row = z.infer<typeof rowSchema>;
function textOf(content: NonNullable<Row['message']>['content']) {
  return typeof content === 'string' ? content : content?.filter(block => block.type === 'text').map(block => block.text).join('\n');
}

function displayInput(text: string) {
  const command = /^<command-message>([\w.:-]+)<\/command-message>\s*<command-name>\/\1<\/command-name>(?:\s*<command-args>([\s\S]*)<\/command-args>)?$/u.exec(text);
  return command ? '/' + command[1] + (command[2] ? ' ' + command[2] : '') : text;
}

type Publish = (message: ManagerMessage) => void;
/** An error row this much older than the reader is history a resumed transcript replays, not a new event. */
const AGENT_ERROR_LOOKBACK_MS = 5 * 60_000;

/** Follow the main transcript that SessionStart identified. A native hook notification is a separate turn. */
export class ClaudeTranscript {
  private offset = 0;
  private inode?: number;
  private lastAnswer?: { id: string; text: string };
  private humanTurns = new Map<string, { rows: Set<string>; promptId?: string }>();
  private reading?: Promise<boolean | undefined>;

  private watcher?: FSWatcher;
  /** Claude's own API error rows (a usage limit, a rejected login) since this reader began, not yet taken. */
  private agentErrors: Array<{ key: string; text: string }> = [];
  private readonly since = Date.now() - AGENT_ERROR_LOOKBACK_MS;

  constructor(readonly session: string, private root: string, private account: string, private path: string, private onChange?: () => void) {}

  close() {
    this.watcher?.close();
    this.watcher = undefined;
  }

  private watchFile(descriptor: string) {
    const changed = this.onChange;
    if (!changed) return;
    this.close();
    try {
      // Subscribe to the inode we actually validated. A replacement is discovered by the next sync.
      const watcher = watch(descriptor, { persistent: false }, changed);
      this.watcher = watcher;
      watcher.once('error', () => {
        if (this.watcher === watcher) this.close();
      });
    } catch { /* Periodic reconciliation also covers hosts without file notifications. */ }
  }

  sync(store: ManagerStore, id: string, publish: Publish, authorize: () => Promise<boolean>, current: () => boolean) {
    this.reading ??= this.read(row => this.projectLine(row, store, id, publish), authorize, current).finally(() => { this.reading = undefined; });
    return this.reading;
  }

  async flush(store: ManagerStore, id: string, publish: Publish, authorize: () => Promise<boolean>, current: () => boolean) {
    // A poll already reading an earlier file length might end before the native Stop row.
    await this.reading?.catch(() => {});
    return this.sync(store, id, publish, authorize, current);
  }

  /** The API error rows read since the last call: Claude writes one in place of a reply it could not get. */
  takeAgentErrors() {
    const errors = this.agentErrors;
    this.agentErrors = [];
    return errors;
  }

  projectedAnswer(text: string) {
    if (this.lastAnswer?.text === text) return this.lastAnswer.id;
  }

  async currentClientInput(current: () => boolean) {
    // Explicit acknowledgement is infrequent. Read the current native file independently
    // of the cockpit projection, including any Stop or hook input the poll has not seen yet.
    const reader = new ClaudeTranscript(this.session, this.root, this.account, this.path);
    let client: { id: string; text: string } | { ticket: string } | undefined;
    const complete = await reader.read(row => {
      if (row.type === 'system' && ['stop_hook_summary', 'turn_duration', 'compact_boundary'].includes(row.subtype ?? '')) client = undefined;
      if (row.type !== 'user') return;
      const content = row.message?.content;
      if (Array.isArray(content) && content.some(block => block.type === 'tool_result')) return;
      client = undefined;
      const text = textOf(content);
      if (!text || row.isMeta) return;
      if (row.origin?.kind === 'human') client = { id: `terminal:${this.session}:${row.uuid}`, text };
      if (row.origin?.kind === 'task-notification') {
        const ticket = /Cezar cockpit inbox ticket ([a-f0-9-]{36})\. Read and acknowledge this ticket/.exec(text)?.[1];
        if (ticket) client = { ticket };
      }
    }, async () => current(), current);
    if (complete && current()) return client;
  }

  private async read(emit: (row: Row) => void, authorize: () => Promise<boolean>, current: () => boolean) {
    if (basename(this.path) !== this.session + '.jsonl') return;
    const file = await open(this.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(error => {
      if (error.code !== 'ENOENT' && error.code !== 'ELOOP') throw error;
    });
    if (!file) return;
    try {
      const stat = await file.stat();
      if (!stat.isFile() || !stat.size) return;
      if (stat.ino === this.inode && stat.size === this.offset) return true;
      // Use the descriptor we opened, even if a pathname changed while awaiting the read.
      const descriptor = '/proc/self/fd/' + file.fd;
      const location = await realpath(descriptor);
      if (basename(location) !== this.session + '.jsonl' || dirname(dirname(location)) !== await realpath(join(this.account, 'projects'))) return;
      if (!await authorize() || !current()) return;
      if (!this.watcher || stat.ino !== this.inode) this.watchFile(descriptor);
      if (stat.ino !== this.inode || stat.size < this.offset) {
        this.offset = 0;
        this.humanTurns.clear();
        this.lastAnswer = undefined;
        this.inode = stat.ino;
      }
      let position = this.offset;
      let parts: Buffer[] = [];
      while (position < stat.size) {
        const buffer = Buffer.allocUnsafe(Math.min(64 * 1024, stat.size - position));
        const { bytesRead } = await file.read(buffer, 0, buffer.length, position);
        if (!bytesRead || !current()) return;
        const chunk = buffer.subarray(0, bytesRead);
        position += bytesRead;
        let start = 0;
        for (let end = chunk.indexOf(10); end >= 0; end = chunk.indexOf(10, start)) {
          const part = chunk.subarray(start, end);
          const line = parts.length ? Buffer.concat([...parts, part]) : part;
          const row = this.parseRow(line);
          if (row) emit(row);
          this.offset += line.length + 1;
          parts = [];
          start = end + 1;
        }
        if (start < chunk.length) parts.push(chunk.subarray(start));
      }
      // An incomplete last row stays at offset and is read again after its newline arrives.
      return this.offset === stat.size && stat.size === (await file.stat()).size;
    } finally { await file.close(); }
  }

  private parseRow(line: Buffer) {
    let parsed: unknown;
    try { parsed = JSON.parse(line.toString('utf8')); } catch { return; }
    const result = rowSchema.safeParse(parsed);
    if (!result.success) return;
    const row = result.data;
    if (row.sessionId !== this.session || row.cwd !== this.root || row.isSidechain) return;
    return row;
  }

  private projectLine(row: Row, store: ManagerStore, id: string, publish: Publish) {
    const content = row.message?.content;
    if (row.type === 'assistant' && row.isApiErrorMessage && Date.parse(row.timestamp) >= this.since) {
      const text = textOf(content);
      if (text) this.agentErrors.push({ key: row.uuid, text });
    }
    const human = row.type === 'user' && row.origin?.kind === 'human' && !row.isMeta;
    const toolResult = row.type === 'user' && Array.isArray(content) && content.some(b => b.type === 'tool_result');
    if ((row.type === 'user' && !toolResult) || row.type === 'assistant') this.lastAnswer = undefined;
    const turn = human ? { rows: new Set<string>(), promptId: row.promptId } : row.parentUuid && this.humanTurns.get(row.parentUuid);
    if (!turn) return;
    if (row.type === 'user' && !human && !toolResult) {
      if (!row.isMeta || !row.turnCompanion || row.rowSource !== 'local' || !row.promptId || row.promptId !== turn.promptId) return;
    }
    if (row.type === 'system' && (row.subtype === 'stop_hook_summary' || row.subtype === 'turn_duration')) {
      for (const uuid of turn.rows) this.humanTurns.delete(uuid);
      return;
    }
    turn.rows.add(row.uuid);
    this.humanTurns.set(row.uuid, turn);
    if (!human && (row.type !== 'assistant' || row.madeBy !== 'model')) return;
    const text = textOf(content);
    if (!text?.trim()) return;
    const key = 'terminal:' + this.session + ':' + row.uuid;
    if (!human) this.lastAnswer = { id: key, text };
    const displayed = human ? displayInput(text) : text;
    const saved = store.message(id, key);
    if (saved && !(saved.kind === 'user' && human && displayed !== text && saved.text === store.redactText(text))) return;
    const base = { id: key, text: displayed, at: row.timestamp, seq: saved?.seq ?? store.nextSeq(id) };
    publish(human ? { ...base, kind: 'user' } : { ...base, kind: 'assistant', turn: 'chat', streaming: false, commands: [] });
  }
}
