#!/usr/bin/env node
import { guardChildProcessKill } from './core/child-kill-guard.ts';

guardChildProcessKill();

try {
  if (process.argv[2] === 'manager' && process.argv[3] === 'terminal') {
    const { runTerminalCommand } = await import('./managers/terminal-cli.ts');
    process.exitCode = await runTerminalCommand(process.argv.slice(4));
  } else {
    const { main } = await import('./cli.ts');
    await main();
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
