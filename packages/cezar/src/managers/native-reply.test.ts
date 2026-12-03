import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ManagerMessage } from '@open-mercato/cezar-contract';
import { afterEach, expect, it, vi } from 'vitest';
import { nativeMessageUnchanged, nativeReply } from './native-reply.ts';
import { ManagerStore } from './store.ts';

const home = mkdtempSync(join(tmpdir(), 'cez-native-reply-'));
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

it('turns a previously raw native question into one actionable card and retains its answer on replay', () => {
  vi.stubEnv('CEZ_HOME', home);
  const store = new ManagerStore();
  const ask = { questions: [{ header: 'Supplier', question: 'Which supplier?', options: [{ label: 'Pine' }, { label: 'Cedar' }] }] };
  const raw: Extract<ManagerMessage, { kind: 'assistant' }> = {
    kind: 'assistant', id: 'terminal:thread:item', seq: 1, at: new Date().toISOString(),
    text: 'Please decide.\nCEZ:ASK ' + JSON.stringify(ask), turn: 'chat', streaming: false, commands: [],
  };
  store.persistMessage('sales', raw);
  expect(nativeMessageUnchanged(store.message('sales', raw.id), raw.text)).toBe(false);
  const first = nativeReply(store, 'sales', raw)!;
  expect(first).toMatchObject({ firstAttention: true, message: { id: raw.id, text: 'Please decide.', ask } });
  store.persistMessage('sales', { ...first.message, askAnswer: 'Supplier: Pine' });
  const reopened = new ManagerStore();
  expect(nativeMessageUnchanged(reopened.message('sales', raw.id), raw.text)).toBe(true);
  expect(nativeReply(reopened, 'sales', raw)).toBeUndefined();
  expect(reopened.messages('sales')).toHaveLength(1);
  const revised = nativeReply(reopened, 'sales', { ...raw, text: raw.text.replace('Please decide.', 'Choose one.') });
  expect(revised).toMatchObject({ firstAttention: false, message: { text: 'Choose one.', askAnswer: 'Supplier: Pine' } });
  const plain = '  Indented native output\n';
  expect(nativeReply(reopened, 'sales', { ...raw, id: 'another', text: plain })?.message.text).toBe(plain);
});
