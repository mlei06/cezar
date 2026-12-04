import { resolve } from 'node:path';
import { cezarHomeDir } from '../paths.ts';
import { localCockpitOrigin } from '../workspace/local-cockpit.ts';
import { terminalRecoveryArgs } from './terminal-options.ts';

/** A running cockpit can resolve the enrolled root and start its own terminal in one request. */
export async function openShellTerminal(args: string[]) {
  const env = process.env;
  if (process.platform !== 'linux' || !process.stdin.isTTY || !process.stdout.isTTY || !terminalRecoveryArgs(args)
    || env.CEZ_TASK_ID || env.CEZ_RUN_ID || env.CEZ_MANAGER_ID || env.CODEX_THREAD_ID || env.CLAUDECODE || env.OPENCODE_SESSION_ID) return;
  const origin = await localCockpitOrigin(env);
  if (!origin) return;
  const [response, viewer] = await Promise.all([
    fetch(new URL('/api/v1/workspace/managers/connect-project-terminal', origin), {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ home: resolve(cezarHomeDir()), root: process.cwd(), codexArgs: args }),
      redirect: 'error', signal: AbortSignal.timeout(15000),
    }).catch((error: unknown) => {
      if (error instanceof Error && (error.cause as NodeJS.ErrnoException | undefined)?.code === 'ECONNREFUSED') return;
      throw error;
    }), import('./terminal-attach.ts'),
  ]);
  if (!response || response.status === 404 || response.status === 409) return;
  if (!response.ok) throw new Error(`The cockpit could not open the project terminal (HTTP ${response.status}).`);
  return viewer.attachLocatedTerminal(origin, await response.json(), args);
}
