import { createRoot, createRenderEffect, on } from 'solid-js';
import { realpath } from 'node:fs/promises';
import { createServer } from 'node:http';
import { notifyOpenCodeManager } from '../opencode-admission-plugin.ts';

interface TuiContext {
  options: { socket: string; sessionId: string; cwd: string; resetSocket?: string };
  ui: { router: { current(): { type: string; sessionID?: string } } };
  data?: {
    session: { creating?(id: string): boolean; pending: { list(id: string): readonly { id: string }[] } };
    on(type: 'session.created', receive: (event: { data: { sessionID: string } }) => void): () => void;
  };
  client: { session: {
    get(input: { sessionID: string }): Promise<{ location: { directory: string } }>;
    prompt(input: { sessionID: string; id: string; text: string }): Promise<unknown> } };
}

// The native client checks its own foreground route at the point of submission.
export default {
  id: 'cezar.managed-terminal',
  setup(ctx: TuiContext) {
    const { socket, sessionId, cwd } = ctx.options;
    let candidate: { from: string; to: string; proof: 'creation' | { message: string } } | undefined;
    const resetSocket = ctx.options.resetSocket;
    const disposeObserver = resetSocket && createRoot(dispose => {
      let from: string | undefined;
      createRenderEffect(on(() => {
        const route = ctx.ui.router.current();
        return route.type === 'session' ? route.sessionID : route.type;
      }, (route, previous) => {
        candidate = undefined;
        if (route === 'home') from = previous;
        else if (previous === 'home' && from?.startsWith('ses_') && route?.startsWith('ses_')) {
          // The native composer creates its session before the server sees a slash command.
          if (ctx.data?.session.creating?.(route)) candidate = { from, to: route, proof: 'creation' };
          else {
            const pending = ctx.data?.session.pending.list(route);
            if (pending?.length === 1) candidate = { from, to: route, proof: { message: pending[0]!.id } };
          }
        }
      }));
      return dispose;
    });
    let retryCreated: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = resetSocket && ctx.data?.on('session.created', event => {
      const created = candidate;
      if (created?.proof !== 'creation' || created.to !== event.data.sessionID) return;
      // A command can finish without prompting the parent. Retry a temporary cockpit
      // failure only while the user is still looking at this same new conversation.
      const notify = () => {
        if (candidate !== created) return;
        void notifyOpenCodeManager(resetSocket, created.to, 'created').catch(() => {
          if (candidate === created) retryCreated = setTimeout(notify, 2000);
        });
      };
      notify();
    });
    const ownsRoute = async (sessionId: string) => {
      const session = await ctx.client.session.get({ sessionID: sessionId });
      const root = await realpath(session.location.directory);
      const route = ctx.ui.router.current();
      return root === cwd && route.type === 'session' && route.sessionID === sessionId;
    };
    const server = createServer(async (req, res) => {
      try {
        const [, action, expected, to, message] = (req.url ?? '').split('/');
        if (req.method === 'GET' && action === 'candidate') {
          const route = ctx.ui.router.current();
          const matches = candidate && candidate.from === expected && candidate.to === to
            && route.type === 'session' && route.sessionID === to && (candidate.proof === 'creation'
              || (candidate.proof.message === message && ctx.data?.session.pending.list(candidate.to).some(m => m.id === message)));
          res.writeHead(matches ? 204 : 409).end();
          return;
        }
        if (req.method === 'GET' && action === 'foreground') {
          res.writeHead(await ownsRoute(expected ?? sessionId) ? 204 : 409).end();
          return;
        }
        if (req.method !== 'POST' || action !== 'prompt') {
          res.writeHead(404).end();
          return;
        }
        let body = '';
        req.setEncoding('utf8');
        for await (const chunk of req) {
          body += chunk;
          if (body.length > 1_000_000) throw new Error('Message too large.');
        }
        const input: unknown = JSON.parse(body);
        if (!input || typeof input !== 'object' || !('id' in input) || typeof input.id !== 'string'
          || !('text' in input) || typeof input.text !== 'string') throw new Error('Invalid message.');
        if (!await ownsRoute(expected ?? sessionId)) {
          res.writeHead(409).end('The managed OpenCode session is not in the foreground.');
          return;
        }
        const receipt = await ctx.client.session.prompt({ sessionID: expected ?? sessionId, id: input.id, text: input.text });
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(receipt));
      } catch {
        res.writeHead(502).end('OpenCode did not confirm delivery.');
      }
    });
    server.on('error', () => server.close());
    server.listen(socket);
    return () => {
      candidate = undefined;
      clearTimeout(retryCreated);
      if (unsubscribe) unsubscribe();
      if (disposeObserver) disposeObserver();
      server.close();
    };
  },
};
