import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { hookAdapter } from './harness-adapter.ts';

let temp: string;
beforeEach(() => { temp = mkdtempSync(join(tmpdir(), 'cez-harness-adapter-')); });
afterEach(() => { rmSync(temp, { recursive: true, force: true }); });

const line = (entry: object) => JSON.stringify(entry) + '\n';
const prompt = (uuid: string, content: unknown, extra: object = {}) => line({ type: 'user', uuid, isSidechain: false, message: { role: 'user', content }, ...extra });
const assistant = (uuid: string) => line({ type: 'assistant', uuid, message: { role: 'assistant', content: [{ type: 'text', text: 'Working.' }] } });
const toolResult = (uuid: string) => line({ type: 'user', uuid, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] }, toolUseResult: { stdout: 'ok' } });

it('codex and claude deny with exit 2 and the reason on stderr; allow is exit 0 with no output', () => {
  for (const harness of ['codex', 'claude'] as const) {
    const adapter = hookAdapter(harness);
    expect(adapter.harness).toBe(harness);
    expect(adapter.reply({ allow: false, reason: 'Resolve it yourself.' })).toEqual({ exitCode: 2, stderr: 'Resolve it yourself.' });
    expect(adapter.reply({ allow: true })).toEqual({ exitCode: 0 });
  }
  // OpenCode cannot block on an exit code, so its plugin reads the reason from stdout.
  expect(hookAdapter('opencode').reply({ allow: false, reason: 'Resolve it yourself.' })).toEqual({ exitCode: 0, stdout: 'Resolve it yourself.' });
  expect(hookAdapter('opencode').reply({ allow: true })).toEqual({ exitCode: 0 });
});

it('a payload missing session fields gives undefined', () => {
  const transcript = join(temp, 't.jsonl');
  writeFileSync(transcript, prompt('u1', 'Build the report.'));
  for (const payload of [undefined, null, 'text', [], {}, { turn_id: 't' }, { session_id: 's' }, { session_id: 7, turn_id: 't' }]) {
    expect(hookAdapter('codex').questionTurnKey(payload)).toBeUndefined();
    expect(hookAdapter('codex').turnEnd(payload)).toBeUndefined();
  }
  for (const payload of [{}, { session_id: 's' }, { transcript_path: transcript }, { session_id: 's', transcript_path: join(temp, 'missing.jsonl') }]) {
    expect(hookAdapter('claude').questionTurnKey(payload)).toBeUndefined();
    expect(hookAdapter('claude').turnEnd(payload)).toBeUndefined();
  }
  for (const payload of [{}, { sessionID: 's' }, { messageID: 'm' }]) {
    expect(hookAdapter('opencode').questionTurnKey(payload)).toBeUndefined();
    expect(hookAdapter('opencode').turnEnd(payload)).toBeUndefined();
  }
});

it('reads each harness turn key and final message', () => {
  expect(hookAdapter('codex').questionTurnKey({ session_id: 's1', turn_id: 't1' })).toBe('s1:t1');
  expect(hookAdapter('codex').turnEnd({ session_id: 's1', turn_id: 't1', stop_hook_active: true, last_assistant_message: 'Done.' }))
    .toEqual({ turnKey: 's1:t1', lastMessage: 'Done.', continued: true });
  expect(hookAdapter('codex').turnEnd({ session_id: 's1', turn_id: 't1' })).toEqual({ turnKey: 's1:t1' });
  expect(hookAdapter('opencode').questionTurnKey({ sessionID: 'ses', messageID: 'msg' })).toBe('ses:msg');
  expect(hookAdapter('opencode').turnEnd({ sessionID: 'ses', messageID: 'msg', lastMessage: 'Done.' })).toEqual({ turnKey: 'ses:msg', lastMessage: 'Done.' });
});

it('two Claude stops after an asyncRewake share one turn key', () => {
  const transcript = join(temp, 'session.jsonl');
  const payload = { session_id: 'sess', transcript_path: transcript, stop_hook_active: true, last_assistant_message: 'Which option do you want?' };
  const claude = hookAdapter('claude');
  writeFileSync(transcript, prompt('u1', 'Build the report.', { origin: { kind: 'human' } }) + assistant('a1') + toolResult('r1') + assistant('a2'));
  const first = claude.turnEnd(payload);
  // Claude sets stop_hook_active after every asyncRewake, so it never reports a continuation.
  expect(first).toEqual({ turnKey: 'sess:u1', lastMessage: 'Which option do you want?' });
  expect(claude.questionTurnKey(payload)).toBe('sess:u1');

  // The cockpit's asyncRewake delivers the client's message as a new prompt: a new turn.
  appendFileSync(transcript, prompt('u2', '<task-notification>\n<summary>Stop hook feedback</summary>\n</task-notification>', { origin: { kind: 'task-notification' } }) + assistant('a3'));
  const rewoken = claude.turnEnd(payload)?.turnKey;
  expect(rewoken).toBe('sess:u2');

  // A blocked stop's feedback is a hidden entry, and a half-written line is skipped: both stops stay one turn.
  appendFileSync(transcript, prompt('m1', 'Stop hook feedback:\nResolve it yourself.', { isMeta: true }) + toolResult('r2') + assistant('a4') + '{"type":"user","uuid":"u3","mess');
  expect(claude.turnEnd(payload)?.turnKey).toBe(rewoken);
});

it('a Claude compaction summary inside a turn keeps the turn key', () => {
  const transcript = join(temp, 'compacted.jsonl');
  const payload = { session_id: 'sess', transcript_path: transcript };
  writeFileSync(transcript, prompt('u1', 'Deploy the report.') + assistant('a1') + prompt('m1', 'Stop hook feedback:\nResolve it yourself.', { isMeta: true }));
  // Claude 2.1.337 writes this entry, not isMeta, when it compacts in the middle of a turn.
  appendFileSync(transcript, prompt('c1', 'This session is being continued from a previous conversation that ran out of context.',
    { isCompactSummary: true, isVisibleInTranscriptOnly: true }) + assistant('a2'));
  expect(hookAdapter('claude').turnEnd(payload)?.turnKey).toBe('sess:u1');
  appendFileSync(transcript, prompt('v1', 'Shown in the transcript only.', { isVisibleInTranscriptOnly: true }));
  expect(hookAdapter('claude').questionTurnKey(payload)).toBe('sess:u1');
});

it('finds the Claude prompt in a transcript larger than one read', () => {
  const transcript = join(temp, 'large.jsonl');
  writeFileSync(transcript, prompt('u1', [{ type: 'text', text: 'Build the report.' }]));
  const big = assistant('big').replace('Working.', 'x'.repeat(300_000));
  for (let i = 0; i < 5; i++) appendFileSync(transcript, big + toolResult(`r${i}`));
  expect(hookAdapter('claude').questionTurnKey({ session_id: 's', transcript_path: transcript })).toBe('s:u1');
});
