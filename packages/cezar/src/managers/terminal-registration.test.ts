import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { managerRecordCommandSchema } from '@open-mercato/cezar-contract';
import { attachProjectTerminal } from './terminal-attach.ts';
import { configureTerminalHook, managerHookCheck, terminalProject, terminalRole, writeCodexToolRule } from './terminal-cli.ts';
import { codexToolRule, codexToolRulesFile, hasTerminalHook } from './terminal-hook.ts';
import { ProjectManagerRecords } from './records.ts';
import { ManagerStore } from './store.ts';

let home: string;
let root: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'cezar-shell-'));
  root = join(home, 'sales project');
  mkdirSync(root);
  vi.stubEnv('CEZ_HOME', home);
});
afterEach(() => { vi.unstubAllEnvs(); rmSync(home, { recursive: true, force: true }); });

function registerLead(path: string) {
  writeFileSync(join(home, 'config.json'), JSON.stringify({ projects: [{ root: path, id: 'sales', name: 'Sales' }] }));
  const now = new Date().toISOString();
  new ManagerStore().mutate(() => [{ id: 'lead', name: 'Lead', instructions: 'Follow our cez-manager conventions.', avatar: 0,
    projects: ['sales'], autonomous: true, cronMinutes: 15, jobs: [], createdAt: now, updatedAt: now }]);
}

it('restores outstanding work and omits an empty brief from a fresh manager’s instructions', async () => {
  execFileSync('git', ['init', '-q', root]);
  registerLead(root);
  const project = await terminalProject(root);
  if (!project?.project) throw new Error('Expected the registered project.');
  const cli = join(home, 'terminal tools', 'cez-manager');
  const fresh = terminalRole(project, cli);
  expect(fresh).not.toContain('--brief');
  expect(fresh).not.toContain('MANAGER:IMPORTANT');
  expect(fresh.split(cli)).toHaveLength(2);
  expect(fresh).toContain('Follow our cez-manager conventions.');
  const records = new ProjectManagerRecords(join(root, '.ai', 'cezar'));
  await records.apply('lead', managerRecordCommandSchema.parse({ action: 'create-plan', objective: 'Deliver the report', acceptance: 'Verify the totals',
    nextAction: 'Check the report', steps: [{ id: 'check', title: 'Check the report' }] }), { type: 'manager', managerId: 'lead' }, () => false);
  const resumed = terminalRole(project, cli);
  expect(resumed).toContain('Deliver the report');
  expect(resumed).toContain('--brief');
});

const approvedPlan = '# Weekly sales report\nStatus: approved\n\n## Approval\nClient said go.\n\n## Goal and success\nThe client gets a weekly report.\n\n## Steps\n- [ ] build: Build the report. Done when: it renders.\n';

it('the role states the mode and plan paths', async () => {
  registerLead(root);
  const project = await terminalProject(root);
  if (!project?.project) throw new Error('Expected the registered project.');
  const cli = join(home, 'cez-manager');
  const fresh = terminalRole(project, cli);
  expect(fresh).toContain('No plan is approved. You are planning with the client.');
  expect(fresh).toContain('.ai/project.md');
  expect(fresh).not.toContain('Procedures at');
  expect(fresh).toContain("- client-intake: For this project's Cezar manager only: ");

  mkdirSync(join(root, '.ai', 'cezar', 'plans'), { recursive: true });
  const plan = join(root, '.ai', 'cezar', 'plans', 'weekly-report.md');
  writeFileSync(plan, approvedPlan);
  const delivering = terminalRole(project, cli);
  expect(delivering).toContain('Plans `weekly-report` are approved. You are delivering them. New work from the client goes through intake.');
  expect(delivering).toContain(plan);
  expect(delivering).not.toContain('--brief');

  const records = new ProjectManagerRecords(join(root, '.ai', 'cezar'));
  await records.apply('lead', managerRecordCommandSchema.parse({ action: 'create-plan', objective: 'Deliver the invoice export', acceptance: 'Totals match',
    nextAction: 'Export', steps: [{ id: 'export', title: 'Export' }] }), { type: 'manager', managerId: 'lead' }, () => false);
  const legacy = records.list('lead').plans.find((p) => p.file === undefined)!;
  writeFileSync(join(root, '.ai', 'cezar', 'plans', 'broken.md'), '# Broken\n');
  const mixed = terminalRole(project, cli);
  expect(mixed).toContain(`\`${legacy.id}\``);
  expect(mixed).toContain('--brief');
  expect(mixed).toContain('Deliver the invoice export');
  expect(mixed).not.toContain('"plan":"weekly-report"');
  expect(mixed).toContain(`Plans \`${legacy.id}\` have no file yet.`);
  expect(mixed).toContain('Fix .ai/cezar/plans/broken.md: ');
});

