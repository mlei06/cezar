import { createHash } from 'node:crypto';
import type { ManagerAsk, ManagerMessage } from '@open-mercato/cezar-contract';
import { parseAskCloseMarkers, parseAskMarker, stripAskCloseMarkers, stripAskMarker, type AskCloseMarker } from '../core/ask.ts';
import { MANAGER_IMPORTANT } from './prompts.ts';
import type { ManagerStore } from './store.ts';

const IMPORTANT_LINE = new RegExp(`^\\s*${MANAGER_IMPORTANT}\\b[ \\t:]*(.*)(?:\\n|$)`, 'm');
export const HEADLINE_LIMIT = 140;

export interface Judged {
  text: string;
  important: boolean;
  headline?: string;
  ask?: ManagerAsk;
  /** `CEZ:ASK-CLOSE` lines, stripped from `text` (Questions inbox spec). */
  closes: AskCloseMarker[];
}

export function judged(raw: string): Judged {
  const closes = parseAskCloseMarkers(raw);
  // Before the ask parse: a close line after `CEZ:ASK` would end up in its JSON.
  const plain = closes.length > 0 ? stripAskCloseMarkers(raw) : raw;
  const ask = parseAskMarker(plain) ?? undefined;
  const body = ask ? stripAskMarker(plain) : plain;
  const match = IMPORTANT_LINE.exec(body);
  const headline = (match?.[1] ?? '').trim().slice(0, HEADLINE_LIMIT);
  return {
    text: (match ? body.replace(IMPORTANT_LINE, '') : body).trim(),
    important: match !== null,
    ...(headline ? { headline } : {}),
    ...(ask ? { ask } : {}),
    closes,
  };
}

export const judgedFields = ({ important, headline, ask }: Judged) => ({
  ...(important ? { important } : {}),
  ...(headline ? { headline } : {}),
  ...(ask ? { ask } : {}),
});

export function nativeMessageUnchanged(previous: ManagerMessage | undefined, text: string): boolean {
  if (previous?.kind === 'assistant') {
    if (previous.nativeReplyHash) return previous.nativeReplyHash === replyHash(text);
    if (previous.text !== text) return false;
    // Prior releases saved the literal markers. Only those rows need conversion on replay.
    const { ask, important, closes } = judged(text);
    return !ask && !important && closes.length === 0;
  }
  return previous?.kind === 'user' && previous.text === text;
}

const replyHash = (text: string) => createHash('sha256').update(text).digest('hex');

type Assistant = Extract<ManagerMessage, { kind: 'assistant' }>;

/** Revisiting a completed native turn must keep the client's answer and never alert twice. */
export function nativeReply(store: ManagerStore, id: string, input: Assistant) {
  const text = store.redactText(input.text);
  const nativeReplyHash = replyHash(text);
  const previous = store.message(id, input.id);
  if (previous?.kind === 'assistant' && previous.nativeReplyHash === nativeReplyHash) {
    if (input.turn !== 'job' || (previous.turn === 'job' && previous.jobName === input.jobName)) return;
    return { message: { ...previous, turn: input.turn, jobName: input.jobName }, judgement: judged(text), firstAttention: false };
  }
  const judgement = judged(text);
  const message: Assistant = {
    ...(previous?.kind === 'assistant' ? previous : {}), ...input, nativeReplyHash,
    text: judgement.ask || judgement.important || judgement.closes.length ? judgement.text : text,
    important: judgement.important || undefined, headline: judgement.headline, ask: judgement.ask,
  };
  const firstAttention = previous?.kind !== 'assistant' || (!previous.ask && !previous.important);
  return { message, judgement, firstAttention };
}
