import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, mkdir, readFile, rename, rm, rmdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual, promisify } from 'node:util';
import { z } from 'zod';
import { shellQuote } from '../core/shell-env.ts';
import { cezarHomeDir } from '../paths.ts';
import { excludeFromGit, unexcludeFromGit } from '../skills-remote.ts';
import { atomicWriteJsonSync } from '../workspace/config.ts';
import { withLifecycleFileLock } from '../worktree-lifecycle/store.ts';
import type { ManagerHome } from './home.ts';
import { commandPrefix } from './terminal-hook.ts';

/**
 * The hook files that make any agent session started in a manager's home that manager
 * (spec 2026-12-08-terminal-only-managers § Folder hooks). Merged by key, git-excluded, removed byte-for-byte.
 */

export type FolderHookAgent = 'claude' | 'codex';
export type ClaudeHookEvent = 'adopt' | 'wait' | 'stop' | 'pretool' | 'question' | 'question-closed';

const OWNED_COMMAND = / manager hook claude [a-z-]+$/;
const OWNED_PERMISSION = /\/terminal\/cez-manager inbox \* \*\)$/;
const SETTINGS = join('.claude', 'settings.local.json');

/** The stable tool path every adopted Claude session of this manager uses. */
export function claudeManagerTool(managerDir: string): string {
  return join(managerDir, 'terminal', 'cez-manager');
}

export function claudeHookCommand(event: ClaudeHookEvent): string {
  return `CEZ_HOME=${shellQuote(cezarHomeDir())} ${commandPrefix().map(shellQuote).join(' ')} manager hook claude ${event}`;
}

function claudeEntries(managerDir: string) {
  const hook = (event: ClaudeHookEvent) => ({ type: 'command', command: claudeHookCommand(event) });
  const wake = { ...hook('wait'), asyncRewake: true, timeout: 86400 };
  return {
    allow: `Bash(${claudeManagerTool(managerDir)} inbox * *)`,
    hooks: {
      SessionStart: [{ hooks: [hook('adopt'), wake] }],
      // Hooks in a group run in parallel, so the turn-end check lives in `stop` itself.
      Stop: [{ hooks: [hook('stop'), wake] }],
      PreToolUse: [{ matcher: 'AskUserQuestion', hooks: [hook('pretool')] }],
      // Claude shows its question dialog while this hook waits, so the cockpit and the terminal race to answer.
      PermissionRequest: [{ matcher: 'AskUserQuestion', hooks: [{ ...hook('question'), timeout: 86400 }] }],
      PostToolUse: [{ matcher: 'AskUserQuestion', hooks: [hook('question-closed')] }],
    } as Record<string, unknown[]>,
  };
}

const settingsSchema = z.object({
  hooks: z.record(z.string(), z.array(z.object({ hooks: z.array(z.unknown()).optional() }).passthrough())).optional(),
  permissions: z.object({ allow: z.array(z.string()).optional() }).passthrough().optional(),
}).passthrough();
type Settings = z.infer<typeof settingsSchema>;
const record = z.object({ root: z.string(), original: z.string().nullable(), createdDir: z.boolean(), excluded: z.boolean() });

const ownedHook = (hook: unknown) => z.object({ command: z.string().regex(OWNED_COMMAND) }).safeParse(hook).success;

/** The settings without any entry Cezar wrote, empty containers dropped. */
function stripped(settings: Settings): Settings {
  const out: Settings = structuredClone(settings);
  if (out.hooks) {
    for (const [event, groups] of Object.entries(out.hooks)) {
      const kept = groups.flatMap((group) => {
        if (!group.hooks?.some(ownedHook)) return [group];
        const hooks = group.hooks.filter((hook) => !ownedHook(hook));
        return hooks.length ? [{ ...group, hooks }] : [];
      });
      if (kept.length) out.hooks[event] = kept;
      else delete out.hooks[event];
    }
    if (!Object.keys(out.hooks).length) delete out.hooks;
  }
  if (out.permissions?.allow) {
    const allow = out.permissions.allow.filter((rule) => !OWNED_PERMISSION.test(rule));
    if (allow.length) out.permissions.allow = allow;
    else delete out.permissions.allow;
    if (!Object.keys(out.permissions).length) delete out.permissions;
  }
  return out;
}

