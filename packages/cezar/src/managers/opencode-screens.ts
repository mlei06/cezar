import { nativeMessageUnchanged } from './native-reply.ts';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { managerAccessOf, type Manager, type ManagerMessage } from '@open-mercato/cezar-contract';
import { loadConfig } from '../config.ts';
import { agentModelsLocked } from '../core/agent-model-policy.ts';
import { assertReasoningEffortSupported } from '../core/agent-runner.ts';
import { atomicWriteJsonSync } from '../workspace/config.ts';
import { hookAdapter } from './harness-adapter.ts';
import { OpenCodeForegroundError, openCodeInputId, prepareOpenCodeTerminal, type OpenCodeHookCheck, type OpenCodeTerminal } from './opencode-terminal.ts';
import { managerHookCheck, syncOpenCodeManagerSkills, terminalOptOutFile, terminalRole, writeTerminalTool, terminalProject, type ProjectTerminal } from './terminal-cli.ts';
import { takeManagerLease } from './terminal-owner.ts';
import { finishTerminalWake, interruptClientDelivery, obsoletePlanWake, terminalWakeEnabled } from './terminal-wake.ts';
import type { EndedTurn } from './terminal-delivery.ts';
import type { ManagerStore } from './store.ts';

// Only queued work is known never to have reached the old conversation.
function moveQueuedWork(store: ManagerStore, id: string, previous: string, next: string, generation: string, publish: (m: ManagerMessage) => void) {
  for (const m of store.messages(id)) {
    if (m.kind === 'user' && m.terminalDelivery?.threadId === previous && m.terminalDelivery.status === 'queued') {
      publish({ ...m, terminalDelivery: { ...m.terminalDelivery, threadId: next, generation } });
    }
  }
  const wake = store.state(id).terminalWake;
  if (wake?.threadId === previous && wake.status === 'queued') {
    store.updateState(id, state => state.terminalWake?.id === wake.id && state.terminalWake.status === 'queued'
      ? { ...state, terminalWake: { ...state.terminalWake, threadId: next, generation } } : state);
  }
}

/** The OpenCode manager's question and turn-end checks, sharing the per-turn budget the other harnesses use. */
export function openCodeHookCheck(project: Parameters<typeof managerHookCheck>[0]): OpenCodeHookCheck {
  const adapter = hookAdapter('opencode');
  return async (kind, turn) => {
    const turnKey = kind === 'question' ? adapter.questionTurnKey(turn) : undefined;
    const end = kind === 'turnEnd' ? adapter.turnEnd(turn) : undefined;
    if (turnKey) return adapter.reply(await managerHookCheck(project, { kind: 'question', turnKey })).stdout;
    if (end) return adapter.reply(await managerHookCheck(project, { kind: 'turnEnd', ...end })).stdout;
  };
}

const retiredSession = z.object({ id: z.string(), at: z.number() });
type RetiredSession = z.infer<typeof retiredSession>;
const savedScreen = z.object({ generation: z.string().uuid(), projectId: z.string(), root: z.string(), profile: z.string().optional(), sessionId: z.string(), retired: z.array(retiredSession).optional() });
type Screen = Pick<z.infer<typeof savedScreen>, 'projectId' | 'root' | 'profile'> & {
  generation: string; retired: RetiredSession[]; draining: Set<string>; terminal: OpenCodeTerminal; close(): Promise<void>;
};

export class OpenCodeScreens {
  private readonly screens = new Map<string, Screen>();

  constructor(private readonly store: ManagerStore) {}

  activity(managerId: string) { return this.screens.get(managerId)?.terminal.activity(); }

  get(manager: Manager | undefined) {
    if (!manager || manager.inactive || !manager.autonomous || (manager.runner && manager.runner !== 'opencode')
      || manager.projects === 'all' || manager.projects.length !== 1) return;
    const screen = this.screens.get(manager.id);
    if (screen && manager.projects[0] === screen.projectId && managerAccessOf(manager, screen.projectId) === 'write'
      && manager.agentProfile === screen.profile && !existsSync(terminalOptOutFile(screen.root))) return screen;
  }

