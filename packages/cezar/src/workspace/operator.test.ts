import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { mergeWriteAgentAccounts } from './agent-accounts.ts';
import { mergeWriteWorkspaceConfig } from './config.ts';
import { prepareWorkspaceOperator } from './operator.ts';
import { registerProject } from './projects.ts';

it('builds an owner-operated native session with the selected account and workspace context', async () => {
  const home = mkdtempSync(join(tmpdir(), 'cez-workspace-operator-'));
  vi.stubEnv('CEZ_HOME', home);
  vi.stubEnv('CEZ_CODEX_BIN', 'fixture-codex');
  try {
    const folder = join(home, 'my checkout');
    mkdirSync(folder);
    const project = await registerProject(folder);
    await mergeWriteAgentAccounts((store) => ({ ...store, accounts: [{
      id: 'work', provider: 'codex', label: 'Work', configDir: join(home, 'codex-work'), addedAt: '',
    }] }));
    const api = 'http://127.0.0.1:4321';
    const launch = await prepareWorkspaceOperator({ runner: 'codex', profile: 'work', fullAccess: true, resume: 'session-1' }, {
      CEZ_HOME: home, CEZ_API_URL: api, CEZ_PROJECT_ID: 'old-project',
    });
    expect(launch.command).toBe('fixture-codex');
    expect(launch.args.slice(0, -1)).toEqual(['--sandbox', 'danger-full-access', '--ask-for-approval', 'never', 'resume', 'session-1']);
    expect(launch.args.at(-1)).toContain(JSON.stringify({ id: project.id, root: project.root }));
    expect(launch.args.at(-1)).toContain(`${api}/api/v1/projects`);
    expect(launch.env).toMatchObject({ CODEX_HOME: join(home, 'codex-work'), CEZ_API_URL: api });
    expect(launch.env).not.toHaveProperty('CEZ_PROJECT_ID');

    const claude = await prepareWorkspaceOperator({ runner: 'claude' }, { CEZ_HOME: home, CEZ_API_URL: 'https://user:secret@example.invalid' });
    expect(claude.args[0]).toBe('--append-system-prompt');
    expect(claude.args.join(' ')).not.toContain('user:secret');
    expect(claude.env).not.toHaveProperty('CEZ_API_URL');
    await mergeWriteWorkspaceConfig((config) => { config.operatorFullAccess = true; });
    expect((await prepareWorkspaceOperator({ runner: 'codex' }, { CEZ_HOME: home })).fullAccess).toBe(true);
    expect((await prepareWorkspaceOperator({ runner: 'codex', fullAccess: false }, { CEZ_HOME: home })).args).not.toContain('--sandbox');
    expect((await prepareWorkspaceOperator({ runner: 'opencode' }, { CEZ_HOME: home })).fullAccess).toBe(false);
    await expect(prepareWorkspaceOperator({ runner: 'claude', profile: 'work' }, { CEZ_HOME: home })).rejects.toThrow('Unknown claude profile');
  } finally {
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
});

it.each([{ CEZ_MANAGER_ID: 'manager' }, { CEZ_TASK_ID: 'task' }, { CEZ_RUN_ID: 'run' }, { CEZ_SINGLE_PROJECT: '1' }])(
  'rejects the operator from a scoped invocation (%j)',
  async (env) => {
    await expect(prepareWorkspaceOperator({ runner: 'codex' }, env)).rejects.toThrow();
  },
);
