import { nativeMessageUnchanged } from './native-reply.ts';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { managerAccessOf, type Manager, type ManagerMessage } from '@open-mercato/cezar-contract';
import { agentModelsLocked } from '../core/agent-model-policy.ts';
import { assertReasoningEffortSupported } from '../core/agent-runner.ts';
import { atomicWriteJsonSync } from '../workspace/config.ts';
import { OpenCodeForegroundError, openCodeInputId, prepareOpenCodeTerminal, type OpenCodeTerminal } from './opencode-terminal.ts';
import { terminalOptOutFile, terminalRole, writeTerminalTool, type terminalProject } from './terminal-cli.ts';
import { takeManagerLease } from './terminal-owner.ts';
import { finishTerminalWake, obsoleteCredentialWake, recordTerminalJobStart, terminalWakeEnabled } from './terminal-wake.ts';
import type { ManagerStore } from './store.ts';

const savedScreen = z.object({ generation: z.string().uuid(), projectId: z.string(), root: z.string(), profile: z.string().optional(), sessionId: z.string() });
type Screen = Pick<z.infer<typeof savedScreen>, 'projectId' | 'root' | 'profile'> & {
  generation: string; terminal: OpenCodeTerminal; close(): Promise<void>;
};

export class OpenCodeScreens {
  private readonly screens = new Map<string, Screen>();

  get(manager: Manager | undefined) {
    if (!manager || manager.inactive || !manager.autonomous || (manager.runner && manager.runner !== 'opencode')
      || manager.projects === 'all' || manager.projects.length !== 1) return;
    const screen = this.screens.get(manager.id);
    if (screen && manager.projects[0] === screen.projectId && managerAccessOf(manager, screen.projectId) === 'write'
      && manager.agentProfile === screen.profile) return screen;
  }

  registered(manager: Manager, dir: string, includeInactive = false) {
    const live = this.get(manager);
    if (live) return { generation: live.generation, sessionId: live.terminal.sessionId };
    if ((manager.inactive && !includeInactive) || !manager.autonomous || manager.projects === 'all' || manager.projects.length !== 1
      || (manager.runner && manager.runner !== 'opencode')) return;
    try {
      const saved = savedScreen.parse(JSON.parse(readFileSync(join(dir, 'terminal/opencode-managed.json'), 'utf8')));
      if (manager.projects[0] === saved.projectId && managerAccessOf(manager, saved.projectId) === 'write'
        && manager.agentProfile === saved.profile && !existsSync(terminalOptOutFile(saved.root))) return saved;
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
    }
  }

  pendingSession(manager: Manager, store: ManagerStore) {
    const saved = this.registered(manager, store.dir(manager.id));
    if (!saved || !('root' in saved)) return;
    const wake = store.state(manager.id).terminalWake;
    if (wake?.threadId === saved.sessionId && wake.status !== 'uncertain' && terminalWakeEnabled(manager, wake)) return saved;
    return store.messages(manager.id).some(m => m.kind === 'user' && m.terminalDelivery?.threadId === saved.sessionId
      && m.terminalDelivery.status !== 'delivered' && m.terminalDelivery.status !== 'uncertain') ? saved : undefined;
  }

  async dispose() {
    await Promise.all([...this.screens.values()].map(screen => screen.close()));
  }

