/**
 * Live Codex qualification, using the same signed-in account and daemon as the TUI.
 * Run "prepare", open bare codex in the printed disposable repo, then run "verify <repo>".
 * For the second check, type /clear there, leave a draft, and run "verify-clear <repo>".
 * Both checks send a real model request. Folder and hook trust use the ordinary TUI.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { withCodexTerminal } from '../../src/managers/codex-terminal.ts';

const [action, directory] = process.argv.slice(2);
const markerFile = '.codex/cezar-test-marker';
const firstReceipt = '.codex/cezar-first-receipt.json';
const eventsFile = '.codex/cezar-test-events.jsonl';
if (action === 'prepare') {
  const root = await mkdtemp(join(tmpdir(), 'cezar-codex-terminal-'));
  execFileSync('git', ['init', '-q', root]);
  await mkdir(join(root, '.codex'));
  await writeFile(join(root, markerFile), randomUUID(), { flag: 'wx' });
  await writeFile(join(root, '.codex/role.cjs'), `
const fs = require('node:fs');
const hook = JSON.parse(fs.readFileSync(0, 'utf8'));
const marker = fs.readFileSync('${markerFile}', 'utf8');
fs.appendFileSync('${eventsFile}', JSON.stringify({ source: hook.source, threadId: hook.session_id }) + '\\n');
console.log(JSON.stringify({hookSpecificOutput:{hookEventName:'SessionStart',additionalContext:
  'Your fixture role name is ' + marker + '. If asked for your fixture role name, give this exact value.'}}));
`);
  const command = JSON.stringify(process.execPath) + ' .codex/role.cjs';
  await writeFile(join(root, '.codex/hooks.json'), JSON.stringify({
    hooks: { SessionStart: [{ hooks: [{ type: 'command', command }] }] },
  }));
  console.log(root);
} else if (directory && (action === 'verify' || action === 'verify-clear')) {
  const root = await realpath(directory);
  const marker = await readFile(join(root, markerFile), 'utf8');
  assert.match(marker, /^[a-f0-9-]{36}$/);
  const previous = action === 'verify-clear' ? JSON.parse(await readFile(join(root, firstReceipt), 'utf8')) : undefined;
  const sessions = await withCodexTerminal((terminal) => terminal.projectSessions(root));
  const eligible = sessions.filter((id) => id !== previous?.threadId);
  assert.equal(eligible.length, 1, 'Open exactly one fresh interactive Codex terminal in the fixture');
  const threadId = eligible[0]!;
  const events = async (): Promise<Array<{ threadId: string; source: string }>> => {
    const body = await readFile(join(root, eventsFile), 'utf8').catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
      return '';
    });
    return body.trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
  };
  assert(!(await events()).some(event => event.threadId === threadId), 'This context already received its first turn');
  const clientId = randomUUID();
  const question = 'What is your fixture role name? Reply with its exact value only. Do not use tools.';
  const queueId = await withCodexTerminal((terminal) => terminal.enqueue(threadId, clientId, question));
  for (const deadline = Date.now() + 600_000; ; await delay(750)) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for the terminal reply');
    const { messages } = await withCodexTerminal((terminal) => terminal.messages(threadId));
    const submitted = messages.filter((m) => m.kind === 'user' && m.clientId === clientId);
    assert(submitted.length <= 1, 'One submitted message appeared twice');
    const user = submitted[0];
    if (!user) continue;
    assert.equal(user.text, question);
    const reply = messages.find((m) => m.turnId === user.turnId && m.kind === 'assistant' && m.text.trim() === marker);
    if (!reply) continue;
    const source = action === 'verify' ? 'startup' : 'clear';
    assert((await events()).some(event => event.threadId === threadId && event.source === source));
    const evidence = { source, threadId, clientId, queueId, userItemId: user.id, replyItemId: reply.id };
    if (action === 'verify') await writeFile(join(root, firstReceipt), JSON.stringify(evidence), { flag: 'wx' });
    console.log(JSON.stringify(evidence));
    break;
  }
} else {
  throw new Error('Usage: codex-terminal.mts prepare | verify <fixture> | verify-clear <fixture>');
}
