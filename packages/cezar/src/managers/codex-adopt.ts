import { readdirSync, readFileSync, realpathSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { terminalProject } from './terminal-cli.ts';

/**
 * A plain `codex` typed in a manager's home becomes that manager (spec 2026-12-08-terminal-only-managers § Folder hooks).
 * Codex runs hooks inside its shared app-server daemon, at the start of a thread's first turn, so the hook
 * names the thread and the TUI is found by its working folder.
 */

export const codexAdoptRequest = z.discriminatedUnion('action', [
  // `pids`: the interactive `codex` processes working in the home; the cockpit picks the thread's own.
  z.object({ action: z.literal('adopt'), session: z.uuid(), cwd: z.string().max(4096), pids: z.array(z.int().positive()).max(32),
    source: z.string().max(40).optional(), readopt: z.boolean().optional() }),
  // The hook printed the recap: its held items reached the session.
  z.object({ action: z.literal('recap'), session: z.uuid(), generation: z.uuid() }),
]);
export type CodexAdoptRequest = z.infer<typeof codexAdoptRequest>;
export type CodexAdoptInput = Extract<CodexAdoptRequest, { action: 'adopt' }>;
export type CodexAdoptReply = { generation?: string; text?: string; ready?: false; notice?: string };

const reply = z.object({ generation: z.uuid().optional(), text: z.string().optional(), ready: z.boolean().optional(), notice: z.string().optional() });
const ADOPT_MS = 8000;
const CLOCK_TICKS = 100;

/** Interactive `codex` processes whose working folder is `root`. The daemon is excluded: it runs every session's hooks. */
export function codexTuiPids(root: string): number[] {
  const pids: number[] = [];
  for (const name of readdirSync('/proc')) {
    if (!/^\d+$/.test(name)) continue;
    try {
      if (readFileSync(`/proc/${name}/comm`, 'utf8').trim() !== 'codex') continue;
      if (readFileSync(`/proc/${name}/cmdline`, 'utf8').split('\0').includes('app-server')) continue;
      if (realpathSync(`/proc/${name}/cwd`) === root) pids.push(Number(name));
    } catch { /* gone, or another user's */ }
  }
  return pids;
}

/** When `pid` started, in epoch milliseconds. */
function startedAt(pid: number): number | undefined {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const ticks = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]);
    const boot = Number(/^btime (\d+)$/m.exec(readFileSync('/proc/stat', 'utf8'))?.[1]);
    return Number.isFinite(ticks) && boot ? boot * 1000 + ticks * 1000 / CLOCK_TICKS : undefined;
  } catch { return undefined; }
}

/** The TUI that opened a thread created at `createdAt` (epoch seconds): the only one, else the latest started before it. */
export function threadTui(pids: readonly number[], createdAt: number): number | undefined {
  if (pids.length <= 1) return pids[0];
  const before = pids.flatMap((pid) => {
    const at = startedAt(pid);
    return at !== undefined && at <= createdAt * 1000 + 1000 ? [{ pid, at }] : [];
  });
  return before.sort((a, b) => b.at - a.at)[0]?.pid;
}

async function post(origin: string, managerId: string, body: CodexAdoptRequest): Promise<z.infer<typeof reply> | undefined> {
  const url = new URL('/api/v1/workspace/managers/' + encodeURIComponent(managerId) + '/codex-adopt', origin);
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    signal: AbortSignal.timeout(ADOPT_MS), redirect: 'error' });
  return res.ok ? reply.parse(await res.json()) : undefined;
}

/**
 * `manager terminal context`, Codex's SessionStart in the home (rules 4, 5a, 5b): this session becomes the manager
 * and gets the recap as its context, or learns why it is not. A Start launch goes through here too.
 */
export async function codexSessionStart(input: { session_id: string; cwd: string; source?: string },
  options: { pids?: (root: string) => number[] } = {}): Promise<number> {
  if (process.env.CEZ_TASK_ID || process.env.CEZ_RUN_ID) return 0;
  const project = await terminalProject(input.cwd).catch(() => undefined);
  // A subfolder, a task worktree or another folder: nothing to do.
  if (!project?.project) return 0;
  const { runningCockpit, sessionStart } = await import('./claude-bridge.ts');
  const origin = await runningCockpit();
  if (!origin) {
    const notice = `Cezar isn't running, so this session is not the ${project.manager.name} manager. Start Cezar and relaunch.`;
    sessionStart(notice, notice);
    return 0;
  }
  const pids = (options.pids ?? codexTuiPids)(project.root);
  const id = project.manager.id;
  for (const wait of [0, 250, 750, 2000]) {
    if (wait) await delay(wait);
    // A lost reply is asked again: the cockpit answers the same session with the same unconfirmed recap.
    const result = await post(origin, id, { action: 'adopt', session: input.session_id, cwd: project.root, pids, source: input.source })
      .catch((): z.infer<typeof reply> => ({ ready: false }));
    if (result?.notice) sessionStart(result.notice, result.notice);
    if (!result || result.notice) return 0;
    if (result.ready === false) continue;
    if (!result.text || !result.generation) return 0;
    sessionStart(result.text);
    // Printed: its held items reached the session, and only this confirmation acknowledges them.
    await post(origin, id, { action: 'recap', session: input.session_id, generation: result.generation }).catch(() => undefined);
    return 0;
  }
  console.error('Cezar could not verify the foreground Codex session.');
  return 1;
}

/** A turn hook of the adopted session after a cockpit restart: the cockpit takes the session's lease back, with no recap. */
export async function readoptCodexSession(managerId: string, session: string, root: string, options: { pids?: (root: string) => number[] } = {}) {
  const { runningCockpit } = await import('./claude-bridge.ts');
  const origin = await runningCockpit();
  if (!origin) return;
  await post(origin, managerId, { action: 'adopt', session, cwd: root, pids: (options.pids ?? codexTuiPids)(root), readopt: true }).catch(() => undefined);
}
