import type { Manager, ManagerMessage } from '@open-mercato/cezar-contract';
import type { ManagerState, ManagerStore } from './store.ts';

export type TerminalWake = NonNullable<ManagerState['terminalWake']>;

export function terminalWakeEnabled(manager: Manager | undefined, wake: TerminalWake): boolean {
  if (!manager || manager.inactive) return false;
  // Scheduled jobs were removed (spec 2026-12-08-terminal-only-managers): an older release's job wake is dropped.
  if (wake.job) return false;
  // Follow-ups off: a wake carrying none (an attention check, a message) still goes.
  return manager.followUp !== false || wake.ledgers.length === 0;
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

/** The session acknowledged the wake: its held items and their follow-up events are done. */
export function finishTerminalWake(store: ManagerStore, id: string, wake: TerminalWake) {
  const heard = new Set(wake.ledgers);
  const delivered = new Set(wake.held ?? []);
  store.updateState(id, state => state.terminalWake?.id === wake.id ? {
    ...state, terminalWake: undefined, followups: state.followups.filter(entry => !heard.has(entry.ledger)),
    held: state.held?.filter(item => !delivered.has(item.id)),
  } : state);
}