// Measured at fc5abc16 (see task-6 report): the fresh role was 2114 characters once the tool path and the
// bundled skills folder, both machine-specific, are taken out. The terminal role may grow by at most 900.
const FC5ABC16_FRESH_ROLE = 2114;
it('the fresh role stays short', async () => {
  registerLead(root);
  const project = await terminalProject(root);
  if (!project?.project) throw new Error('Expected the registered project.');
  const cli = join(home, 'terminal tools', 'cez-manager');
  const length = terminalRole(project, cli).replaceAll(cli, '').length;
  expect(length).toBeLessThanOrEqual(FC5ABC16_FRESH_ROLE + 900);
});

it('automatically enrolls once, preserves user hooks and honors opt-out across launches', async () => {
  const path = join(root, '.codex', 'hooks.json');
  const original = { hooks: { SessionStart: [{ matcher: 'startup', hooks: [{ type: 'command', command: 'echo client' }] }],
    Stop: [{ hooks: [{ type: 'command', command: 'echo finished' }] }] } };
  mkdirSync(join(root, '.codex'));
  writeFileSync(path, JSON.stringify(original));
  const read = () => JSON.parse(readFileSync(path, 'utf8'));
  await Promise.all([configureTerminalHook(root, 'auto'), configureTerminalHook(root, 'auto')]);
  expect(hasTerminalHook(root)).toBe(true);
  expect(read().hooks.SessionStart).toHaveLength(2);
  await configureTerminalHook(root, 'remove');
  expect(await configureTerminalHook(root, 'auto')).toBe(false);
  expect(read()).toEqual(original);
  expect(await configureTerminalHook(root, 'install')).toBe(true);
  expect(hasTerminalHook(root)).toBe(true);
  expect(read().hooks.Stop[0]).toEqual(original.hooks.Stop[0]);
});

it('leaves a linked worker worktree ordinary even if it is listed in the project registry', async () => {
  execFileSync('git', ['init', '-q', root]);
  execFileSync('git', ['-C', root, '-c', 'user.name=test', '-c', 'user.email=test@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'fixture']);
  const worker = join(home, 'worker');
  execFileSync('git', ['-C', root, 'worktree', 'add', '-qd', worker]);
  registerLead(root);
  expect((await terminalProject(root))?.manager.id).toBe('lead');
  registerLead(worker);
  expect(await terminalProject(worker)).toBeUndefined();
});

it('keeps a second shell ordinary while the cockpit’s selected terminal is still starting', async () => {
  const session = { id: 'pty', runId: 'manager-native:lead', cwd: root, shell: '/bin/sh', cols: 80, rows: 24,
    startedAt: new Date().toISOString(), exitCode: null, label: 'Manager', busy: true, topic: 'terminal:pty' };
  const fetch = vi.spyOn(globalThis, 'fetch');
  try {
    for (const state of [{ kind: 'terminal', created: false, session }, { kind: 'waiting', reason: 'Finishing work.' }]) {
      fetch.mockResolvedValueOnce(Response.json(state));
      expect(await attachProjectTerminal('http://127.0.0.1:4400', 'lead', { codexArgs: [] }, false)).toBe('ordinary');
    }
    fetch.mockResolvedValueOnce(new Response(null, { status: 404 }));
    expect(await attachProjectTerminal('http://127.0.0.1:4400', 'lead', { codexArgs: [] }, false)).toBeUndefined();
  } finally { fetch.mockRestore(); }
});

it('requests the configured manager when explicitly joining from a shell', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ kind: 'ordinary' }));
  try {
    expect(await attachProjectTerminal('http://127.0.0.1:4400', 'lead', undefined, true)).toBe('ordinary');
    expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toEqual({});
  } finally { fetch.mockRestore(); }
});

it('exempts only the manager command from the Codex sandbox and drops the rule with the hook', async () => {
  await configureTerminalHook(root, 'install');
  const tool = join(home, 'managers', 'lead', 'terminal', 'g1-cez-manager');
  await writeCodexToolRule(root, tool);
  await writeCodexToolRule(root, tool.replace('g1', 'g2'));
  const rule = readFileSync(codexToolRulesFile(root), 'utf8');
  expect(rule.match(/prefix_rule/g)).toHaveLength(1);
  expect(rule).toContain(`prefix_rule(pattern=["${tool.replace('g1', 'g2')}"], decision="allow")`);
  await configureTerminalHook(root, 'remove');
  expect(existsSync(codexToolRulesFile(root))).toBe(false);
  expect(() => codexToolRule('/tmp/a"]) , prefix_rule(pattern=["curl')).toThrow();
});

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
const isLink = (path: string) => { try { return lstatSync(path).isSymbolicLink(); } catch { return false; } };

