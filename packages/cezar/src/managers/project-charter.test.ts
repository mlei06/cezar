import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { shellQuote } from '../core/shell-env.ts';
import { registerProject } from '../workspace/projects.ts';
import { managerSiblingPrompt } from './project-charter.ts';
import { ManagerStore } from './store.ts';

it('gives an explicit manager group committed sibling context and refreshes scope for later launches', async () => {
  const home = mkdtempSync(join(tmpdir(), 'cez-sibling-context-'));
  vi.stubEnv('CEZ_HOME', home);
  vi.stubEnv('CEZ_SINGLE_PROJECT', '0');
  const runGit = (root: string, ...args: string[]) =>
    execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
  try {
    const lead = join(home, 'lead');
    const sibling = join(home, 'contract repo');
    const unrelated = join(home, 'unrelated');
    for (const root of [lead, sibling, unrelated]) {
      mkdirSync(root);
      runGit(root, 'init', '-q', '-b', 'main');
      writeFileSync(join(root, 'api.txt'), 'committed');
      runGit(root, 'add', 'api.txt');
      runGit(root, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'base');
    }
    const base = runGit(sibling, 'rev-parse', 'HEAD');
    runGit(sibling, 'checkout', '-qb', 'feature');
    writeFileSync(join(sibling, 'api.txt'), 'feature version');
    runGit(sibling, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qam', 'feature');
    writeFileSync(join(sibling, 'api.txt'), 'uncommitted');
    const [leadProject, siblingProject] = [await registerProject(lead), await registerProject(sibling)];
    const otherProject = await registerProject(unrelated);
    const store = new ManagerStore();
    const at = new Date().toISOString();
    store.mutate(() => [{
      id: 'lead-manager', name: 'Lead', instructions: '', avatar: 0, cronMinutes: 0, jobs: [], createdAt: at, updatedAt: at,
      projects: [leadProject.id, siblingProject.id], projectAccess: { [siblingProject.id]: 'read' },
    }]);

    const prompt = await managerSiblingPrompt('lead-manager', leadProject.id);
    expect(prompt).toContain(`git -C ${shellQuote(siblingProject.root)} show '${base}:<path>'`);
    expect(runGit(sibling, 'show', `${base}:api.txt`)).toBe('committed');
    expect(prompt).not.toContain(otherProject.root);
    expect(await managerSiblingPrompt('lead-manager', otherProject.id)).toBeUndefined();

    vi.stubEnv('CEZ_SINGLE_PROJECT', '1');
    expect(await managerSiblingPrompt('lead-manager', leadProject.id)).toBeUndefined();
    vi.stubEnv('CEZ_SINGLE_PROJECT', '0');
    store.update('lead-manager', (manager) => ({ ...manager, projects: [leadProject.id] }));
    expect(await managerSiblingPrompt('lead-manager', leadProject.id)).toBeUndefined();
    store.update('lead-manager', (manager) => ({ ...manager, projects: 'all' }));
    expect(await managerSiblingPrompt('lead-manager', leadProject.id)).toBeUndefined();
  } finally {
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
});
