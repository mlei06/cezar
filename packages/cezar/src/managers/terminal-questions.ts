// Mirrors a Codex terminal's native questions into cockpit cards over HTTP.
// The proxy runs in the cockpit or in the CLI process, so it never calls the engine directly.
import {
  managerTerminalAnswerResponseSchema, managerTerminalQuestionResponseSchema,
  type ManagerAsk, type ManagerTerminalAnswers,
} from '@open-mercato/cezar-contract';

export interface TerminalQuestionMirror {
  /** Opens the card. False when no cockpit is reachable or it refused this terminal. */
  open(threadId: string, requestId: string, questions: ManagerAsk['questions']): Promise<boolean>;
  /** One long poll: the answers, `pending` to poll again, or `closed`. Throws when the cockpit cannot be reached. */
  answer(requestId: string, signal: AbortSignal): Promise<ManagerTerminalAnswers | 'pending' | 'closed'>;
  close(requestId: string): Promise<void>;
}

const POLL_TIMEOUT_MS = 30_000;

export function cockpitQuestionMirror(origin: () => Promise<string | undefined>, managerId: string, generation: string): TerminalQuestionMirror {
  // One cockpit per question: the card lives where it was opened.
  const origins = new Map<string, string>();
  const path = `/api/v1/workspace/managers/${encodeURIComponent(managerId)}/terminal-questions`;
  const questionUrl = (requestId: string, suffix = '') => {
    const target = new URL(`${path}/${encodeURIComponent(requestId)}${suffix}`, origins.get(requestId));
    target.search = new URLSearchParams({ generation }).toString();
    return target;
  };
  return {
    async open(threadId, requestId, questions) {
      const found = await origin().catch(() => undefined);
      if (!found) return false;
      origins.set(requestId, found);
      const response = await fetch(new URL(path, found), {
        method: 'POST', headers: { 'content-type': 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(5000),
        body: JSON.stringify({ generation, threadId, requestId, questions }),
      }).catch(() => undefined);
      const opened = response?.ok === true && managerTerminalQuestionResponseSchema.safeParse(await response.json().catch(() => undefined)).success;
      if (!opened) origins.delete(requestId);
      return opened;
    },
    async answer(requestId, signal) {
      if (!origins.has(requestId)) return 'closed';
      const response = await fetch(questionUrl(requestId, '/answer'), { redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(POLL_TIMEOUT_MS)]) });
      if (response.status === 204) return 'pending';
      if (response.status === 200) {
        const body = managerTerminalAnswerResponseSchema.safeParse(await response.json());
        if (body.success) return body.data.answers;
      }
      // 409 and 410 are final; anything else is a cockpit that may come back.
      if (response.status === 409 || response.status === 410 || response.status === 404) return 'closed';
      throw new Error(`The cockpit answered HTTP ${response.status}.`);
    },
    async close(requestId) {
      if (!origins.has(requestId)) return;
      await fetch(questionUrl(requestId), { method: 'DELETE', redirect: 'error', signal: AbortSignal.timeout(5000) }).catch(() => undefined);
      origins.delete(requestId);
    },
  };
}