  async currentClientInput(manager: Manager) {
    const screen = this.get(manager);
    if (!screen || screen.terminal.activity() !== 'busy') return;
    const { terminal } = screen;
    const revision = terminal.activityRevision();
    const session = terminal.sessionId;
    const row = (await terminal.messages(session)).find(message => message.current);
    if (!row || !await terminal.foreground(session) || terminal.activity() !== 'busy' || terminal.sessionId !== session
      || terminal.activityRevision() !== revision || this.get(this.store.get(manager.id)) !== screen) return;
    if (row.id.startsWith('msg_cezar_')) {
      // Background jobs and worker reports use the same native delivery channel.
      const original = this.store.messages(manager.id).find(message => message.kind === 'user'
        && message.terminalDelivery?.threadId === session && openCodeInputId(message.id) === row.id);
      if (original?.kind === 'user') return { id: original.id, text: original.text };
      return;
    }
    return { id: `terminal:${session}:${row.id}`, text: row.text };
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

  pendingSession(manager: Manager) {
    const { store } = this;
    const saved = this.registered(manager, store.dir(manager.id));
    if (!saved || !('root' in saved)) return;
    const wake = store.state(manager.id).terminalWake;
    if (wake && (wake.threadId === saved.sessionId || saved.retired?.some(old => old.id === wake.threadId)) && wake.status !== 'uncertain' && terminalWakeEnabled(manager, wake)) return saved;
    return store.messages(manager.id).some(m => m.kind === 'user' && m.terminalDelivery && (m.terminalDelivery.threadId === saved.sessionId || saved.retired?.some(old => old.id === m.terminalDelivery?.threadId))
      && m.terminalDelivery.status !== 'delivered' && m.terminalDelivery.status !== 'uncertain') ? saved : undefined;
  }

  async dispose() {
    await Promise.all([...this.screens.values()].map(screen => screen.close()));
  }

  async open(project: ProjectTerminal, env: Record<string, string>, onLost: () => void, expectedSession?: string, onTurn?: () => void) {
    const generation = randomUUID();
    const { root, manager } = project;
    if (!project.project) throw new Error('The Workspace manager has no project terminal.');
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
      const retired: RetiredSession[] = [];
      const draining = new Set<string>();
      try {
        const prior = savedScreen.parse(JSON.parse(await readFile(file, 'utf8')));
        if (prior.root === root && prior.projectId === projectId && prior.profile === profile) {
          resume = prior.sessionId;
          retired.push(...prior.retired ?? []);
          for (const old of retired) draining.add(old.id);
        }
      } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
      }
      if (expectedSession && resume !== expectedSession) throw new Error('The saved OpenCode manager session changed before recovery.');
      // OpenCode reads .agents/skills, so the manager skills are linked there as Codex enrollment does.
      await syncOpenCodeManagerSkills(root, true);
      const shim = await writeTerminalTool(project, generation);
      tool = shim;
      const save = (sessionId: string, history: RetiredSession[]) => atomicWriteJsonSync(file, { generation, projectId, root, profile, sessionId, retired: history });
      terminal = await prepareOpenCodeTerminal({ cwd: root, onTurn, role: terminalRole(project, shim), title: manager.name,
        reset: { stateDir: dir, role: async () => {
          if (closed || existsSync(terminalOptOutFile(root))) return;
          const current = await terminalProject(root);
          if (current?.manager.id !== manager.id || !current.project || current.project.id !== projectId || current.manager.agentProfile !== profile
            || (current.manager.runner ?? (await loadConfig(root)).defaultRunner) !== 'opencode' || closed) return;
          return terminalRole(current, shim);
        }, commit: (previous, next) => {
          const live = this.get(this.store.get(manager.id));
          if (closed || live?.generation !== generation || live.terminal.sessionId !== previous || retired.some(old => old.id === next)) {
            throw new Error('The managed OpenCode owner changed.');
          }
          const old = { id: previous, at: Date.now() };
          save(next, [...retired, old]);
          retired.push(old);
          draining.add(previous);
        }, check: openCodeHookCheck(project) },
        env: { ...env, CEZ_MANAGER_ID: '', CEZ_PROJECT_ID: '', CEZ_TASK_ID: '', CEZ_RUN_ID: '', CODEX_THREAD_ID: '',
          CLAUDECODE: '', OPENCODE_SESSION_ID: '' }, resume, model: locked ? undefined : manager.model });
      if (closed) { await terminal.close(); throw new Error('The manager lease expired during launch.'); }
      save(terminal.sessionId, retired);
      const screen = { projectId, root, profile, generation, retired, draining, terminal, close };
      this.screens.set(manager.id, screen);
      return screen;
    } catch (error) {
      await close();
      throw error;
    }
  }

  async sync(id: string, publish: (m: ManagerMessage) => void, maySubmit: () => boolean, now = Date.now(), onTurnEnd?: (turn: EndedTurn) => void) {
    const { store } = this;
    const current = () => this.get(store.get(id));
    const screen = current();
    if (!screen) return;
    const sessionId = screen.terminal.sessionId;
    const stillCurrent = () => current() === screen && screen.terminal.sessionId === sessionId;
    for (const old of screen.retired) {
      if (!screen.draining.has(old.id)) continue;
      moveQueuedWork(store, id, old.id, sessionId, screen.generation, publish);
      // A temporarily unreadable archive must not interrupt current conversation delivery.
      const settled = await this.syncSession(id, screen, old.id, publish, stillCurrent, maySubmit, now, old, onTurnEnd)
        .catch(() => false);
      if (!stillCurrent()) return;
      if (settled) screen.draining.delete(old.id);
    }
    await this.syncSession(id, screen, sessionId, publish, stillCurrent, maySubmit, now, undefined, onTurnEnd);
  }

  private async syncSession(id: string, screen: Screen, sessionId: string,
    publish: (m: ManagerMessage) => void, current: () => boolean, maySubmit: () => boolean, now: number, retired?: RetiredSession,
    onTurnEnd?: (turn: EndedTurn) => void) {
    const { store } = this;
    const { terminal, generation } = screen;
    if (retired) await terminal.retireRole(sessionId);
    const messages = await terminal.messages(sessionId);
    if (!current()) return;
    const users = store.messages(id).filter(m => m.kind === 'user' && m.terminalDelivery?.threadId === sessionId);
    const sent = new Map(users.map(m => [openCodeInputId(m.id), m]));
    const wakes = new Map<string, { jobName?: string }>();
    const wakeFile = (nativeId: string) => join(store.dir(id), 'terminal', 'wakes', nativeId + '.json');
    const priorInputs = retired && new Set(messages.filter(row => row.kind === 'user' && row.at !== undefined && row.at <= retired.at).map(row => row.id));
    const costs = new Map<string, number>();
    for (const row of messages) {
      if (row.kind === 'user' && /^msg_cezar_[a-f0-9]{64}$/.test(row.id) && existsSync(wakeFile(row.id))) {
        const saved = z.object({ threadId: z.string(), jobName: z.string().optional() }).parse(JSON.parse(readFileSync(wakeFile(row.id), 'utf8')));
        if (saved.threadId === sessionId) {
          wakes.set(row.id, saved);
          continue;
        }
      }
      if (retired && (!row.at || row.at > retired.at) && !sent.has(row.id)
        && !(row.replyTo && (priorInputs?.has(row.replyTo) || sent.has(row.replyTo) || wakes.has(row.replyTo)))) continue;
      if (row.kind === 'assistant' && row.costUsd !== undefined) costs.set(row.id, row.costUsd);
      if (!row.text) continue;
      const original = row.kind === 'user' && sent.get(row.id);
      if (original && original.kind === 'user' && original.terminalDelivery) {
        if (original.terminalDelivery.status !== 'delivered') publish({ ...original, terminalDelivery: {
          ...original.terminalDelivery, receiptId: row.id, status: 'delivered',
        } });
        continue;
      }
      const key = `terminal:${sessionId}:${row.id}`;
      const prev = store.message(id, key);
      if (nativeMessageUnchanged(prev, store.redactText(row.text))) continue;
      const base = { id: key, at: new Date(row.at ?? Date.now()).toISOString(), seq: prev?.seq ?? store.nextSeq(id), text: row.text };
      const jobName = row.replyTo && wakes.get(row.replyTo)?.jobName;
      publish(row.kind === 'user' ? { ...base, kind: 'user' } :
        { ...base, kind: 'assistant', turn: jobName ? 'job' : 'chat', ...(jobName ? { jobName } : {}), streaming: false, commands: [] });
    }
    if (costs.size && current()) store.observeTerminalCosts(id, sessionId, costs);
    // Each completed input after the last one handled is a turn: the chat message it was, if any, and its last reply.
    // The mark only moves past finished inputs, so a running one is read again next time.
    if (onTurnEnd && current()) {
      const marks = store.state(id).openCodeTurnMarks ?? {};
      const start = messages.findIndex(row => row.id === marks[sessionId]) + 1;
      let mark: string | undefined;
      for (const row of messages.slice(start)) {
        if (row.kind !== 'user') continue;
        if (!row.completed && !row.ended) break;
        // An interrupted or failed input is over but answered nothing: passed, never reported.
        if (!row.completed) {
          mark = row.id;
          continue;
        }
        const reply = messages.filter(other => other.kind === 'assistant' && other.replyTo === row.id && other.text?.trim()).at(-1);
        const original = sent.get(row.id);
        onTurnEnd({ turnId: row.id, carried: original ? [original.id] : [], ...(reply ? { replyId: `terminal:${sessionId}:${reply.id}` } : {}) });
        mark = row.id;
      }
      if (mark) store.updateState(id, state => ({ ...state, openCodeTurnMarks: { ...state.openCodeTurnMarks, [sessionId]: mark } }));
    }
    for (const m of store.messages(id)) {
      if (m.kind !== 'user' || m.terminalDelivery?.threadId !== sessionId) continue;
      if (m.terminalDelivery.status !== 'queued' && m.terminalDelivery.status !== 'submitting') continue;
      if (retired && m.terminalDelivery.status === 'queued') continue;
      if (!current() || !maySubmit()) return;
      if (m.terminalDelivery.status === 'submitting') {
        // An interrupted RPC can still land. A later native row resolves this same input ID.
        interruptClientDelivery(store, id, m, publish);
        continue;
      }
      const activeWake = store.state(id).terminalWake;
      if (activeWake?.threadId === sessionId && (activeWake.status === 'submitting' || activeWake.status === 'accepted')) continue;
      if (!await terminal.foreground(sessionId) || !current() || !maySubmit()) return;
      const paths = m.attachments?.map(a => join(store.attachmentsDir(id), a.file)) ?? [];
      const text = [m.text, ...(paths.length ? ['Attached files:', ...paths] : [])].filter(Boolean).join('\n');
      const delivery = { ...m.terminalDelivery, generation };
      publish({ ...m, terminalDelivery: { ...delivery, status: 'submitting' } });
      let receiptId: string;
      try {
        receiptId = await terminal.deliver({ id: m.id, text }, sessionId);
      } catch (error) {
        // The native bridge returns 409 only before invoking session.prompt.
        if (error instanceof OpenCodeForegroundError && this.get(store.get(id)) === screen) {
          publish({ ...m, terminalDelivery: { ...delivery, threadId: terminal.sessionId, status: 'queued' } });
        }
        throw error;
      }
      if (!current()) return;
      publish({ ...m, terminalDelivery: { status: 'accepted', generation, threadId: sessionId, receiptId } });
    }
    const state = store.state(id);
    const wake = state.terminalWake;
    if (!wake || wake.threadId !== sessionId || !current()) {
      if (!retired) return;
      // A turn which had already started may still publish its final reply.
      const unfinished = messages.some(row => row.kind === 'user' && priorInputs?.has(row.id) && !row.ended);
      return !unfinished && !store.messages(id).some(m => m.kind === 'user' && m.terminalDelivery?.threadId === sessionId
        && m.terminalDelivery.status !== 'delivered');
    }
    if (retired && wake.status === 'queued') return;
    const nativeId = openCodeInputId(wake.id);
    const seen = messages.find(row => row.kind === 'user' && row.id === nativeId);
    const update = (status: typeof wake.status) => store.updateState(id, next => next.terminalWake?.id === wake.id
      ? { ...next, terminalWake: { ...next.terminalWake, status, generation, ...(status === 'accepted' ? { receiptId: nativeId } : {}) } } : next);
    if (seen?.completed) {
      finishTerminalWake(store, id, wake);
    } else if (seen?.ended) {
      // An interrupted or combined native turn cannot confirm this specific job or worker report.
      if (wake.status !== 'uncertain') update('uncertain');
    } else if (seen) {
      if (wake.status !== 'accepted' && wake.status !== 'uncertain') update('accepted');
    } else if (wake.status === 'submitting') {
      update('uncertain');
    } else if (wake.status === 'queued') {
      if (obsoletePlanWake(state) || !terminalWakeEnabled(store.get(id), wake)) {
        store.updateState(id, next => next.terminalWake?.id === wake.id ? { ...next, terminalWake: undefined } : next);
        return;
      }
      // OpenCode can combine multiple prompts into one execution. Give the wake its own
      // completion, including when a restored client message was just submitted above.
      if (terminal.activity() !== 'idle' || messages.some(row => row.kind === 'user' && !row.ended && sent.has(row.id))
        || store.messages(id).some(m => m.kind === 'user' && m.terminalDelivery?.threadId === sessionId
          && ['queued', 'submitting', 'accepted'].includes(m.terminalDelivery.status))) return;
      if (!maySubmit() || (state.resume && Date.parse(state.resume.at) > now) || !await terminal.foreground(sessionId)) return;
      const latest = store.state(id);
      if (!current() || !maySubmit() || terminal.activity() !== 'idle' || latest.terminalWake?.id !== wake.id || obsoletePlanWake(latest)
        || !terminalWakeEnabled(store.get(id), wake) || (latest.resume && Date.parse(latest.resume.at) > now)) return;
      atomicWriteJsonSync(wakeFile(nativeId), { threadId: sessionId, jobName: wake.job?.name });
      update('submitting');
      try {
        await terminal.deliver({ id: wake.id, text: wake.text }, sessionId);
      } catch (error) {
        if (error instanceof OpenCodeForegroundError && this.get(store.get(id)) === screen) {
          store.updateState(id, next => next.terminalWake?.id === wake.id && next.terminalWake.status === 'submitting'
            ? { ...next, terminalWake: { ...next.terminalWake, threadId: terminal.sessionId, status: 'queued' } } : next);
        }
        throw error;
      }
      if (current()) update('accepted');
    }
  }
}
