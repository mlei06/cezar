import { randomUUID } from 'node:crypto';
import type { ManagerMessage } from '@open-mercato/cezar-contract';
import type { ManagerStore } from './store.ts';
import { finishTerminalWake, obsoleteCredentialWake, recordTerminalJobStart, terminalWakeEnabled } from './terminal-wake.ts';

/** One ticket can be presented to a foreground Claude session at a time. Only a read exposes the work. */
export class ClaudeWakeInbox {
  private presented?: { id: string; ticket: string; acked: boolean };

  constructor(private id: string, private generation: string) {}

  active(store: ManagerStore) {
    const wake = store.state(this.id).terminalWake;
    if (this.presented && this.presented.id !== wake?.id) this.presented = undefined;
    return !!this.presented;
  }

  canOffer(store: ManagerStore) {
    const wake = store.state(this.id).terminalWake;
    return wake?.generation === this.generation && wake.status === 'queued' && !this.active(store);
  }

  offer(store: ManagerStore, session: string) {
    const state = store.state(this.id);
    const wake = state.terminalWake;
    if (!wake || !this.canOffer(store)) return;
    if (!terminalWakeEnabled(store.get(this.id), wake) || obsoleteCredentialWake(state)) {
      store.updateState(this.id, next => ({ ...next, terminalWake: undefined }));
      return;
    }
    if (state.resume && Date.parse(state.resume.at) > Date.now()) return;
    const ticket = randomUUID();
    store.updateState(this.id, next => ({ ...next, terminalWake: { ...wake, threadId: session, receiptId: ticket } }));
    this.presented = { id: wake.id, ticket, acked: false };
    return ticket;
  }

  consume(store: ManagerStore, session: string, ticket: string, op: 'read' | 'ack', mayStart: boolean) {
    const shown = this.presented;
    const state = store.state(this.id);
    const wake = state.terminalWake;
    if (!shown || !wake || shown.ticket !== ticket || shown.id !== wake.id || wake.generation !== this.generation
      || wake.receiptId !== ticket || wake.threadId !== session) return;
    if (op === 'ack') {
      if (wake.status !== 'accepted') return;
      shown.acked = true;
      return { ready: true };
    }
    if (wake.status === 'queued') {
      if (!mayStart || !terminalWakeEnabled(store.get(this.id), wake) || obsoleteCredentialWake(state)
        || (state.resume && Date.parse(state.resume.at) > Date.now())) {
        // The hook can present a new ticket once the hold lifts.
        this.presented = undefined;
        return;
      }
      store.updateState(this.id, next => ({ ...next, terminalWake: { ...wake, status: 'accepted' } }));
      recordTerminalJobStart(store, this.id, wake, Date.now());
    } else if (wake.status !== 'accepted') return;
    return { text: JSON.stringify({ id: wake.id, kind: wake.job ? 'scheduled-job' : 'worker-follow-up', text: wake.text }) };
  }

  finish(store: ManagerStore, session: string, text: string, publish: (message: ManagerMessage) => void, projected?: Extract<ManagerMessage, { kind: 'assistant' }>) {
    const shown = this.presented;
    const wake = store.state(this.id).terminalWake;
    if (!shown || !wake || wake.id !== shown.id || wake.threadId !== session || wake.status !== 'accepted') return;
    this.presented = undefined;
    if (!shown.acked || !text.trim()) {
      store.updateState(this.id, next => ({ ...next, terminalWake: { ...wake, status: 'uncertain' } }));
      return;
    }
    const id = 'claude-wake:' + wake.id;
    // Claude can handle an inbox notice during a keyboard turn. Its final answer is already in chat.
    if (projected && wake.job) publish({ ...projected, text, turn: 'job', jobName: wake.job.name });
    if (!projected && !store.message(this.id, id)) publish({ kind: 'assistant', id, text, seq: store.nextSeq(this.id), at: new Date().toISOString(),
      turn: wake.job ? 'job' : 'chat', jobName: wake.job?.name, commands: [], streaming: false });
    finishTerminalWake(store, this.id, wake);
  }

  recover(store: ManagerStore, binding: string) {
    const wake = store.state(this.id).terminalWake;
    if (!wake || !wake.generation.startsWith(binding) || wake.generation === this.generation) return;
    if (store.message(this.id, 'claude-wake:' + wake.id)) {
      finishTerminalWake(store, this.id, wake);
      return;
    }
    const status = wake.status === 'queued' ? 'queued' : 'uncertain';
    store.updateState(this.id, next => ({ ...next, terminalWake: { ...wake, generation: this.generation, status, receiptId: undefined } }));
  }

  reset(store: ManagerStore) {
    this.presented = undefined;
    const wake = store.state(this.id).terminalWake;
    if (wake?.generation === this.generation && wake.status === 'accepted') {
      store.updateState(this.id, next => ({ ...next, terminalWake: { ...wake, status: 'uncertain' } }));
    }
  }
}
