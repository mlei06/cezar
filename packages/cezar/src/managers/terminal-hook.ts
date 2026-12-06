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

export type TerminalHookCommand = 'context' | 'pretool' | 'stop';

export function hookCommand(command: TerminalHookCommand = 'context') {
  return `CEZ_HOME=${shellQuote(cezarHomeDir())} ${commandPrefix().map(shellQuote).join(' ')} manager terminal ${command}`;
}

/** The project hook groups Cezar owns in `.codex/hooks.json`, keyed by Codex hook event. */
type OwnedHookGroup = { matcher?: string; hooks: [{ type: 'command'; command: string }] };

export function terminalHookGroups(): Record<'SessionStart' | 'PreToolUse' | 'Stop', OwnedHookGroup> {
  return {
    SessionStart: { hooks: [{ type: 'command', command: hookCommand('context') }] },
    PreToolUse: { matcher: 'request_user_input', hooks: [{ type: 'command', command: hookCommand('pretool') }] },
    Stop: { hooks: [{ type: 'command', command: hookCommand('stop') }] },
  };
}

export function hasTerminalHook(root: string): boolean {
  try {
    const settings = z.object({ hooks: z.object({ SessionStart: z.array(z.object({ hooks: z.array(z.unknown()) })) }) })
      .parse(JSON.parse(readFileSync(join(root, '.codex', 'hooks.json'), 'utf8')));
    const owned = z.object({ type: z.literal('command'), command: z.literal(hookCommand()) });
    return settings.hooks.SessionStart.some(group => group.hooks.some(hook => owned.safeParse(hook).success));
  } catch { return false; }
}

/** Codex's sandbox denies every socket, loopback included, so the manager's wrapper runs outside it.
 *  Only this exact path is exempt, the Codex twin of #2258; `.codex/` is read-only inside the sandbox. */
export function codexToolRulesFile(root: string) {
  return join(root, '.codex', 'rules', 'cezar.rules');
}

export function codexToolRule(toolPath: string) {
  if (/[\0-\x1f"\\]/.test(toolPath)) throw new Error('The manager command path cannot be written as a Codex rule.');
  return `# Written by cezar: lets this project's manager reach the local cockpit.\nprefix_rule(pattern=["${toolPath}"], decision="allow")\n`;
}
