import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { claudeManagerTool, installFolderHooks, removeFolderHooks } from './folder-hooks.ts';
import { runClaudeHook } from './claude-bridge.ts';
import { ManagerStore } from './store.ts';
import { hookCommand } from './terminal-hook.ts';

let temp: string;
let root: string;
const managerDir = () => join(temp, 'cezar', 'managers', 'm1');
const settingsPath = () => join(root, '.claude', 'settings.local.json');

beforeEach(async () => {
  temp = await mkdtemp(join(tmpdir(), 'cez-folder-hooks-'));
  root = join(temp, 'sales');
  await mkdir(root);
  vi.stubEnv('CEZ_HOME', join(temp, 'cezar'));
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await rm(temp, { recursive: true, force: true });
});

it('install merges into an existing settings.local.json and removal restores it byte-for-byte', async () => {
  const owner = '{"permissions":{"allow":["Bash(npm test)"]},\n  "hooks": {"Stop": [{"hooks": [{"type": "command", "command": "say done"}]}]},\n"model":"opus"}';
  await mkdir(join(root, '.claude'));
  await writeFile(settingsPath(), owner);
  const home = { root, projectId: 'sales', extraRoots: [] };
  await installFolderHooks(home, 'claude', managerDir());
  await installFolderHooks(home, 'claude', managerDir());
  const merged = JSON.parse(await readFile(settingsPath(), 'utf8'));
  expect(merged.model).toBe('opus');
  expect(merged.permissions.allow).toEqual(['Bash(npm test)', `Bash(${claudeManagerTool(managerDir())} inbox * *)`]);
  const command = (event: string) => expect.stringMatching(new RegExp(` manager hook claude ${event}$`));
  expect(merged.hooks.Stop).toEqual([
    { hooks: [{ type: 'command', command: 'say done' }] },
    { hooks: [{ type: 'command', command: command('stop') }, { type: 'command', command: command('wait'), asyncRewake: true, timeout: 86400 }] },
  ]);
  expect(merged.hooks.SessionStart).toEqual([{ hooks: [{ type: 'command', command: command('adopt') },
    { type: 'command', command: command('wait'), asyncRewake: true, timeout: 86400 }] }]);
  expect(merged.hooks.PreToolUse).toEqual([{ matcher: 'AskUserQuestion', hooks: [{ type: 'command', command: command('pretool') }] }]);
  expect(merged.hooks.PermissionRequest).toEqual([{ matcher: 'AskUserQuestion', hooks: [{ type: 'command', command: command('question'), timeout: 86400 }] }]);
  expect(merged.hooks.PostToolUse).toEqual([{ matcher: 'AskUserQuestion', hooks: [{ type: 'command', command: command('question-closed') }] }]);
  await removeFolderHooks(home, 'claude');
  expect(await readFile(settingsPath(), 'utf8')).toBe(owner);

  // A home with no file gets one, and loses it and its folder again.
  const other = join(temp, 'ops');
  await mkdir(other);
  await installFolderHooks({ root: other, extraRoots: [] }, 'claude', managerDir());
  expect(JSON.parse(await readFile(join(other, '.claude', 'settings.local.json'), 'utf8')).hooks.SessionStart).toHaveLength(1);
  await removeFolderHooks({ root: other, extraRoots: [] }, 'claude');
  await expect(stat(join(other, '.claude'))).rejects.toThrow();
});

