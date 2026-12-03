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
  const history = () => new ClaudeTranscript(session, root, account, file);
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
  const reader = history();
  await project(reader);
  const texts = () => store.messages(id).map((m: ManagerMessage) => 'text' in m && m.text);
  expect(texts()).toEqual(['What changed?']);
  await appendFile(file, bytes.subarray(split));
  await project(reader);
  await project(history());
  expect(texts()).toEqual(['What changed?', 'Café opened.']);

  const foreignDir = join(temp, 'foreign', 'projects', 'sales');
  await mkdir(foreignDir, { recursive: true });
  const foreign = join(foreignDir, session + '.jsonl');
  await writeFile(foreign, JSON.stringify({ ...human, uuid: randomUUID(), message: { content: 'Other account' } }) + '\n');
  await project(new ClaudeTranscript(session, root, account, foreign));
  await rm(file);
  await symlink(foreign, file);
  await project(reader);
  expect(texts()).toEqual(['What changed?', 'Café opened.']);
});
