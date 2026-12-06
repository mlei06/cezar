import { readFile } from 'node:fs/promises';
import { request } from 'node:http';

interface SessionHooks {
  hook(event: 'prompt', handler: (prompt: { sessionID: string; messageID: string }) => Promise<void>): Promise<void>;
  hook(event: 'experimental.idle', handler: (idle: { sessionID: string; background?: unknown[] }) => Promise<void>): Promise<void>;
  synthetic(input: { sessionID: string; text: string }): Promise<unknown>;
}
interface ToolHooks {
  hook(event: 'execute.before', handler: (call: { tool: string; sessionID: string }) => Promise<void>): Promise<void>;
}

export function notifyOpenCodeManager(address: string, sessionID: string, messageID: string) {
  return new Promise<void>((resolve, reject) => {
    const req = request({ socketPath: address, method: 'POST', path: '/' + sessionID + '/' + messageID }, res => {
      res.resume();
      if (res.statusCode === 204) resolve();
      else reject(new Error('Cezar could not restore the project manager.'));
    });
    req.on('error', error => {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ECONNREFUSED') resolve();
      else reject(error);
    });
    req.setTimeout(15_000, () => req.destroy(new Error('Cezar manager reset timed out.')));
    req.end();
  });
}

/** The push back for a question or a turn end, or undefined to allow. Any failure allows, so a broken check never traps the manager. */
export async function checkOpenCodeManager(pointer: string, sessionID: string, kind: 'question' | 'idle') {
  let address: string;
  try { address = JSON.parse(await readFile(pointer, 'utf8')); } catch { return; }
  return new Promise<string | undefined>(resolve => {
    const req = request({ socketPath: address, method: 'POST', path: '/' + sessionID + '/' + kind }, res => {
      const chunks: Buffer[] = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve(res.statusCode === 200 ? Buffer.concat(chunks).toString('utf8') || undefined : undefined));
      res.on('error', () => resolve(undefined));
    });
    req.on('error', () => resolve(undefined));
    req.setTimeout(15_000, () => req.destroy());
    req.end();
  });
}

/** Runs in the native project service, which awaits this hook before admitting a prompt. */
export function managerSessionHook(pointer: string) {
  return {
    id: 'cezar.manager-session',
    async setup(ctx: { session: SessionHooks; tool: ToolHooks }) {
      await ctx.session.hook('prompt', async ({ sessionID, messageID }) => {
        let address: string;
        try { address = JSON.parse(await readFile(pointer, 'utf8')); }
        catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
        await notifyOpenCodeManager(address, sessionID, messageID);
      });
      // The question and idle hooks are newer OpenCode events. Without them the manager loses only these checks, never prompt admission.
      const optional = async (register: () => Promise<void>) => { try { await register(); } catch { /* not supported by this OpenCode */ } };
      // A throw here fails the tool call, and OpenCode hands the message to the model as the tool error.
      await optional(() => ctx.tool.hook('execute.before', async ({ tool, sessionID }) => {
        if (tool !== 'question') return;
        const reason = await checkOpenCodeManager(pointer, sessionID, 'question');
        if (reason) throw new Error(reason);
      }));
      // OpenCode cannot block a turn end. A synthetic message added while idle resumes the same execution instead.
      await optional(() => ctx.session.hook('experimental.idle', async ({ sessionID, background }) => {
        if (background?.length) return;
        const reason = await checkOpenCodeManager(pointer, sessionID, 'idle');
        if (reason) await ctx.session.synthetic({ sessionID, text: reason }).catch(() => undefined);
      }));
    },
  };
}
