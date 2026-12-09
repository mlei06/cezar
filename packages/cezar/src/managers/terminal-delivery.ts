import { randomUUID } from 'node:crypto';
import { nativeMessageUnchanged } from './native-reply.ts';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { managerAccessOf, type Manager, type ManagerMessage } from '@open-mercato/cezar-contract';
import { withLifecycleFileLock } from '../worktree-lifecycle/store.ts';
import { atomicWriteJsonSync } from '../workspace/config.ts';
import { withCodexTerminal, type CodexTerminal, type CodexTerminalMessage } from './codex-terminal.ts';
import { hasTerminalHook } from './terminal-hook.ts';
import { mainProjectId } from './home.ts';
import { workspaceDir } from '../paths.ts';
import { liveTerminalOwner, terminalOwner, type TerminalOwner } from './terminal-owner.ts';
import { finishTerminalWake, interruptClientDelivery, obsoletePlanWake, terminalWakeEnabled } from './terminal-wake.ts';
import type { ManagerStore } from './store.ts';
import type { AgentLimitEvent } from './failure.ts';

type User = Extract<ManagerMessage, { kind: 'user' }>;
type Delivery = NonNullable<User['terminalDelivery']>;

export function eligibleTerminalOwner(
  manager: Manager | undefined, dir: string, includeClosed?: 'recoverable' | 'registered',
): TerminalOwner | undefined {
  if (!manager || manager.inactive) return;
  return scopedTerminalOwner(manager, dir, includeClosed);
}

export function scopedTerminalOwner(
  manager: Manager, dir: string, includeClosed?: 'recoverable' | 'registered',
): TerminalOwner | undefined {
  const mainId = mainProjectId(manager);
  if (!manager.autonomous || (mainId === undefined && !manager.workspace)) return;
  const live = liveTerminalOwner(dir);
  const owner = live ?? (includeClosed && terminalOwner(dir));
  if (!live && (!owner || !hasTerminalHook(owner.root) || (includeClosed === 'recoverable' && !owner.recovery?.policy))) return;
  if (!owner) return;
  // The Workspace manager's lease is keyed by its folder: it has no project.
  if (manager.workspace) return owner.projectId === '' && owner.root === workspaceRoot() ? owner : undefined;
  if (mainId === owner.projectId && managerAccessOf(manager, owner.projectId) === 'write') return owner;
}

function workspaceRoot(): string {
  try { return realpathSync(workspaceDir()); } catch { return workspaceDir(); }
}

/** Native clients can reserve slash commands, so the ordinary sentence is also accepted. */
export function requestsNoteAcknowledgement(text: string, noteId: string): boolean {
  return text.trim() === `/ack-note ${noteId}` || text.trim() === `Mark note ${noteId} as read`;
}

export async function nativeNoteRequest(store: ManagerStore, id: string, noteId: string): Promise<string | undefined> {
  const current = () => eligibleTerminalOwner(store.get(id), store.dir(id));
  const owner = current();
  if (!owner?.threadId) return;
  const threadId = owner.threadId;
  const page = await withCodexTerminal(terminal => terminal.messages(threadId, null, 'desc'), owner.socket);
  const active = page.activeTurns[0];
  const user = active && [...page.messages].reverse().find(item => item.kind === 'user' && item.turnId === active);
  const live = current();
  if (!user || !requestsNoteAcknowledgement(user.text, noteId) || live?.generation !== owner.generation || live.threadId !== threadId) return;
  const echo = user.clientId && store.message(id, user.clientId);
  return echo && echo.kind === 'user' && echo.terminalDelivery?.threadId === threadId ? echo.id : `terminal:${threadId}:${user.id}`;
}

/** A session turn that completed: the chat messages it took (`carried`) and its last settled reply. */
export type EndedTurn = { turnId: string; carried: string[]; replyId?: string };

