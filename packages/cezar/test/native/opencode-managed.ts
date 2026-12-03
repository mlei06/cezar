// Driven by opencode-terminal.py inside its private network namespace and disposable home.
import { createInterface } from 'node:readline';
import { prepareOpenCodeTerminal } from '../../src/managers/opencode-terminal.ts';

const terminal = await prepareOpenCodeTerminal({ cwd: process.cwd(), role: 'Role marker ORIOLE', title: 'Managed fixture', model: 'fixture/fixture' });
console.log(JSON.stringify({ sessionId: terminal.sessionId, program: terminal.program, env: terminal.env }));
try {
  for await (const line of createInterface({ input: process.stdin })) {
    const op = JSON.parse(line);
    try {
      const value = op === 'messages' ? await terminal.messages() : await terminal.deliver(op);
      console.log(JSON.stringify({ value }));
    } catch (error) {
      console.log(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
    }
  }
} finally {
  await terminal.close();
}
