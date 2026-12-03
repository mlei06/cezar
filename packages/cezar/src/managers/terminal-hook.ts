import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { shellQuote } from '../core/shell-env.ts';
import { cezarHomeDir } from '../paths.ts';

const entrypoint = fileURLToPath(new URL(import.meta.url.endsWith('.ts') ? '../index.ts' : '../index.js', import.meta.url));

export function terminalOptOutFile(root: string) {
  return join(cezarHomeDir(), 'terminal-opt-outs', createHash('sha256').update(root).digest('hex') + '.json');
}

export function commandPrefix() {
  // Only the tsx loader is needed to run the source checkout. Other execArgv belong to the parent.
  return [process.execPath, ...(entrypoint.endsWith('.ts') ? ['--import', import.meta.resolve('tsx')] : []), entrypoint];
}

export function terminalScreenProgram(managerId: string, options: string[] = []) {
  const [file, ...args] = commandPrefix();
  return { file: file!, args: [...args, 'manager', 'terminal', 'screen', managerId, ...options] };
}

export function terminalRecoveryProgram(generation: string) {
  const [file, ...args] = commandPrefix();
  return { file: file!, args: [...args, 'manager', 'terminal', 'recover', generation] };
}

export function hookCommand() {
  return `CEZ_HOME=${shellQuote(cezarHomeDir())} ${commandPrefix().map(shellQuote).join(' ')} manager terminal context`;
}

export function hasTerminalHook(root: string): boolean {
  try {
    const settings = z.object({ hooks: z.object({ SessionStart: z.array(z.object({ hooks: z.array(z.unknown()) })) }) })
      .parse(JSON.parse(readFileSync(join(root, '.codex', 'hooks.json'), 'utf8')));
    const owned = z.object({ type: z.literal('command'), command: z.literal(hookCommand()) });
    return settings.hooks.SessionStart.some(group => group.hooks.some(hook => owned.safeParse(hook).success));
  } catch { return false; }
}
