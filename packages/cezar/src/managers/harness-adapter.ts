// Turns each agent's hook payload into one turn key and maps a check decision back to that agent's hook reply.
// Exit-2 blocking and the Claude stop_hook_active trap follow Firstmate's turn-end guard (commit 23e5584714e6765cc223a1740d385d0e85f8ad8e, MIT).
import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import type { CheckDecision } from './escalation-check.ts';

export type HarnessId = 'codex' | 'claude' | 'opencode';
export interface HookReply { exitCode: number; stdout?: string; stderr?: string }
export interface TurnEnd { turnKey: string; lastMessage?: string; continued?: boolean }
export interface HarnessHookAdapter {
  readonly harness: HarnessId;
  questionTurnKey(payload: unknown): string | undefined;
  turnEnd(payload: unknown): TurnEnd | undefined;
  reply(decision: CheckDecision): HookReply;
}

const CHUNK_BYTES = 64 * 1024;
// A prompt further back than this is not worth a slow hook; no key means the caller allows.
const SCAN_LIMIT_BYTES = 32 * 1024 * 1024;

const fields = (payload: unknown): Record<string, unknown> =>
  payload !== null && typeof payload === 'object' && !Array.isArray(payload) ? payload as Record<string, unknown> : {};
const text = (value: unknown) => typeof value === 'string' && value !== '' ? value : undefined;
const pair = (a: unknown, b: unknown) => { const x = text(a); const y = text(b); return x && y ? `${x}:${y}` : undefined; };

const blockingReply = (decision: CheckDecision): HookReply => decision.allow ? { exitCode: 0 } : { exitCode: 2, stderr: decision.reason };

const codex: HarnessHookAdapter = {
  harness: 'codex',
  questionTurnKey: (payload) => pair(fields(payload).session_id, fields(payload).turn_id),
  turnEnd(payload) {
    const p = fields(payload);
    const turnKey = pair(p.session_id, p.turn_id);
    if (!turnKey) return undefined;
    const lastMessage = text(p.last_assistant_message);
    const continued = typeof p.stop_hook_active === 'boolean' ? p.stop_hook_active : undefined;
    return { turnKey, ...(lastMessage === undefined ? {} : { lastMessage }), ...(continued === undefined ? {} : { continued }) };
  },
  reply: blockingReply,
};

function claudeTurnKey(payload: unknown): string | undefined {
  const p = fields(payload);
  const session = text(p.session_id);
  const transcript = text(p.transcript_path);
  const prompt = session && transcript ? latestPromptUuid(transcript) : undefined;
  return prompt ? `${session}:${prompt}` : undefined;
}

// Claude sets stop_hook_active after every asyncRewake, so it never reports `continued`; the turn key bounds it instead.
const claude: HarnessHookAdapter = {
  harness: 'claude',
  questionTurnKey: claudeTurnKey,
  turnEnd(payload) {
    const turnKey = claudeTurnKey(payload);
    if (!turnKey) return undefined;
    const lastMessage = text(fields(payload).last_assistant_message);
    return lastMessage === undefined ? { turnKey } : { turnKey, lastMessage };
  },
  reply: blockingReply,
};

// The OpenCode plugin sends { sessionID, messageID, lastMessage? }. It cannot block by exit code, so a reason on stdout is the push back.
const opencode: HarnessHookAdapter = {
  harness: 'opencode',
  questionTurnKey: (payload) => pair(fields(payload).sessionID, fields(payload).messageID),
  turnEnd(payload) {
    const p = fields(payload);
    const turnKey = pair(p.sessionID, p.messageID);
    if (!turnKey) return undefined;
    const lastMessage = text(p.lastMessage);
    return lastMessage === undefined ? { turnKey } : { turnKey, lastMessage };
  },
  reply: (decision) => decision.allow ? { exitCode: 0 } : { exitCode: 0, stdout: decision.reason },
};

const adapters: Record<HarnessId, HarnessHookAdapter> = { codex, claude, opencode };

export function hookAdapter(harness: HarnessId): HarnessHookAdapter {
  return adapters[harness];
}

/**
 * A turn starts at a visible user prompt. Tool results share the `user` type but not the turn, and hidden
 * (`isMeta`) entries such as a blocked stop's feedback must not start one, or each push back would earn another.
 */
function promptUuid(line: string): string | undefined {
  if (!line.includes('"user"')) return undefined;
  let entry: Record<string, unknown>;
  try {
    entry = fields(JSON.parse(line));
  } catch {
    return undefined;
  }
  if (entry.type !== 'user' || entry.isMeta === true || entry.isSidechain === true || 'toolUseResult' in entry) return undefined;
  // A compaction summary can land between a pushed-back stop and the next one; it must not start a turn.
  if (entry.isCompactSummary === true || entry.isVisibleInTranscriptOnly === true) return undefined;
  const content = fields(entry.message).content;
  const visible = typeof content === 'string'
    ? !content.startsWith('Stop hook feedback:')
    : Array.isArray(content) && content.some((block) => fields(block).type !== 'tool_result');
  return visible ? text(entry.uuid) : undefined;
}

/** Reads the JSONL transcript backwards in chunks, so a long session costs only its tail. @internal */
export function latestPromptUuid(path: string): string | undefined {
  let fd: number;
  try {
    fd = openSync(path, 'r');
  } catch {
    return undefined;
  }
  try {
    let end = fstatSync(fd).size;
    const floor = Math.max(0, end - SCAN_LIMIT_BYTES);
    let carry = Buffer.alloc(0);
    while (end > floor) {
      const start = Math.max(floor, end - CHUNK_BYTES);
      const chunk = Buffer.alloc(end - start);
      readSync(fd, chunk, 0, chunk.length, start);
      const data = Buffer.concat([chunk, carry]);
      end = start;
      // Bytes before the first newline may continue in the previous chunk; keep them for the next read.
      const cut = start > floor ? data.indexOf(10) : -1;
      if (start > floor && cut === -1) { carry = data; continue; }
      const lines = data.subarray(cut + 1).toString('utf8').split('\n');
      for (let i = lines.length - 1; i >= 0; i--) {
        const uuid = promptUuid(lines[i]!);
        if (uuid) return uuid;
      }
      carry = cut === -1 ? Buffer.alloc(0) : data.subarray(0, cut);
    }
    return undefined;
  } catch {
    return undefined;
  } finally {
    closeSync(fd);
  }
}
