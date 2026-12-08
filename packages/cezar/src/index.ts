#!/usr/bin/env node
import { guardChildProcessKill } from './core/child-kill-guard.ts';

guardChildProcessKill();

try {
  if (process.argv[2] === 'manager' && process.argv[3] === 'terminal') {
    const args = process.argv.slice(4);
    const attached = args[0] === 'auto' && await (await import('./managers/terminal-shell.ts')).openShellTerminal(args.slice(1));
    if (typeof attached === 'number') process.exitCode = attached;
    else {
      const { runTerminalCommand } = await import('./managers/terminal-cli.ts');
      process.exitCode = await runTerminalCommand(attached === 'ordinary' ? ['ordinary-codex', ...args.slice(1)] : args);
    }
  } else if (process.argv[2] === 'manager' && process.argv[3] === 'hook' && process.argv[4] === 'claude') {
    const { runClaudeHook } = await import('./managers/claude-bridge.ts');
    process.exitCode = await runClaudeHook(process.argv.slice(5));
  } else {
    const { main } = await import('./cli.ts');
    await main();
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
