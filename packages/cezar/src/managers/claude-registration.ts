import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { managerAccessOf, type Manager } from '@open-mercato/cezar-contract';
import { z } from 'zod';
import { terminalOptOutFile } from './terminal-hook.ts';
import { mainProjectId } from './home.ts';
import type { ManagerStore } from './store.ts';
import { terminalWakeEnabled } from './terminal-wake.ts';

export const claudeCheckpoint = z.object({ binding: z.string(), session: z.uuid(), resumable: z.boolean() });
const registered = claudeCheckpoint.extend({ generation: z.string(), projectId: z.string(), root: z.string(), profile: z.string().optional() });

/** Unattended recovery requires a session recorded by a previous project terminal. */
export function registeredClaude(manager: Manager, dir: string, includeInactive = false) {
  const mainId = mainProjectId(manager);
  if ((manager.inactive && !includeInactive) || !manager.autonomous || mainId === undefined
    || (manager.runner && manager.runner !== 'claude')) return;
  let raw: string;
  try { raw = readFileSync(join(dir, 'terminal/claude-session.json'), 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
  // Older experiments only saved a resume ID. A manual launch upgrades that checkpoint.
  const result = registered.safeParse(JSON.parse(raw));
  if (!result.success) return;
  const saved = result.data;
  if (mainId !== saved.projectId || manager.agentProfile !== saved.profile || managerAccessOf(manager, saved.projectId) !== 'write'
    || existsSync(terminalOptOutFile(saved.root))) return;
  return { ...saved, runner: 'claude' as const, sessionId: saved.session };
}

export function pendingClaude(manager: Manager, store: ManagerStore) {
  const saved = registeredClaude(manager, store.dir(manager.id));
  if (!saved?.resumable) return;
  const state = store.state(manager.id);
  const wake = state.terminalWake;
  if (wake?.generation.startsWith(saved.binding) && wake.status !== 'uncertain' && terminalWakeEnabled(manager, wake)) return saved;
  if (!wake && manager.followUp !== false && state.followups.length) return saved;
  if (store.messages(manager.id).some(m => m.kind === 'user' && m.terminalDelivery?.generation?.startsWith(saved.binding)
    && (m.terminalDelivery.status === 'queued' || m.terminalDelivery.status === 'accepted'))) return saved;
}
