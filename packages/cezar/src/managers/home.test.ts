import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Manager } from '@open-mercato/cezar-contract';
import { ensureWorkspaceDir, homeConflict, mainProjectId, managerForHome, managerHome } from './home.ts';
import { assertWorkspaceWriteIsSandboxed, workspaceDir } from '../paths.ts';

const manager = (id: string, projects: Manager['projects'], extra: Partial<Manager> = {}): Manager => ({
  id, name: id, instructions: '', avatar: 0, projects, cronMinutes: 15, jobs: [],
  createdAt: '2026-10-31T00:00:00.000Z', updatedAt: '2026-10-31T00:00:00.000Z', ...extra,
});
const registry = [
  { id: 'a', root: '/repos/a', status: 'ok' },
  { id: 'b', root: '/repos/b', status: 'ok' },
  { id: 'c', root: '/repos/c', status: 'missing' },
  { id: 'd', root: '/repos/d' },
];

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'cezar-home-'));
  process.env.CEZ_WORKSPACE_DIR = join(dir, 'workspace');
});
afterEach(async () => {
  delete process.env.CEZ_WORKSPACE_DIR;
  await rm(dir, { recursive: true, force: true });
});

describe('managerHome', () => {
  it('single project → root, no extras', () => {
    expect(managerHome(manager('m', ['a']), registry)).toEqual({ root: '/repos/a', projectId: 'a', extraRoots: [] });
  });

  it('four projects → extras in order, missing skipped', () => {
    expect(managerHome(manager('m', ['a', 'd', 'c', 'b']), registry)).toEqual({
      root: '/repos/a', projectId: 'a', extraRoots: ['/repos/d', '/repos/b'],
    });
  });

  it('workspace → workspaceDir', () => {
    expect(managerHome(manager('w', 'all', { workspace: true }), registry)).toEqual({ root: join(dir, 'workspace'), extraRoots: [] });
  });

  it("'all' non-workspace → undefined", () => {
    expect(managerHome(manager('m', 'all'), registry)).toBeUndefined();
  });

  it('missing main → undefined', () => {
    expect(managerHome(manager('m', ['c', 'a']), registry)).toBeUndefined();
    expect(managerHome(manager('m', ['gone']), registry)).toBeUndefined();
  });

  it('does not check access', () => {
    expect(managerHome(manager('m', ['a'], { access: 'read' }), registry)?.root).toBe('/repos/a');
  });
});

describe('managerForHome', () => {
  it('picks the oldest duplicate', () => {
    const newer = manager('new', ['a'], { createdAt: '2026-11-01T00:00:00.000Z' });
    const older = manager('old', ['a'], { createdAt: '2026-10-01T00:00:00.000Z' });
    expect(managerForHome('/repos/a', [newer, older], registry)?.id).toBe('old');
    expect(managerForHome('/repos/b', [newer, older], registry)).toBeUndefined();
  });

  it('ignores inactive managers', () => {
    const asleep = manager('asleep', ['a'], { inactive: { since: '2026-11-02T00:00:00.000Z' } });
    expect(managerForHome('/repos/a', [asleep], registry)).toBeUndefined();
  });
});

describe('homeConflict', () => {
  it('finds the other manager', () => {
    const mine = manager('mine', ['a']);
    const other = manager('other', ['b', 'a']);
    const same = manager('same', ['a', 'b']);
    expect(mainProjectId(same)).toBe('a');
    expect(homeConflict('mine', 'a', [mine, other])).toBeUndefined();
    expect(homeConflict('mine', 'a', [mine, other, same])?.id).toBe('same');
  });
});

describe('workspaceDir', () => {
  it('is CEZ_WORKSPACE_DIR, else <CEZ_HOME>/workspace, else ~/cezar/workspace', () => {
    expect(workspaceDir({ CEZ_WORKSPACE_DIR: '/w', CEZ_HOME: '/h' })).toBe('/w');
    expect(workspaceDir({ CEZ_HOME: '/h' })).toBe(join('/h', 'workspace'));
    expect(workspaceDir({})).toBe(join(homedir(), 'cezar', 'workspace'));
  });

  it('refuses a test write into the real ~/cezar/workspace', () => {
    expect(() => assertWorkspaceWriteIsSandboxed(join(homedir(), 'cezar', 'workspace', '.claude'), { VITEST: 'true' })).toThrow('not pinned to a sandbox');
    expect(() => assertWorkspaceWriteIsSandboxed(join(dir, 'workspace'), { VITEST: 'true' })).not.toThrow();
    expect(() => assertWorkspaceWriteIsSandboxed(join(homedir(), 'cezar', 'workspace'), {})).not.toThrow();
  });

  it('ensureWorkspaceDir with the manager dir installs the folder hooks', async () => {
    const root = await ensureWorkspaceDir(join(dir, 'managers', 'ws'));
    expect(await readFile(join(root, '.claude', 'settings.local.json'), 'utf8')).toContain('manager hook claude adopt');
    expect(await readFile(join(root, '.codex', 'hooks.json'), 'utf8')).toContain('manager terminal');
  });

  it('CEZ_WORKSPACE_DIR honoured', async () => {
    expect(await ensureWorkspaceDir()).toBe(join(dir, 'workspace'));
    expect((await stat(join(dir, 'workspace'))).isDirectory()).toBe(true);
  });
});
