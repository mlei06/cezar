import { randomUUID } from 'node:crypto';
import { appendFile, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import type { ManagerMessage } from '@open-mercato/cezar-contract';
import { ClaudeTranscript } from './claude-transcript.ts';
import { ManagerStore } from './store.ts';

let temp: string;
afterEach(async () => { vi.unstubAllEnvs(); if (temp) await rm(temp, { recursive: true, force: true }); });

it('replays submitted human turns once and keeps hook, tool, and other project content out of chat', async () => {
  temp = await mkdtemp(join(tmpdir(), 'cez-native-history-'));
  vi.stubEnv('CEZ_HOME', join(temp, 'cockpit'));
  const store = new ManagerStore();
  const session = randomUUID();
  const id = randomUUID();
  const root = join(temp, 'sales');
  const account = join(temp, 'account');
  const directory = join(account, 'projects', 'sales');
  await mkdir(directory, { recursive: true });
  const file = join(directory, session + '.jsonl');
  const history = (onChange?: () => void) => new ClaudeTranscript(session, root, account, file, onChange);
  const project = (reader: ClaudeTranscript) => reader.sync(store, id, m => { store.persistMessage(id, m); }, async () => true, () => true);
  const make = (type: string, content: unknown, parentUuid: string | null, extra: Record<string, unknown> = {}) => ({
    type, uuid: randomUUID(), timestamp: new Date().toISOString(), sessionId: session, cwd: root, isSidechain: false,
    parentUuid, message: { content }, ...extra,
  });
  const human = make('user', 'What changed?', null, { origin: { kind: 'human' } });
  const notification = make('user', 'Internal ticket', human.uuid, { origin: { kind: 'task-notification' } });
  const hidden = make('assistant', 'Hook answer', notification.uuid, { madeBy: 'model' });
  const tool = make('assistant', [{ type: 'tool_use' }], human.uuid, { madeBy: 'model' });
  const receipt = make('user', [{ type: 'tool_result', content: 'Private output' }], tool.uuid);
  const answer = make('assistant', [{ type: 'thinking', text: 'Private reasoning' }, { type: 'text', text: 'Café opened.' }], receipt.uuid, { madeBy: 'model' });
  const differentProject = { ...human, uuid: randomUUID(), cwd: temp };
  const worker = { ...human, uuid: randomUUID(), isSidechain: true };
  const prefix = [human, notification, hidden, tool, receipt, differentProject, worker].map(r => JSON.stringify(r) + '\n').join('');
  const bytes = Buffer.from(JSON.stringify(answer) + '\n');
  const split = bytes.indexOf(Buffer.from('é')) + 1;
  await writeFile(file, Buffer.concat([Buffer.from(prefix), bytes.subarray(0, split)]));
  const changed = vi.fn();
  const reader = history(changed);
  await project(reader);
  const texts = () => store.messages(id).map((m: ManagerMessage) => 'text' in m && m.text);
  expect(texts()).toEqual(['What changed?']);
  await appendFile(file, bytes.subarray(split));
  await vi.waitFor(() => expect(changed).toHaveBeenCalled());
  await project(reader);
  await project(history());
  expect(texts()).toEqual(['What changed?', 'Café opened.']);

  const explicit = make('user', 'Mark note sales as read', answer.uuid, { origin: { kind: 'human' } });
  const input = () => reader.currentClientInput(() => true);
  await appendFile(file, JSON.stringify(explicit) + '\n');
  expect(await input()).toEqual({ id: `terminal:${session}:${explicit.uuid}`, text: explicit.message.content });
  const partial = JSON.stringify(make('user', 'Internal task', explicit.uuid, { origin: { kind: 'task-notification' } }));
  await appendFile(file, partial);
  expect(await input()).toBeUndefined();
  await appendFile(file, '\n');
  expect(await input()).toBeUndefined();
  const ticket = randomUUID();
  const notice = make('user', 'Cezar cockpit inbox ticket ' + ticket + '. Read and acknowledge this ticket',
    explicit.uuid, { origin: { kind: 'task-notification' } });
  await appendFile(file, [notice, receipt].map(row => JSON.stringify(row) + '\n').join(''));
  expect(await input()).toEqual({ ticket });
  await appendFile(file, JSON.stringify(make('system', '', notice.uuid, { subtype: 'stop_hook_summary' })) + '\n');
  expect(await input()).toBeUndefined();

  const command = '<command-message>supplier-brief</command-message>\n<command-name>/supplier-brief</command-name>\n<command-args>Read the sales brief</command-args>';
  const promptId = randomUUID();
  const skill = make('user', command, null, { origin: { kind: 'human' }, promptId });
  const companion = make('user', 'Private skill instructions', skill.uuid, { isMeta: true, turnCompanion: true, rowSource: 'local', promptId });
  const foreignPrompt = { ...companion, uuid: randomUUID(), promptId: randomUUID() };
  const attachment = make('attachment', '', companion.uuid);
  const skillAnswer = make('assistant', 'Please supply the region.', attachment.uuid, { madeBy: 'model' });
  const unrelatedAnswer = { ...skillAnswer, uuid: randomUUID(), parentUuid: foreignPrompt.uuid };
  await project(history());
  const old = store.persistMessage(id, { id: `terminal:${session}:${skill.uuid}`, seq: store.nextSeq(id), at: skill.timestamp, kind: 'user', text: command });
  await appendFile(file, [skill, companion, foreignPrompt, attachment, skillAnswer, unrelatedAnswer].map(row => JSON.stringify(row) + '\n').join(''));
  await project(history());
  await project(history());
  expect(store.message(id, old.id)).toMatchObject({ seq: old.seq, text: '/supplier-brief Read the sales brief' });
  expect(texts().slice(-2)).toEqual(['/supplier-brief Read the sales brief', 'Please supply the region.']);
  await appendFile(file, JSON.stringify(skillAnswer) + '\n');
  await project(reader);
  expect(reader.projectedAnswer('Please supply the region.')).toBe(`terminal:${session}:${skillAnswer.uuid}`);
  await appendFile(file, JSON.stringify(notification) + '\n');
  await project(reader);
  expect(reader.projectedAnswer('Please supply the region.')).toBeUndefined();

  const foreignDir = join(temp, 'foreign', 'projects', 'sales');
  await mkdir(foreignDir, { recursive: true });
  const foreign = join(foreignDir, session + '.jsonl');
  await writeFile(foreign, JSON.stringify({ ...human, uuid: randomUUID(), message: { content: 'Other account' } }) + '\n');
  await project(new ClaudeTranscript(session, root, account, foreign));
  await rm(file);
  await symlink(foreign, file);
  await project(reader);
  expect(texts().slice(-2)).toEqual(['/supplier-brief Read the sales brief', 'Please supply the region.']);
  reader.close();
});

it('hands over Claude\'s own API error rows once, and only recent ones, never a model reply about limits', async () => {
  temp = await mkdtemp(join(tmpdir(), 'cez-native-errors-'));
  vi.stubEnv('CEZ_HOME', join(temp, 'cockpit'));
  const store = new ManagerStore();
  const session = randomUUID();
  const root = join(temp, 'sales');
  const account = join(temp, 'account');
  await mkdir(join(account, 'projects', 'sales'), { recursive: true });
  const file = join(account, 'projects', 'sales', session + '.jsonl');
  const row = (text: string, extra: Record<string, unknown>, at = new Date()) => ({ type: 'assistant', uuid: randomUUID(), timestamp: at.toISOString(),
    sessionId: session, cwd: root, isSidechain: false, parentUuid: null, message: { content: [{ type: 'text', text }] }, ...extra });
  const limit = row("You've hit your 5-hour limit · resets 8pm (America/New_York)", { isApiErrorMessage: true, error: 'rate_limit' });
  const old = row("You've hit your 5-hour limit · resets 3pm (America/New_York)", { isApiErrorMessage: true }, new Date(Date.now() - 3 * 60 * 60_000));
  const reply = row('The usage limit of the worker resets at 8pm.', { madeBy: 'model' });
  await writeFile(file, [old, reply, limit].map(r => JSON.stringify(r) + '\n').join(''));
  const reader = new ClaudeTranscript(session, root, account, file);
  await reader.sync(store, randomUUID(), () => {}, async () => true, () => true);
  expect(reader.takeAgentErrors()).toEqual([{ key: limit.uuid, text: limit.message.content[0]!.text }]);
  expect(reader.takeAgentErrors()).toEqual([]);
});
