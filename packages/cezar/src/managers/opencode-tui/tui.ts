import { realpath } from 'node:fs/promises';
import { createServer } from 'node:http';

interface TuiContext {
  options: { socket: string; sessionId: string; cwd: string };
  ui: { router: { current(): { type: string; sessionID?: string } } };
  client: { session: {
    get(input: { sessionID: string }): Promise<{ location: { directory: string } }>;
    prompt(input: { sessionID: string; id: string; text: string }): Promise<unknown> } };
}

// The native client checks its own foreground route at the point of submission.
export default {
  id: 'cezar.managed-terminal',
  setup(ctx: TuiContext) {
    const { socket, sessionId, cwd } = ctx.options;
    const ownsRoute = async () => {
      const session = await ctx.client.session.get({ sessionID: sessionId });
      const root = await realpath(session.location.directory);
      const route = ctx.ui.router.current();
      return root === cwd && route.type === 'session' && route.sessionID === sessionId;
    };
    const server = createServer(async (req, res) => {
      try {
        if (req.method === 'GET' && req.url === '/foreground') {
          res.writeHead(await ownsRoute() ? 204 : 409).end();
          return;
        }
        if (req.method !== 'POST' || req.url !== '/prompt') {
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
        if (!await ownsRoute()) {
          res.writeHead(409).end('The managed OpenCode session is not in the foreground.');
          return;
        }
        const receipt = await ctx.client.session.prompt({ sessionID: sessionId, id: input.id, text: input.text });
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(receipt));
      } catch {
        res.writeHead(502).end('OpenCode did not confirm delivery.');
      }
    });
    server.on('error', () => server.close());
    server.listen(socket);
    return () => server.close();
  },
};
