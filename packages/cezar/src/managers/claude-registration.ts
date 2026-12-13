import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { managerAccessOf, type Manager } from '@open-mercato/cezar-contract';
import { z } from 'zod';
import { terminalOptOutFile } from './terminal-hook.ts';
import { mainProjectId } from './home.ts';

export const claudeCheckpoint = z.object({ binding: z.string(), session: z.uuid(), resumable: z.boolean() });
const registered = claudeCheckpoint.extend({ generation: z.string(), projectId: z.string(), root: z.string(), profile: z.string().optional() });

/** The last session a manager's Claude screen recorded: what **Continue last conversation** resumes (Task 14). */
export function registeredClaude(manager: Manager, dir: string, includeInactive = false) {
  // The Workspace manager's screen records no project.
  const mainId = manager.workspace ? '' : mainProjectId(manager);
  if ((manager.inactive && !includeInactive) || !manager.autonomous || mainId === undefined
    || (manager.runner && manager.runner !== 'claude')) return;
  let raw: string;
  try { raw = readFileSync(join(dir, 'terminal/claude-session.json'), 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
  // Older experiments only saved a resume ID. A manual launch upgrades that checkpoint.
  const result = registered.safeParse(JSON.parse(raw));
  if (!result.success) return;
  const saved = result.data;
  if (mainId !== saved.projectId || manager.agentProfile !== saved.profile || (mainId !== '' && managerAccessOf(manager, saved.projectId) !== 'write')
    || existsSync(terminalOptOutFile(saved.root))) return;
  return { ...saved, runner: 'claude' as const, sessionId: saved.session };
}