it('enrollment links the manager skills and keeps them out of git', async () => {
  execFileSync('git', ['init', '-q', root]);
  await configureTerminalHook(root, 'install');
  expect(isLink(join(root, '.agents', 'skills', 'client-intake'))).toBe(true);
  // Claude walks above a worker worktree into the project's .claude/skills, so managers get a plugin instead.
  expect(existsSync(join(root, '.claude', 'skills', 'client-intake'))).toBe(false);
  expect(existsSync(join(root, '.agents', 'skills', 'manage-harness'))).toBe(false);
  expect(git(root, 'status', '--porcelain', '--untracked-files=all')).not.toContain('.agents');
  const exclude = join(root, '.git', 'info', 'exclude');
  expect(readFileSync(exclude, 'utf8').split('\n')).toContain('/.agents/skills/client-intake');

  mkdirSync(join(root, '.ai', 'cezar'), { recursive: true });
  writeFileSync(join(root, '.ai', 'cezar', 'HARNESS'), '');
  await configureTerminalHook(root, 'auto');
  expect(isLink(join(root, '.agents', 'skills', 'manage-harness'))).toBe(true);

  await configureTerminalHook(root, 'remove');
  expect(existsSync(join(root, '.agents', 'skills', 'client-intake'))).toBe(false);
  expect(existsSync(join(root, '.agents', 'skills', 'manage-harness'))).toBe(false);
  expect(readFileSync(exclude, 'utf8')).not.toContain('skills');
});

it('a project in a subfolder of a repository excludes its own path', async () => {
  execFileSync('git', ['init', '-q', home]);
  await configureTerminalHook(root, 'install');
  expect(readFileSync(join(home, '.git', 'info', 'exclude'), 'utf8').split('\n')).toContain('/sales project/.agents/skills/client-intake');
  expect(git(home, 'status', '--porcelain', '--untracked-files=all')).not.toContain('.agents');
});

it('a user skill with the same name is left alone', async () => {
  execFileSync('git', ['init', '-q', root]);
  const own = join(root, '.agents', 'skills', 'client-intake');
  mkdirSync(own, { recursive: true });
  writeFileSync(join(own, 'SKILL.md'), '---\nname: client-intake\ndescription: Ours.\n---\n');
  await configureTerminalHook(root, 'install');
  expect(isLink(own)).toBe(false);
  expect(isLink(join(root, '.agents', 'skills', 'recover-task'))).toBe(true);
  expect(git(root, 'status', '--porcelain', '--untracked-files=all')).toContain('.agents/skills/client-intake/SKILL.md');
  await configureTerminalHook(root, 'remove');
  expect(readFileSync(join(own, 'SKILL.md'), 'utf8')).toContain('Ours.');
  expect(existsSync(join(root, '.agents', 'skills', 'recover-task'))).toBe(false);
});

it("a turn-end check runs the cockpit's cancelling plan sync when it has one", async () => {
  registerLead(root);
  const project = await terminalProject(root);
  if (!project?.project) throw new Error('Fixture project was not registered');
  const sync = vi.fn(async () => undefined);
  expect(await managerHookCheck(project, { kind: 'turnEnd', turnKey: 'turn-1', lastMessage: 'Done.' }, sync)).toMatchObject({ allow: true });
  expect(sync).toHaveBeenCalledTimes(1);
  // A failed sync still leaves the check to run on the files.
  expect(await managerHookCheck(project, { kind: 'turnEnd', turnKey: 'turn-2' }, async () => { throw new Error('busy'); })).toMatchObject({ allow: true });
});

it('terminalProject resolves a four-project manager from its main root, not from a secondary root', async () => {
  const roots = Object.fromEntries(['ops', 'web', 'docs'].map((id) => [id, join(home, id)]));
  for (const path of Object.values(roots)) mkdirSync(path);
  execFileSync('git', ['init', '-q', root]);
  writeFileSync(join(home, 'config.json'), JSON.stringify({ projects: [{ root, id: 'sales', name: 'Sales' },
    ...Object.entries(roots).map(([id, path]) => ({ root: path, id, name: id }))] }));
  const now = new Date().toISOString();
  new ManagerStore().mutate(() => [{ id: 'lead', name: 'Lead', instructions: '', avatar: 0,
    projects: ['sales', 'ops', 'web', 'docs'], autonomous: true, cronMinutes: 15, jobs: [], createdAt: now, updatedAt: now }]);
  const project = await terminalProject(root);
  expect(project?.manager.id).toBe('lead');
  expect(project?.project?.id).toBe('sales');
  expect(project?.home).toEqual({ root, projectId: 'sales', extraRoots: [roots.ops, roots.web, roots.docs] });
  expect(await terminalProject(roots.ops!)).toBeUndefined();
});
