import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { z } from 'zod';
import type { ManagerMessage } from '@open-mercato/cezar-contract';
import type { ManagerStore } from './store.ts';

const block = z.object({ type: z.string(), text: z.string().optional() });
const rowSchema = z.object({
  uuid: z.uuid(), parentUuid: z.uuid().nullish(), sessionId: z.uuid(), cwd: z.string(), type: z.string(), subtype: z.string().optional(),
  timestamp: z.iso.datetime({ offset: true }), isSidechain: z.boolean(), isMeta: z.boolean().optional(),
  origin: z.object({ kind: z.string() }).optional(), madeBy: z.string().optional(),
  message: z.object({ content: z.union([z.string(), z.array(block)]).optional() }).optional(),
});

type Publish = (message: ManagerMessage) => void;

/** Follow the main transcript that SessionStart identified. A native hook notification is a separate turn. */
export class ClaudeTranscript {
  private offset = 0;
  private inode?: number;
  private humanTurns = new Map<string, Set<string>>();
  private reading?: Promise<void>;

  constructor(readonly session: string, private root: string, private account: string, private path: string) {}

  sync(store: ManagerStore, id: string, publish: Publish, authorize: () => Promise<boolean>, current: () => boolean) {
    this.reading ??= this.read(store, id, publish, authorize, current).finally(() => { this.reading = undefined; });
    return this.reading;
  }

  async flush(store: ManagerStore, id: string, publish: Publish, authorize: () => Promise<boolean>, current: () => boolean) {
    // A poll already reading an earlier file length might end before the native Stop row.
    await this.reading?.catch(() => {});
    await this.sync(store, id, publish, authorize, current);
  }

  private async read(store: ManagerStore, id: string, publish: Publish, authorize: () => Promise<boolean>, current: () => boolean) {
    if (basename(this.path) !== this.session + '.jsonl') return;
    const file = await open(this.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(error => {
      if (error.code !== 'ENOENT' && error.code !== 'ELOOP') throw error;
    });
    if (!file) return;
    try {
      const stat = await file.stat();
      if (!stat.isFile() || !stat.size || (stat.ino === this.inode && stat.size === this.offset)) return;
      // Use the descriptor we opened, even if a pathname changed while awaiting the read.
      const location = await realpath('/proc/self/fd/' + file.fd);
      if (basename(location) !== this.session + '.jsonl' || dirname(dirname(location)) !== await realpath(join(this.account, 'projects'))) return;
      if (!await authorize() || !current()) return;
      if (stat.ino !== this.inode || stat.size < this.offset) {
        this.offset = 0;
        this.humanTurns.clear();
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
          this.projectLine(line, store, id, publish);
          this.offset += line.length + 1;
          parts = [];
          start = end + 1;
        }
        if (start < chunk.length) parts.push(chunk.subarray(start));
      }
      // An incomplete last row stays at offset and is read again after its newline arrives.
    } finally { await file.close(); }
  }

  private projectLine(line: Buffer, store: ManagerStore, id: string, publish: Publish) {
    let parsed: unknown;
    try { parsed = JSON.parse(line.toString('utf8')); } catch { return; }
    const result = rowSchema.safeParse(parsed);
    if (!result.success) return;
    const row = result.data;
    if (row.sessionId !== this.session || row.cwd !== this.root || row.isSidechain) return;
    const content = row.message?.content;
    const human = row.type === 'user' && row.origin?.kind === 'human' && !row.isMeta;
    const toolResult = row.type === 'user' && Array.isArray(content) && content.some(b => b.type === 'tool_result');
    if (row.type === 'user' && !human && !toolResult) return;
    const turn = human ? new Set<string>() : row.parentUuid && this.humanTurns.get(row.parentUuid);
    if (!turn) return;
    if (row.type === 'system' && (row.subtype === 'stop_hook_summary' || row.subtype === 'turn_duration')) {
      for (const uuid of turn) this.humanTurns.delete(uuid);
      return;
    }
    turn.add(row.uuid);
    this.humanTurns.set(row.uuid, turn);
    if (!human && (row.type !== 'assistant' || row.madeBy !== 'model')) return;
    const text = typeof content === 'string' ? content : content?.filter(b => b.type === 'text').map(b => b.text).join('\n');
    if (!text?.trim()) return;
    const key = 'terminal:' + this.session + ':' + row.uuid;
    if (store.message(id, key)) return;
    const base = { id: key, text, at: row.timestamp, seq: store.nextSeq(id) };
    publish(human ? { ...base, kind: 'user' } : { ...base, kind: 'assistant', turn: 'chat', streaming: false, commands: [] });
  }
}
