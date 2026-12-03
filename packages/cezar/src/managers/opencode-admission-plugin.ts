import { readFile } from 'node:fs/promises';
import { request } from 'node:http';

interface SessionHooks {
  hook(event: 'prompt', handler: (prompt: { sessionID: string; messageID: string }) => Promise<void>): Promise<void>;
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

/** Runs in the native project service, which awaits this hook before admitting a prompt. */
export function managerSessionHook(pointer: string) {
  return {
    id: 'cezar.manager-session',
    async setup(ctx: { session: SessionHooks }) {
      await ctx.session.hook('prompt', async ({ sessionID, messageID }) => {
        let address: string;
        try { address = JSON.parse(await readFile(pointer, 'utf8')); }
        catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
        await notifyOpenCodeManager(address, sessionID, messageID);
      });
    },
  };
}