function recordFile(root: string, agent: FolderHookAgent) {
  return join(cezarHomeDir(), 'folder-hooks', createHash('sha256').update(root).digest('hex') + '.' + agent + '.json');
}

async function readText(path: string): Promise<string | null> {
  try {
    if (!(await lstat(path)).isFile()) throw new Error(`${path} must be a regular file`);
    return await readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

/** `info/exclude` patterns are relative to the repository top; a folder outside git has none. */
async function gitPattern(root: string): Promise<string | undefined> {
  const probe = await promisify(execFile)('git', ['rev-parse', '--show-prefix'], { cwd: root }).catch(() => undefined);
  if (!probe) return;
  return `/${probe.stdout.trim().replace(/[*?[\\]/g, '\\$&')}${SETTINGS}`;
}

async function gitIgnores(root: string): Promise<boolean> {
  return promisify(execFile)('git', ['check-ignore', '-q', SETTINGS], { cwd: root }).then(() => true, () => false);
}

export async function installFolderHooks(home: ManagerHome, agent: FolderHookAgent, managerDir: string): Promise<void> {
  // Codex's folder hooks arrive with its plain-launch adoption (Task 6 of the plan).
  if (agent !== 'claude') return;
  const root = home.root;
  if (!(await lstat(root).catch(() => undefined))?.isDirectory()) return;
  const path = join(root, SETTINGS);
  await withLifecycleFileLock(recordFile(root, agent) + '.lock', async () => {
    const folder = await lstat(join(root, '.claude')).catch(() => undefined);
    if (folder && !folder.isDirectory()) throw new Error('The project .claude path must be a directory');
    const raw = await readText(path);
    const current = settingsSchema.parse(raw === null ? {} : JSON.parse(raw));
    const entries = claudeEntries(managerDir);
    const next = stripped(current);
    next.hooks = { ...next.hooks };
    for (const [event, groups] of Object.entries(entries.hooks)) next.hooks[event] = [...(next.hooks[event] ?? []), ...structuredClone(groups) as never[]];
    next.permissions = { ...next.permissions, allow: [...(next.permissions?.allow ?? []), entries.allow] };
    // The first install remembers the owner's bytes and whether git already ignored the file.
    if ((await readText(recordFile(root, agent))) === null) {
      const pattern = await gitPattern(root);
      const excluded = !!pattern && !(await gitIgnores(root));
      if (excluded) await excludeFromGit(root, pattern);
      atomicWriteJsonSync(recordFile(root, agent), { root, original: raw, createdDir: !folder, excluded } satisfies z.infer<typeof record>);
    }
    if (raw !== null && isDeepStrictEqual(next, current)) return;
    await mkdir(join(root, '.claude'), { recursive: true });
    await writeFile(path + '.cezar.tmp', JSON.stringify(next, null, 2) + '\n');
    await rename(path + '.cezar.tmp', path);
  });
}

export async function removeFolderHooks(home: ManagerHome, agent: FolderHookAgent): Promise<void> {
  if (agent !== 'claude') return;
  const root = home.root;
  if (!(await lstat(root).catch(() => undefined))?.isDirectory()) return;
  const path = join(root, SETTINGS);
  await withLifecycleFileLock(recordFile(root, agent) + '.lock', async () => {
    const savedText = await readText(recordFile(root, agent));
    const saved = savedText === null ? undefined : record.parse(JSON.parse(savedText));
    const raw = await readText(path);
    if (raw !== null) {
      const current = settingsSchema.parse(JSON.parse(raw));
      const next = stripped(current);
      const original = saved?.original === null || saved?.original === undefined ? undefined : settingsSchema.parse(JSON.parse(saved.original));
      if (saved?.original === null && !Object.keys(next).length) {
        await rm(path, { force: true });
        if (saved.createdDir) await rmdir(join(root, '.claude')).catch(() => undefined);
      } else if (original && isDeepStrictEqual(next, original)) {
        // Unchanged by the owner since install: their bytes come back exactly.
        await writeFile(path, saved!.original!);
      } else if (!isDeepStrictEqual(next, current)) {
        await writeFile(path, JSON.stringify(next, null, 2) + '\n');
      }
    }
    if (saved?.excluded) {
      const pattern = await gitPattern(root);
      if (pattern) await unexcludeFromGit(root, pattern);
    }
    await rm(recordFile(root, agent), { force: true });
  });
}
