// Loaded only in the disposable probe project. The gate makes typing during
// session creation reproducible without depending on machine speed.
import { appendFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

export default {
  id: 'cezar-terminal-probe',
  setup(ctx) {
    const root = process.env.CEZ_OPENCODE_PROBE;
    if (!root || process.cwd() !== join(root, 'project')) return;
    try {
      mkdirSync(join(root, 'claimed'));
    } catch (error) {
      if (error.code === 'EEXIST') return;
      throw error;
    }

    let binding = false;
    const bind = async () => {
      if (binding || ctx.ui.router.current().type !== 'home') return;
      binding = true;
      try {
        const session = await ctx.client.session.create({
          location: { directory: process.cwd() },
          title: 'Bound fixture',
        });
        await ctx.client.experimental.session.instructions.entry.put({
          sessionID: session.id, key: 'fixture-role', value: 'Role marker ORIOLE',
        });
        while (existsSync(join(root, 'hold-navigation'))) {
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
        ctx.ui.router.navigate({ type: 'session', sessionID: session.id });
        appendFileSync(join(root, 'bound.jsonl'), JSON.stringify(ctx.ui.router.current()) + '\n');
        binding = false;
      } catch (error) {
        appendFileSync(join(root, 'bound.jsonl'), JSON.stringify({ error: String(error) }) + '\n');
      }
    };
    void bind();
    const timer = setInterval(bind, 50);
    return () => clearInterval(timer);
  },
};
