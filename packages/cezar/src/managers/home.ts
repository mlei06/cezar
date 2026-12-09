import { mkdir } from 'node:fs/promises';
import type { Manager } from '@open-mercato/cezar-contract';
import { assertWorkspaceWriteIsSandboxed, workspaceDir } from '../paths.ts';
import { installFolderHooks } from './folder-hooks.ts';

/** The folder a manager's terminal session lives in, and the other project folders it may reach. */
export type ManagerHome = { root: string; projectId?: string; extraRoots: string[] };

type HomeProject = { id: string; root: string; status?: string };

/** Made on demand. Given the Workspace manager's state dir, the folder also gets its Claude and Codex hooks. */
export async function ensureWorkspaceDir(managerDir?: string): Promise<string> {
  const dir = workspaceDir();
  assertWorkspaceWriteIsSandboxed(dir);
  await mkdir(dir, { recursive: true });
  if (managerDir) for (const agent of ['claude', 'codex'] as const) await installFolderHooks({ root: dir, extraRoots: [] }, agent, managerDir);
  return dir;
}

/** The key a session's lease records for its home: the main project's id, or `''` for the Workspace manager's folder. */
export function homeLeaseKey(home: Pick<ManagerHome, 'projectId'>): string {
  return home.projectId ?? '';
}

/** The project a manager lives in: its first listed one. The workspace manager and `all` have none. */
export function mainProjectId(manager: Manager): string | undefined {
  return manager.workspace || manager.projects === 'all' ? undefined : manager.projects[0];
}

/** Access is not checked here: every manager is treated as write. */
export function managerHome(manager: Manager, projects: readonly HomeProject[]): ManagerHome | undefined {
  if (manager.workspace) return { root: workspaceDir(), extraRoots: [] };
  const mainId = mainProjectId(manager);
  if (mainId === undefined) return undefined;
  const available = (project: HomeProject) => project.status !== 'missing';
  const main = projects.find((project) => project.id === mainId);
  if (!main || !available(main)) return undefined;
  const extraRoots = manager.projects === 'all' ? [] : manager.projects.flatMap((id) => {
    const project = projects.find((candidate) => candidate.id === id);
    return id !== mainId && project && available(project) ? [project.root] : [];
  });
  return { root: main.root, projectId: main.id, extraRoots };
}

/** The active manager living in `root`; of legacy duplicates, the oldest. */
export function managerForHome(root: string, managers: readonly Manager[], projects: readonly HomeProject[]): Manager | undefined {
  return managers
    .filter((manager) => !manager.inactive && managerHome(manager, projects)?.root === root)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
}

/** Another active manager whose main project is `mainId`. */
export function homeConflict(managerId: string, mainId: string, managers: readonly Manager[]): Manager | undefined {
  return managers.find((manager) => manager.id !== managerId && !manager.inactive && mainProjectId(manager) === mainId);
}
