import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { type ManagerMessage } from '@open-mercato/cezar-contract';
import { withLifecycleFileLock } from '../worktree-lifecycle/store.ts';
import { SecretStore } from '../workspace/secrets.ts';
import { nativeReply } from './native-reply.ts';
import { ProjectManagerRecords } from './records.ts';
import { ManagerStore } from './store.ts';
import { syncTerminalDelivery } from './terminal-delivery.ts';
import { liveTerminalOwner, takeManagerLease, terminalOwner } from './terminal-owner.ts';

type Input = Extract<ManagerMessage, { kind: 'user' }>;

export async function rollbackTerminal(
  id: string, root: string, removeHook: () => Promise<unknown>,
) {
  const store = new ManagerStore();
  const dir = store.dir(id);
  const paused = () => {
    if (!store.get(id)?.inactive) throw new Error('Pause this manager before rolling it back.');
  };
  paused();
  if (liveTerminalOwner(dir)) throw new Error('Exit the manager terminal before rolling it back.');
  let lostLease = false;
  const release = takeManagerLease(dir, () => { lostLease = true; });
  try {
    const owner = terminalOwner(dir);
    const pending = () => store.messages(id).filter((message): message is Input =>
      message.kind === 'user' && !!message.terminalDelivery && message.terminalDelivery.status !== 'delivered');
    const hasNativeReceipt = () => pending().some(message => message.terminalDelivery!.status !== 'queued')
      || (store.state(id).terminalWake?.status ?? 'queued') !== 'queued';
    if (owner && (owner.activeTurnId || hasNativeReceipt())) {
      await syncTerminalDelivery(store, id, message => {
        const prepared = message.kind === 'assistant' ? nativeReply(store, id, message)?.message : message;
        if (prepared) store.persistMessage(id, prepared);
      }, async () => {
        const { values } = await new SecretStore().resolve({ projectId: owner.projectId, root }, 'agents', undefined, { requireReadableProject: true });
        store.addSecretValues(Object.values(values));
      }, () => false, Date.now, { generation: owner.generation, rollback: true });
    }
    if (hasNativeReceipt()) throw new Error('A native submission still needs its receipt or completed turn. Resume the terminal to reconcile it before rollback.');
    const stagedJob = store.state(id).terminalWake?.job;
    if (stagedJob && store.get(id)?.jobs.some(job => job.id === stagedJob.id && job.enabled)) {
      throw new Error('A scheduled job is waiting in the terminal queue. Resume the manager to finish it, or disable the job before rollback.');
    }
    await new ProjectManagerRecords(join(root, '.ai', 'cezar')).prepareRollback();
    await removeHook();
    await withLifecycleFileLock(join(dir, 'terminal', 'delivery.lock'), async () => {
      paused();
      if (lostLease) throw new Error('Manager ownership changed during rollback.');
      const messages = pending();
      // Write the previous engine's own replay record before retiring native inputs. A retry
      // after either write merges by original message ID while both consumers are paused.
      store.updateState(id, state => {
        const saved = state.resume?.chat;
        const fresh = messages.filter(message => !saved?.messageIds.includes(message.id));
        if (!fresh.length) return { ...state, terminalWake: undefined };
        const chat = {
          text: [saved?.text, ...fresh.map(message => message.text)].filter(Boolean).join('\n\n'),
          paths: [...(saved?.paths ?? []), ...fresh.flatMap(message =>
            (message.attachments ?? []).map(file => join(store.attachmentsDir(id), file.file)))],
          messageIds: [...(saved?.messageIds ?? []), ...fresh.map(message => message.id)],
        };
        return { ...state, terminalWake: undefined,
          resume: { at: new Date().toISOString(), messageIds: [], ...state.resume, chat } };
      });
      for (const { terminalDelivery: _delivery, ...message } of messages) store.persistMessage(id, message);
      // Keep the generation files and transcript references for inspection after the switch.
      rmSync(join(dir, 'terminal', 'current.json'), { force: true });
    });
  } finally { release(); }
}
