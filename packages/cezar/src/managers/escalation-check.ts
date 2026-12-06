// Decides whether to push a delivering manager back before it asks the client or ends a turn on a question.
// Turn-end behavior follows Firstmate's turn-end guard (commit 23e5584714e6765cc223a1740d385d0e85f8ad8e, MIT).
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { atomicWriteJsonSync } from '../workspace/config.ts';
import { modeLine, readPlanMode } from './plan-mode.ts';

export const ESCALATION_MESSAGE = `Proceed with this question only if you are planning with the client and genuinely need their opinion or choice. If you are implementing, the client is long gone and will not be there to answer. If the client comes back and finds you stalled on something you had the ability to resolve, that is an absolute failure. Ask as many questions as you need during planning with the client: that is when it is your job to make their wants and needs clear and to resolve future blockers up front.

Example of a past failure: a manager blocked a production upgrade waiting for the client to provide a verified production backup mechanism, while it had SSH credentials to the production VM. Its job was to use its secrets and full access to check whether production had a backup mechanism. If not, it should have overseen building one with best practices, documented it in the repo, and left the client a note to read when they return. Then it should have carried out the upgrade.

To resolve it yourself, load \`escalate-to-client\`.`;

export type CheckDecision = { allow: true } | { allow: false; reason: string };

interface TurnInput { dataDir: string; managerId: string; stateDir: string; turnKey: string }
interface TurnState { question?: true; turnEnd?: true }

const ALLOW: CheckDecision = { allow: true };
const STATE_MAX_AGE_MS = 24 * 3600 * 1000;

function statePath(stateDir: string, turnKey: string): string {
  return join(stateDir, `escalation-${createHash('sha256').update(turnKey).digest('hex')}.json`);
}

// Turns are short; stale files are only clutter, so a failed prune never matters.
function pruneOldState(stateDir: string): void {
  try {
    const cutoff = Date.now() - STATE_MAX_AGE_MS;
    for (const name of readdirSync(stateDir)) {
      if (!/^escalation-.*\.json$/.test(name)) continue;
      try {
        const path = join(stateDir, name);
        if (statSync(path).mtimeMs < cutoff) unlinkSync(path);
      } catch { /* raced or unreadable: leave it */ }
    }
  } catch { /* no state dir yet */ }
}

// Throws on corrupt or unreadable state so the caller allows; only a missing file reads as a fresh turn.
function readState(path: string): TurnState {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw error;
  }
  const parsed: unknown = JSON.parse(text);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('bad escalation state');
  return parsed as TurnState;
}

// Pushes back once per turn per check. If the mark cannot be saved, allow rather than push back forever.
function pushBackOnce(input: TurnInput, key: keyof TurnState): CheckDecision {
  try {
    pruneOldState(input.stateDir);
    const mode = readPlanMode(input.dataDir, input.managerId);
    if (mode.approved.length === 0) return ALLOW;
    const path = statePath(input.stateDir, input.turnKey);
    const state = readState(path);
    if (state[key]) return ALLOW;
    atomicWriteJsonSync(path, { ...state, [key]: true });
    return { allow: false, reason: `${modeLine(mode)}\n\n${ESCALATION_MESSAGE}` };
  } catch {
    return ALLOW;
  }
}

export function questionCheck(input: TurnInput): CheckDecision {
  return pushBackOnce(input, 'question');
}

export function turnEndCheck(input: TurnInput & { lastMessage?: string; continued?: boolean }): CheckDecision {
  if (input.continued === true || !waitsOnClient(input.lastMessage)) return ALLOW;
  return pushBackOnce(input, 'turnEnd');
}

const ASKS_CLIENT = /\b(please|could you|can you|would you|will you|need you to|need (?:the )?(?:client|user) to|waiting (?:on|for) (?:you|the (?:client|user)))\b/i;
const CLIENT_ACTION = /\b(provide|confirm|approve|choose|decide|pick|share|send)\b/i;
// "Let me know if you want more" closes a finished delivery, so only a decision frame counts.
const LET_ME_KNOW = /\blet me know (?:which|whether|what|where|when|how)\b/i;
// A sentence that opens by asking for the client's reply ("Reply "offline" or "online" and I'll run it").
const REPLY_TO_ME = /(?:^|[.!:,]\s+)(?:just\s+|please\s+)?(?:reply|respond|answer\b|tell me (?:which|whether|what|where|when|how)\b)/i;
// "Nothing runs until you choose", "as soon as you say", "I'm waiting for your choice" hold the work for the client.
const UNTIL_CLIENT = /\b(?:until|once|when|whenever|as soon as|after) you(?:'ve| have)? (?:tell|let|decided?|chosen|choose|confirm|reply|answer|approve|say|pick|send|give|get back)\b|\b(?:waiting|holding) (?:on|for) (?:you|your)\b/i;

/** True when the last paragraph asks the client something or asks them to act. */
export function waitsOnClient(text: string | undefined): boolean {
  const paragraphs = (text ?? '').split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  const last = paragraphs[paragraphs.length - 1];
  if (last === undefined) return false;
  // Closing quotes, brackets and emphasis can follow the question mark; a backtick means a literal `?`.
  if (/\?[\s"')\]*_]*$/.test(last)) return true;
  return LET_ME_KNOW.test(last) || REPLY_TO_ME.test(last) || UNTIL_CLIENT.test(last) || (ASKS_CLIENT.test(last) && CLIENT_ACTION.test(last));
}