it('entries are git-excluded', async () => {
  // The owner's own global ignore must not decide this case.
  vi.stubEnv('GIT_CONFIG_GLOBAL', '/dev/null');
  vi.stubEnv('XDG_CONFIG_HOME', temp);
  execFileSync('git', ['init', '-q'], { cwd: root });
  const home = { root, projectId: 'sales', extraRoots: [] };
  await installFolderHooks(home, 'claude', managerDir());
  const exclude = () => readFile(join(root, '.git', 'info', 'exclude'), 'utf8');
  expect((await exclude()).split('\n')).toContain('/.claude/settings.local.json');
  expect(execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' })).toBe('');
  await removeFolderHooks(home, 'claude');
  expect((await exclude()).split('\n')).not.toContain('/.claude/settings.local.json');

  // A file git already ignores is left to that rule, and removal leaves the owner's line alone.
  await writeFile(join(root, '.git', 'info', 'exclude'), '.claude/\n');
  await installFolderHooks(home, 'claude', managerDir());
  await removeFolderHooks(home, 'claude');
  expect(await exclude()).toBe('.claude/\n');

  // A folder outside git, like the Workspace home, gets no `.git` of its own.
  const plain = join(temp, 'workspace');
  await mkdir(plain);
  await installFolderHooks({ root: plain, extraRoots: [] }, 'claude', managerDir());
  await expect(stat(join(plain, '.git'))).rejects.toThrow();
});

it('Codex: install merges into an existing hooks.json, git-excludes it, and removal restores it byte-for-byte', async () => {
  vi.stubEnv('GIT_CONFIG_GLOBAL', '/dev/null');
  vi.stubEnv('XDG_CONFIG_HOME', temp);
  execFileSync('git', ['init', '-q'], { cwd: root });
  const path = join(root, '.codex', 'hooks.json');
  const owner = '{"hooks": {"Stop": [{"hooks": [{"type": "command", "command": "say done"}]}]}}';
  await mkdir(join(root, '.codex'));
  await writeFile(path, owner);
  const home = { root, projectId: 'sales', extraRoots: [] };
  await installFolderHooks(home, 'codex', managerDir());
  await installFolderHooks(home, 'codex', managerDir());
  // The groups Codex enrollment always wrote, so a hook the owner already trusted stays trusted.
  const merged = JSON.parse(await readFile(path, 'utf8'));
  expect(merged.hooks).toEqual({
    Stop: [{ hooks: [{ type: 'command', command: 'say done' }] }, { hooks: [{ type: 'command', command: hookCommand('stop') }] }],
    SessionStart: [{ hooks: [{ type: 'command', command: hookCommand('context') }] }],
    PreToolUse: [{ matcher: 'request_user_input', hooks: [{ type: 'command', command: hookCommand('pretool') }] }],
  });
  expect((await readFile(join(root, '.git', 'info', 'exclude'), 'utf8')).split('\n')).toContain('/.codex/hooks.json');
  expect(execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' })).toBe('');
  // An adopted session's sandbox exemption for the manager tool leaves with the hooks.
  await mkdir(join(root, '.codex', 'rules'));
  await writeFile(join(root, '.codex', 'rules', 'cezar.rules'), 'prefix_rule()\n');
  await removeFolderHooks(home, 'codex');
  expect(await readFile(path, 'utf8')).toBe(owner);
  await expect(stat(join(root, '.codex', 'rules'))).rejects.toThrow();
  expect((await readFile(join(root, '.git', 'info', 'exclude'), 'utf8')).split('\n')).not.toContain('/.codex/hooks.json');
});

async function hook(event: string, payload: object) {
  vi.spyOn(process, 'stdin', 'get').mockReturnValue(Readable.from([Buffer.from(JSON.stringify(payload))]) as typeof process.stdin);
  let stdout = '';
  const log = vi.spyOn(console, 'log').mockImplementation((text: string) => { stdout += text + '\n'; });
  try {
    return { code: await runClaudeHook([event], { pid: () => process.pid }), stdout };
  } finally { log.mockRestore(); }
}

async function manager() {
  await mkdir(join(temp, 'cezar'), { recursive: true });
  await writeFile(join(temp, 'cezar', 'config.json'), JSON.stringify({ projects: [{ id: 'sales', name: 'Sales', root }] }));
  const now = new Date().toISOString();
  new ManagerStore().mutate(() => [{ id: randomUUID(), name: 'Sales', instructions: 'Check sales', avatar: 0, projects: ['sales'], runner: 'claude',
    autonomous: true, cronMinutes: 0, jobs: [], createdAt: now, updatedAt: now }]);
}

it('the hook in a subfolder or a worktree does nothing', async () => {
  await manager();
  vi.stubEnv('CEZ_API_URL', 'http://127.0.0.1:1');
  for (const cwd of [join(root, 'src'), join(root, '.ai', 'cezar', 'worktrees', 'x')]) {
    await mkdir(cwd, { recursive: true });
    expect(await hook('adopt', { session_id: randomUUID(), cwd, source: 'startup' })).toEqual({ code: 0, stdout: '' });
    expect(await hook('stop', { session_id: randomUUID(), cwd, last_assistant_message: 'Done.' })).toEqual({ code: 0, stdout: '' });
  }
});

it('the hook with no server state prints the cockpit-down copy', async () => {
  await manager();
  const copy = "Cezar isn't running, so this session is not the Sales manager. Start Cezar and relaunch.";
  const result = await hook('adopt', { session_id: randomUUID(), cwd: root, source: 'startup' });
  expect(result.code).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual({ systemMessage: copy, hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: copy } });
});