  async open(project: NonNullable<Awaited<ReturnType<typeof terminalProject>>>, env: Record<string, string>, onLost: () => void, expectedSession?: string) {
    const generation = randomUUID();
    const { root, manager } = project;
    const projectId = project.project.id;
    const profile = manager.agentProfile;
    const locked = agentModelsLocked(root);
    assertReasoningEffortSupported('opencode', locked ? undefined : manager.effort);
    const dir = join(project.dir, 'terminal');
    const file = join(dir, 'opencode-managed.json');
    let closed = false;
    let terminal: OpenCodeTerminal | undefined;
    let tool: string | undefined;
    const release = takeManagerLease(project.dir, () => { onLost(); void close(); });
    const close = async () => {
      if (closed) return;
      closed = true;
      if (this.screens.get(manager.id)?.generation === generation) this.screens.delete(manager.id);
      try {
        await terminal?.close();
        if (tool) await rm(tool, { force: true });
      } finally {
        try { release(); } catch { /* A compromised lease already belongs to its successor. */ }
      }
    };
    try {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      let resume: string | undefined;
      try {
        const prior = savedScreen.parse(JSON.parse(await readFile(file, 'utf8')));
        if (prior.root === root && prior.projectId === projectId && prior.profile === profile) resume = prior.sessionId;
      } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
      }
      if (expectedSession && resume !== expectedSession) throw new Error('The saved OpenCode manager session changed before recovery.');
      tool = await writeTerminalTool(project, generation);
      terminal = await prepareOpenCodeTerminal({ cwd: root, role: terminalRole(project, tool), title: manager.name,
        env: { ...env, CEZ_MANAGER_ID: '', CEZ_PROJECT_ID: '', CEZ_TASK_ID: '', CEZ_RUN_ID: '', CODEX_THREAD_ID: '',
          CLAUDECODE: '', OPENCODE_SESSION_ID: '' }, resume, model: locked ? undefined : manager.model });
      if (closed) { await terminal.close(); throw new Error('The manager lease expired during launch.'); }
      atomicWriteJsonSync(file, { generation, projectId, root, profile, sessionId: terminal.sessionId });
      const screen = { projectId, root, profile, generation, terminal, close };
      this.screens.set(manager.id, screen);
      return screen;
    } catch (error) {
      await close();
      throw error;
    }
  }

  async sync(store: ManagerStore, id: string, publish: (m: ManagerMessage) => void, maySubmit: () => boolean, now = Date.now()) {
    const current = () => this.get(store.get(id));
    const screen = current();
    if (!screen) return;
    const { terminal, generation } = screen;
    const messages = await terminal.messages();
    if (current() !== screen) return;
    const users = store.messages(id).filter(m => m.kind === 'user' && m.terminalDelivery?.threadId === terminal.sessionId);
    const sent = new Map(users.map(m => [openCodeInputId(m.id), m]));
    const wakes = new Map<string, { jobName?: string }>();
    const wakeFile = (nativeId: string) => join(store.dir(id), 'terminal', 'wakes', nativeId + '.json');
    for (const row of messages) {
      if (row.kind === 'user' && /^msg_cezar_[a-f0-9]{64}$/.test(row.id) && existsSync(wakeFile(row.id))) {
        const saved = z.object({ threadId: z.string(), jobName: z.string().optional() }).parse(JSON.parse(readFileSync(wakeFile(row.id), 'utf8')));
        if (saved.threadId === terminal.sessionId) {
          wakes.set(row.id, saved);
          continue;
        }
      }
      const original = row.kind === 'user' && sent.get(row.id);
      if (original && original.kind === 'user' && original.terminalDelivery) {
        if (original.terminalDelivery.status !== 'delivered') publish({ ...original, terminalDelivery: {
          ...original.terminalDelivery, receiptId: row.id, status: 'delivered',
        } });
        continue;
      }
      const key = `terminal:${terminal.sessionId}:${row.id}`;
      const prev = store.message(id, key);
      if (nativeMessageUnchanged(prev, store.redactText(row.text))) continue;
      const base = { id: key, at: new Date(row.at ?? Date.now()).toISOString(), seq: prev?.seq ?? store.nextSeq(id), text: row.text };
      const jobName = row.replyTo && wakes.get(row.replyTo)?.jobName;
      publish(row.kind === 'user' ? { ...base, kind: 'user' } :
        { ...base, kind: 'assistant', turn: jobName ? 'job' : 'chat', ...(jobName ? { jobName } : {}), streaming: false, commands: [] });
    }
    for (const m of store.messages(id)) {
      if (m.kind !== 'user' || m.terminalDelivery?.threadId !== terminal.sessionId) continue;
      if (m.terminalDelivery.status !== 'queued' && m.terminalDelivery.status !== 'submitting') continue;
      if (current() !== screen || !maySubmit()) return;
      if (m.terminalDelivery.status === 'submitting') {
        // An interrupted RPC can still land. A later native row resolves this same input ID.
        publish({ ...m, terminalDelivery: { ...m.terminalDelivery, status: 'uncertain' } });
        continue;
      }
      if (!await terminal.foreground() || current() !== screen || !maySubmit()) return;
      const paths = m.attachments?.map(a => join(store.attachmentsDir(id), a.file)) ?? [];
      const text = [m.text, ...(paths.length ? ['Attached files:', ...paths] : [])].filter(Boolean).join('\n');
      const delivery = { ...m.terminalDelivery, generation };
      publish({ ...m, terminalDelivery: { ...delivery, status: 'submitting' } });
      let receiptId: string;
      try {
        receiptId = await terminal.deliver({ id: m.id, text });
      } catch (error) {
        // The native bridge returns 409 only before invoking session.prompt.
        if (error instanceof OpenCodeForegroundError && current() === screen) {
          publish({ ...m, terminalDelivery: { ...delivery, status: 'queued' } });
        }
        throw error;
      }
      if (current() !== screen) return;
      publish({ ...m, terminalDelivery: { status: 'accepted', generation, threadId: terminal.sessionId, receiptId } });
    }
    const state = store.state(id);
    const wake = state.terminalWake;
    if (!wake || wake.threadId !== terminal.sessionId || current() !== screen) return;
    const nativeId = openCodeInputId(wake.id);
    const seen = messages.find(row => row.kind === 'user' && row.id === nativeId);
    const update = (status: typeof wake.status) => store.updateState(id, next => next.terminalWake?.id === wake.id
      ? { ...next, terminalWake: { ...next.terminalWake, status, generation, ...(status === 'accepted' ? { receiptId: nativeId } : {}) } } : next);
    if (seen?.completed) {
      finishTerminalWake(store, id, wake);
    } else if (seen) {
      if (wake.status !== 'accepted') update('accepted');
    } else if (wake.status === 'submitting') {
      update('uncertain');
    } else if (wake.status === 'queued') {
      if (obsoleteCredentialWake(state) || !terminalWakeEnabled(store.get(id), wake)) {
        store.updateState(id, next => next.terminalWake?.id === wake.id ? { ...next, terminalWake: undefined } : next);
        return;
      }
      if (!maySubmit() || (state.resume && Date.parse(state.resume.at) > now) || !await terminal.foreground()) return;
      const latest = store.state(id);
      if (current() !== screen || !maySubmit() || latest.terminalWake?.id !== wake.id || obsoleteCredentialWake(latest)
        || !terminalWakeEnabled(store.get(id), wake) || (latest.resume && Date.parse(latest.resume.at) > now)) return;
      recordTerminalJobStart(store, id, wake, now);
      atomicWriteJsonSync(wakeFile(nativeId), { threadId: terminal.sessionId, jobName: wake.job?.name });
      update('submitting');
      try {
        await terminal.deliver({ id: wake.id, text: wake.text });
      } catch (error) {
        if (error instanceof OpenCodeForegroundError && current() === screen) update('queued');
        throw error;
      }
      if (current() === screen) update('accepted');
    }
  }
}
