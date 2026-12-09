/**
 * Messages between managers (spec 2026-12-08-terminal-only-managers § Messages between managers): the pure parts.
 * The engine keeps the state (`inbound`, `outbound`) and does the sending; this file only reads and words.
 */
import { managerOriginBody, type ManagerActionRequest, type ManagerExchangeEntry, type ManagerMessage } from '@open-mercato/cezar-contract';

/** How much of a reply the sender's session is given; the rest is a `cez manager messages` away. */
export const REPLY_CLIP = 600;

type Assistant = Extract<ManagerMessage, { kind: 'assistant' }>;

/** A reply that answers a message: the manager's own settled words, not a card the server posted. */
export function answersMessages(message: ManagerMessage): message is Assistant {
  return message.kind === 'assistant' && !message.streaming && !message.taskReport && !message.automationReport && message.text.trim() !== '';
}

/** A message the recipient's session has been given, so a reply after it may answer it. */
export function reachedSession(message: ManagerMessage | undefined): boolean {
  if (message?.kind !== 'user') return false;
  const status = message.terminalDelivery?.status;
  return status === undefined || status === 'accepted' || status === 'delivered';
}

/** The held line the sender's session gets for a reply. */
export function replyLine(name: string, text: string): string {
  const trimmed = text.trim();
  return trimmed.length > REPLY_CLIP
    ? `Reply from ${name}: ${trimmed.slice(0, REPLY_CLIP)}… (cez manager messages ${name} for the rest)`
    : `Reply from ${name}: ${trimmed}`;
}

/** One line for a waiting approval card. */
export function cardSummary(action: ManagerActionRequest, reason?: string): string {
  const what = (() => {
    switch (action.type) {
      case 'merge-pr': return `merge #${action.number}${action.title ? ` ${action.title}` : ''} in ${action.projectId}`;
      case 'enable-automation': return `enable automation ${action.name ?? action.automationId} in ${action.projectId}`;
      case 'remove-artifact': return `remove ${action.label ?? action.artifactId} from ${action.projectId}`;
      case 'attach-project': return `attach ${action.projectId} (${action.access})`;
      case 'detach-project': return `detach ${action.projectId}`;
      case 'add-project': return `add project ${action.target}`;
      case 'add-job': return `add job ${action.name}`;
      case 'connector-call': return `call ${action.tool} on ${action.connectorName ?? action.connector}`;
    }
  })();
  return reason ? `${what}: ${reason}` : what;
}

/**
 * In `owner`'s chat, the messages `sender` sent it and the reply that answered each one: the first settled
 * reply after it.
 */
export function exchangeIn(messages: readonly ManagerMessage[], senderId: string, names: { sender: string; owner: string }): ManagerExchangeEntry[] {
  const sorted = [...messages].sort((a, b) => a.seq - b.seq);
  return sorted.flatMap((message, index) => {
    if (message.kind !== 'user' || message.from?.managerId !== senderId) return [];
    const sent: ManagerExchangeEntry = {
      messageId: message.id, at: message.at, from: names.sender, to: names.owner, text: managerOriginBody(message.text, message.from), reply: false,
    };
    const answer = reachedSession(message) ? sorted.slice(index + 1).find(answersMessages) : undefined;
    return answer
      ? [sent, { messageId: answer.id, at: answer.at, from: names.owner, to: names.sender, text: answer.text, reply: true }]
      : [sent];
  });
}
