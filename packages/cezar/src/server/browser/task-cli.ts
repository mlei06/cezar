import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { projectBrowserActionSchema, projectBrowserCreateSchema, projectBrowserNavigateSchema, projectBrowserSessionParamsSchema } from '@open-mercato/cezar-contract';

const USAGE = 'cezar browser list | start <name> [url] | navigate <session> <url> | inspect <session> | click <session> <selector> | type <session> <selector> <text> | tabs <session> | new-tab <session> [url] | select-tab <session> <tab> | screenshot <session> [output.png] | close <session>';

export async function runProjectBrowserCommand(args: string[], env: NodeJS.ProcessEnv = process.env, io = { fetch, log: console.log, error: console.error }): Promise<number> {
  const [command, first, second, third] = args;
  if (!command || command === '--help') { io.log(USAGE); return 0; }
  const usage = () => { io.error(USAGE); return 1; };
  const match = { list: [1], start: [2, 3], navigate: [3], inspect: [2], click: [3], type: [4], tabs: [2], 'new-tab': [2, 3], 'select-tab': [3], screenshot: [2, 3], close: [2] };
  if (!Object.hasOwn(match, command) || !match[command as keyof typeof match].includes(args.length)) return usage();

  if (!env.CEZ_API_URL || !env.CEZ_PROJECT_ID || !env.CEZ_BROWSER_CAPABILITY) {
    io.error('Browser commands require an active Cezar task browser grant.');
    return 2;
  }
  try {
    const base = new URL(env.CEZ_API_URL);
    if (base.protocol !== 'http:' || !['localhost', '127.0.0.1', '[::1]'].includes(base.hostname) || base.username || base.password) {
      io.error('Browser commands require the loopback cockpit.');
      return 2;
    }
    const path = `${base.origin}/api/v1/p/${encodeURIComponent(env.CEZ_PROJECT_ID)}/browser-sessions`;
    let url = path;
    let body: unknown;
    let method = 'GET';
    if (command === 'start') {
      body = projectBrowserCreateSchema.parse({ name: first, url: second });
      method = 'POST';
    } else if (command !== 'list') {
      const { sessionId } = projectBrowserSessionParamsSchema.parse({ sessionId: first });
      url = `${path}/${sessionId}`;
      if (command === 'close') method = 'DELETE';
      else if (command === 'screenshot') url += '/screenshot';
      else {
        method = 'POST';
        if (command === 'navigate') {
          url += '/navigate';
          body = projectBrowserNavigateSchema.parse({ url: second });
        } else {
          url += '/action';
          const payload = command === 'click' ? { selector: second }
            : command === 'type' ? { selector: second, text: third }
              : command === 'new-tab' ? { url: second }
                : command === 'select-tab' ? { tabId: second } : {};
          body = projectBrowserActionSchema.parse({ kind: command, ...payload });
        }
      }
    }
    const response = await io.fetch(url, {
      method, redirect: 'error', signal: AbortSignal.timeout(45_000),
      headers: { Authorization: `Bearer ${env.CEZ_BROWSER_CAPABILITY}`, 'Content-Type': 'application/json' },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    if (!response.ok) {
      const error = await response.json().catch(() => ({})) as { error?: string };
      io.error(error.error ?? `Browser request failed (HTTP ${response.status}).`);
      return 2;
    }
    if (command === 'screenshot') {
      if (!second && !env.CEZ_ARTIFACTS_DIR) {
        io.error('Choose a screenshot output path.');
        return 1;
      }
      const path = resolve(second ?? join(env.CEZ_ARTIFACTS_DIR!, `browser-${first}.png`));
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, new Uint8Array(await response.arrayBuffer()));
      io.log(path);
    } else {
      io.log(JSON.stringify(await response.json(), null, 2));
    }
    return 0;
  } catch (error) {
    if (error instanceof Error && error.name === 'ZodError') return usage();
    io.error('Browser command failed. Check the cockpit and output path.');
    return 2;
  }
}
