import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, realpath, readFile, readlink, rename, symlink, unlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { cezarHomeDir } from '../paths.ts';
import { promisify } from 'node:util';
import { excludeFromGit } from '../skills-remote.ts';
import { atomicWriteJsonSync } from '../workspace/config.ts';

const relativeEntry = '.opencode/plugins/cezar-manager-session.ts';

export async function removeOpenCodeHook(root: string, stateDir?: string) {
  const entry = join(root, relativeEntry);
  const target = await readlink(entry).catch(() => undefined);
  if (!target || await realpath(dirname(entry)) !== dirname(entry)) return;
  const owner = dirname(target);
  if (stateDir ? owner !== stateDir : dirname(dirname(owner)) !== join(cezarHomeDir(), 'managers')) return;
  if (target === join(owner, 'opencode-session-hook.ts') && owner.endsWith('/terminal')) await unlink(entry);
}

// OpenCode loads project server hooks independently of the foreground TUI.
// Keep the checkout entry stable across restart. Only its owning cockpit can
// update the private address, and an offline project remains usable.
export async function openCodeResetHook(root: string, stateDir: string, socket: string,
  admit: (session: string, message: string) => Promise<void>,
  check?: (session: string, kind: 'question' | 'idle') => Promise<string | undefined>) {
  const plugins = join(root, '.opencode', 'plugins');
  const target = join(stateDir, 'opencode-session-hook.ts');
  const pointer = join(stateDir, 'opencode-reset-socket.json');
  const entry = join(root, relativeEntry);
  const server = createServer(async (req, res) => {
    const asked = /^\/(ses_[\w-]+)\/(question|idle)$/.exec(req.url ?? '');
    if (req.method === 'POST' && asked) {
      // 204 allows; a failed check allows too.
      const reason = await check?.(asked[1]!, asked[2] as 'question' | 'idle').catch(() => undefined);
      if (reason) res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' }).end(reason);
      else res.writeHead(204).end();
      return;
    }
    const match = /^\/(ses_[\w-]+)\/(created|msg_[\w-]+)$/.exec(req.url ?? '');
    if (req.method !== 'POST' || !match) { res.writeHead(404).end(); return; }
    try {
      await admit(match[1]!, match[2]!);
      res.writeHead(204).end();
    } catch { res.writeHead(503).end(); }
  });
  const close = async () => {
    server.close();
    const owner = await readFile(pointer, 'utf8').catch(() => '');
    if (owner.trim() !== JSON.stringify(socket)) return;
    await removeOpenCodeHook(root, stateDir);
    await unlink(pointer);
  };
  try {
    const tracked = await promisify(execFile)('git', ['ls-files', '--', relativeEntry], { cwd: root, timeout: 3000 });
    if (tracked.stdout.trim()) throw new Error('The project already tracks ' + relativeEntry + '.');
    const config = join(root, '.opencode');
    for (const dir of [config, plugins]) {
      await mkdir(dir, { recursive: true });
      if (await realpath(dir) !== dir) throw new Error('The OpenCode project plugin directory must be inside the registered root.');
    }
    const module = new URL(import.meta.url.replace(/opencode-reset\.(js|ts)$/, 'opencode-admission-plugin.$1'));
    const source = await readFile(module, 'utf8') + '\nexport default managerSessionHook(' + JSON.stringify(pointer) + ');\n';
    await writeFile(target + '.tmp', source, { mode: 0o600 });
    await rename(target + '.tmp', target);
    server.listen(socket);
    await once(server, 'listening');
    atomicWriteJsonSync(pointer, socket);
    try { await symlink(target, entry); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || await readlink(entry).catch(() => undefined) !== target) throw error;
    }
    await excludeFromGit(root, '/' + relativeEntry);
    return close;
  } catch (error) { await close(); throw error; }
}
