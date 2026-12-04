import type { Manager, ManagerMessage } from '@open-mercato/cezar-contract';
import type { ManagerState, ManagerStore } from './store.ts';

export type TerminalWake = NonNullable<ManagerState['terminalWake']>;

export function terminalWakeEnabled(manager: Manager | undefined, wake: TerminalWake): boolean {
  if (!manager || manager.inactive) return false;
  const saved = wake.job;
  return saved ? manager.jobs.some(job => job.id === saved.id && job.enabled) : manager.followUp !== false;
}

/** Persist the inspection before recording an ambiguous delivery. Recovery never resends the client input. */
export function interruptClientDelivery(store: ManagerStore, id: string, message: Extract<ManagerMessage, { kind: 'user' }>,
  publish: (message: ManagerMessage) => void) {
  const delivery = message.terminalDelivery;
  if (!delivery || delivery.status === 'uncertain') return;
  const manager = store.get(id);
  if (manager?.autonomous && !manager.inactive && manager.followUp !== false) {
    const ledger = 'client-recovery:' + message.id;
    const line = `Client message ${message.id} has unconfirmed delivery.`;
    store.updateState(id, state => state.followups.some(entry => entry.ledger === ledger) ? state :
      { ...state, followups: [...state.followups, { ledger, line }] });
  }
  publish({ ...message, terminalDelivery: { ...delivery, status: 'uncertain' } });
}

export function obsoletePlanWake(state: ManagerState): boolean {
  return state.terminalWake?.ledgers.some(ledger => (ledger.startsWith('credential:') || ledger.startsWith('connection:'))
    && !state.followups.some(entry => entry.ledger === ledger)) ?? false;
}

export function finishTerminalWake(store: ManagerStore, id: string, wake: TerminalWake) {
  const heard = new Set(wake.ledgers);
  store.updateState(id, state => state.terminalWake?.id === wake.id ? {
    ...state, terminalWake: undefined, followups: state.followups.filter(entry => !heard.has(entry.ledger)),
  } : state);
}

export function recordTerminalJobStart(store: ManagerStore, id: string, wake: TerminalWake, now: number) {
  const job = wake.job;
  if (job) store.update(id, manager => ({ ...manager, jobs: manager.jobs.map(saved =>
    saved.id === job.id && (!saved.lastRunAt || saved.lastRunAt < job.runAt)
      ? { ...saved, lastRunAt: new Date(Math.max(Date.parse(job.runAt), now)).toISOString() } : saved) }));
}