/** Resolve Cezar message IDs against the harness's own transcript before making any retry decision. */
export async function syncTerminalDelivery(
  store: ManagerStore, id: string, publish: (message: ManagerMessage) => void,
  prepareTranscript?: () => Promise<void>, maySubmit: () => boolean = () => true, now = Date.now,
  paused?: { generation: string; rollback?: true },
  /** The manager's own Codex hit a usage limit or lost its login: the caller posts the Restart on another agent card. */
  onAgentLimit?: (event: AgentLimitEvent) => void,
  /** A turn completed and its messages are projected: the chat messages it carried and its last reply. Called again
   *  for a turn a later sync reads again; the engine answers each turn once. */
  onTurnEnd?: (turn: EndedTurn) => void,
) {
  const dir = store.dir(id);
  const current = () => {
    const manager = store.get(id);
    if (!paused) return eligibleTerminalOwner(manager, dir);
    const owner = manager?.inactive && terminalOwner(dir);
    return owner?.generation === paused.generation ? owner : undefined;
  };
  const initial = current();
  if (!initial?.threadId) return;
  await withLifecycleFileLock(join(dir, 'terminal', 'delivery.lock'), async () => {
    const owner = current();
    if (!owner?.threadId || owner.generation !== initial.generation) return;
    const threadId = owner.threadId;
    const cursorPath = join(dir, 'terminal', owner.generation + '.cursors.json');
    let cursors: Record<string, string> = {};
    try {
      cursors = z.record(z.string(), z.string()).parse(JSON.parse(readFileSync(cursorPath, 'utf8')));
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    const verifyOwner = () => {
      const live = current();
      if (live?.generation !== owner.generation || live.threadId !== threadId) throw new Error('The terminal owner changed during delivery.');
    };
    const sent = (message: User, changes: Partial<Delivery>) => {
      verifyOwner();
      publish({ ...message, terminalDelivery: { ...message.terminalDelivery!, ...changes } });
    };
    const wakeFile = (clientId: string) => join(dir, 'terminal', 'wakes', clientId + '.json');
    const wakeTurns = new Map<string, string | undefined>();
    let prepared: Promise<void> | undefined;
    const project = async (sourceThread: string, native: CodexTerminalMessage) => {
      verifyOwner();
      if (native.clientId && z.string().uuid().safeParse(native.clientId).success && existsSync(wakeFile(native.clientId))) {
        const receipt = z.object({ jobName: z.string().optional() }).parse(JSON.parse(readFileSync(wakeFile(native.clientId), 'utf8')));
        wakeTurns.set(sourceThread + ':' + native.turnId, receipt.jobName);
        const state = store.state(id);
        if (state.terminalWake?.id === native.clientId && state.terminalWake.turnId !== native.turnId) {
          store.updateState(id, active => active.terminalWake?.id === native.clientId
            ? { ...active, terminalWake: { ...active.terminalWake!, turnId: native.turnId } } : active);
        }
        return;
      }
      const echo = native.clientId && store.message(id, native.clientId);
      if (echo && echo.kind === 'user' && echo.terminalDelivery?.threadId === sourceThread) {
        if (echo.terminalDelivery.status !== 'delivered') sent(echo, { status: 'delivered' });
        return;
      }
      const key = `terminal:${sourceThread}:${native.id}`;
      const existing = store.message(id, key);
      if (nativeMessageUnchanged(existing, store.redactText(native.text))) return;
      prepared ??= prepareTranscript?.();
      await prepared;
      verifyOwner();
      const base = { id: key, at: existing?.at ?? new Date().toISOString(), seq: existing?.seq ?? store.nextSeq(id), text: native.text };
      const jobName = wakeTurns.get(sourceThread + ':' + native.turnId);
      publish(native.kind === 'user' ? { ...base, kind: 'user' }
        : { ...base, kind: 'assistant', turn: jobName ? 'job' : 'chat', ...(jobName ? { jobName } : {}), streaming: false, commands: [] });
    };
    let foregroundInterrupted = false;
    const projectThread = async (terminal: CodexTerminal, sourceThread: string) => {
      const pages = [];
      let cursor: string | null = null;
      do {
        const page = await terminal.messages(sourceThread, cursor, 'desc');
        pages.push(page);
        if (cursors[sourceThread] && page.turnIds.includes(cursors[sourceThread]!)) break;
        cursor = page.nextCursor;
      } while (cursor);
      if (paused?.rollback && pages.some(page => page.activeTurns.length > 0)) {
        throw new Error('A native turn is still running. Wait for it to settle before rollback.');
      }
      if (sourceThread === threadId) foregroundInterrupted = pages[0]?.latestStatus === 'interrupted';
      const latest = pages[0]?.completedTurns[0];
      for (const page of pages.reverse()) {
        for (const turn of [...page.turnIds].reverse()) {
          const carried: string[] = [];
          let replyId: string | undefined;
          for (const item of page.messages) {
            if (item.turnId !== turn) continue;
            await project(sourceThread, item);
            if (item.kind === 'user' && item.clientId && store.message(id, item.clientId)?.kind === 'user') carried.push(item.clientId);
            if (item.kind === 'assistant' && item.text.trim()) replyId = `terminal:${sourceThread}:${item.id}`;
          }
          if (page.completedTurns.includes(turn)) onTurnEnd?.({ turnId: turn, carried, ...(replyId ? { replyId } : {}) });
          const failure = page.failedTurns.find(item => item.id === turn);
          if (failure) {
            const wake = store.state(id).terminalWake;
            const retry = failure.retry;
            if (retry && wake?.id === retry.clientId && wake.threadId === sourceThread && wake.turnId === turn && wake.retryAt === undefined) {
              verifyOwner();
              const failures = wake.serviceFailures ?? 0;
              // Back off from 30 seconds to 15 minutes while keeping the original work pending.
              const delay = failure.unavailable ? Math.min(15 * 60_000, 30_000 * 2 ** Math.min(failures, 5)) : 0;
              const backoff = failure.unavailable ? { serviceFailures: failures + 1 } : {};
              store.updateState(id, state => state.terminalWake?.id === wake.id
                ? { ...state, terminalWake: { ...state.terminalWake, retryAt: retry.at + delay, ...backoff } } : state);
            }
            // Temporary outages on untouched worker reports recover silently. Client messages and partial turns still get a notice.
            if (failure.unavailable && retry && wakeTurns.has(sourceThread + ':' + turn)) continue;
            if (failure.limit && onAgentLimit) {
              onAgentLimit({ runner: 'codex', ...failure.limit, key: sourceThread + ':' + turn });
              continue;
            }
            const key = 'terminal-failure:' + sourceThread + ':' + turn;
            if (!store.message(id, key)) {
              verifyOwner();
              const text = failure.usageLimited ? 'Codex reached its account usage limit before finishing this turn.'
                : 'Codex stopped before finishing this turn. The terminal has the error details.';
              publish({ kind: 'notice', id: key, at: new Date(now()).toISOString(), seq: store.nextSeq(id), text });
            }
          }
        }
      }
      const observed = store.state(id).terminalWake;
      if (observed?.threadId === sourceThread && observed.turnId && pages.some(page => page.completedTurns.includes(observed.turnId!))) {
        finishTerminalWake(store, id, observed);
      }
      if (latest && latest !== cursors[sourceThread]) {
        cursors[sourceThread] = latest;
        atomicWriteJsonSync(cursorPath, cursors);
      }
    };
    await withCodexTerminal(async (terminal) => {
      const threads = new Set(owner.threads);
      const pendingWake = store.state(id).terminalWake;
      if (pendingWake?.threadId) threads.add(pendingWake.threadId);
      for (const message of store.messages(id)) {
        if (message.kind === 'user' && message.terminalDelivery?.threadId && !message.terminalDelivery.generation?.startsWith('claude:') && !message.terminalDelivery.threadId.startsWith('ses_') && message.terminalDelivery.status !== 'delivered') {
          threads.add(message.terminalDelivery.threadId);
        }
      }
      const newConversations = new Set(owner.threads.slice(1));
      for (const sourceThread of threads) {
        if (newConversations.has(sourceThread)) {
          const noticeId = `terminal-context:${sourceThread}`;
          if (!store.message(id, noticeId)) {
            verifyOwner();
            publish({ kind: 'notice', id: noticeId, seq: store.nextSeq(id), at: new Date(now()).toISOString(),
              text: 'The terminal started a new conversation. Your project plan and tasks carry over.' });
          }
        }
        await projectThread(terminal, sourceThread);
      }
      for (const message of store.messages(id)) {
        if (message.kind !== 'user' || !message.terminalDelivery) continue;
        const delivery = message.terminalDelivery;
        // Held for a session that has not opened yet: not this terminal's.
        if (!delivery.generation || delivery.status === 'delivered' || delivery.generation.startsWith('claude:') || delivery.threadId?.startsWith('ses_')) continue;
        if (paused && delivery.status !== 'queued' && delivery.threadId) {
          const receiptId = await terminal.queuedReceipt(delivery.threadId, message.id);
          verifyOwner();
          if (receiptId && (!delivery.receiptId || receiptId === delivery.receiptId)
            && await terminal.deleteQueued(delivery.threadId, receiptId)) {
            // The daemon has removed this receipt. A concurrent resume must see the input
            // back in Cezar even if pause ended during the RPC. Delivery still holds the lock.
            publish({ ...message, terminalDelivery: { status: 'queued', generation: delivery.generation } });
          }
          continue;
        }
        if (delivery.status === 'accepted') continue;
        if (delivery.status === 'submitting' || delivery.status === 'uncertain') {
          if (!delivery.threadId) continue;
          const receiptId = await terminal.queuedReceipt(delivery.threadId, message.id);
          if (receiptId) sent(message, { status: 'accepted', receiptId });
          else if (delivery.status !== 'uncertain') {
            verifyOwner();
            interruptClientDelivery(store, id, message, publish);
          }
          continue;
        }
        const live = current();
        if (paused || !maySubmit() || live?.generation !== owner.generation || live.threadId !== threadId) continue;
        const target = { generation: owner.generation, threadId };
        const paths = message.attachments?.map(file => join(store.attachmentsDir(id), file.file)) ?? [];
        const content = [message.text, ...(paths.length ? ['Attached files:', ...paths] : [])].filter(Boolean).join('\n');
        sent(message, { ...target, status: 'submitting' });
        const receiptId = await terminal.enqueue(threadId, message.id, content);
        sent(message, { ...target, status: 'accepted', receiptId });
      }
      const wake = store.state(id).terminalWake;
      if (!paused && foregroundInterrupted && maySubmit()) {
        const receipts = new Map<string, string>();
        for (const message of store.messages(id)) {
          if (message.kind !== 'user') continue;
          const delivery = message.terminalDelivery;
          if (delivery?.status === 'accepted' && delivery.threadId === threadId && delivery.receiptId) receipts.set(message.id, delivery.receiptId);
        }
        if (wake?.status === 'accepted' && terminalWakeEnabled(store.get(id), wake) && wake.threadId === threadId && wake.receiptId) receipts.set(wake.id, wake.receiptId);
        if (receipts.size) await terminal.startQueuedHead(threadId, receipts, clientId => {
          verifyOwner();
          if (!maySubmit()) return false;
          if (clientId !== wake?.id) return true;
          const state = store.state(id);
          return state.terminalWake?.id === clientId && !obsoletePlanWake(state) && terminalWakeEnabled(store.get(id), state.terminalWake)
            && (!state.resume || Date.parse(state.resume.at) <= now());
        });
      }
      const live = current();
      if (!wake || live?.generation !== owner.generation || live.threadId !== threadId) return;
      const updateWake = (change: Partial<typeof wake>) => store.updateState(id, state => state.terminalWake?.id === wake.id
        ? { ...state, terminalWake: { ...state.terminalWake, ...change } } : state);
      const pending = store.state(id);
      if (pending.terminalWake?.id !== wake.id) return;
      const obsolete = obsoletePlanWake(pending);
      const clearWake = () => store.updateState(id, state => state.terminalWake?.id === wake.id ? { ...state, terminalWake: undefined } : state);
      if (wake.retryAt !== undefined && wake.turnId) {
        if (paused) return;
        if (obsolete || !terminalWakeEnabled(store.get(id), wake)) { clearWake(); return; }
        if (now() < wake.retryAt || !maySubmit()) return;
        // The native turn rejected this wake before doing work. A new receipt belongs to the new attempt.
        updateWake({ id: randomUUID(), generation: owner.generation, status: 'queued', retryAt: undefined,
          receiptId: undefined, turnId: undefined, threadId: undefined });
        return;
      }
      if ((paused || obsolete) && wake.status !== 'queued' && !wake.turnId && wake.threadId) {
        const receiptId = await terminal.queuedReceipt(wake.threadId, wake.id);
        verifyOwner();
        if (receiptId && (!wake.receiptId || wake.receiptId === receiptId)
          && await terminal.deleteQueued(wake.threadId, receiptId)) {
          if (obsolete) clearWake();
          else updateWake({ status: 'queued', receiptId: undefined, threadId: undefined });
        }
        return;
      }
      if (wake.status === 'queued') {
        if (paused) return;
        if (obsolete || !terminalWakeEnabled(store.get(id), wake)) {
          clearWake();
          return;
        }
        const resume = store.state(id).resume;
        if (!maySubmit() || (resume && Date.parse(resume.at) > now())) return;
        const job = wake.job;
        // The durable wake precedes the run clock. A restart between these writes finds the same input ID.
        atomicWriteJsonSync(wakeFile(wake.id), { ledgers: wake.ledgers, jobName: job?.name, generation: owner.generation, threadId });
        updateWake({ status: 'submitting', generation: owner.generation, threadId });
        const receiptId = await terminal.enqueue(threadId, wake.id, wake.text);
        verifyOwner();
        updateWake({ status: 'accepted', receiptId });
      } else if (!wake.turnId && wake.threadId && (wake.status === 'submitting' || wake.status === 'uncertain')) {
        const receiptId = await terminal.queuedReceipt(wake.threadId, wake.id);
        if (receiptId) updateWake({ status: 'accepted', receiptId });
        else if (wake.status !== 'uncertain') updateWake({ status: 'uncertain' });
      }
    }, owner.socket);
  }, { wait: !!paused });
}
