/**
 * Per-manager view state: which tab a manager page opened on, and its docked project shell.
 *
 * Browser-local, like the sidebar collapse map, because which view a person prefers is a
 * property of the window they are looking at. Keyed per manager so one manager's choice does not
 * leak into another's. Spec: docs/superpowers/specs/2026-12-06-manager-terminal-tabs-design.md.
 */
import type { ManagerSummary } from '@open-mercato/cezar-api-client'

import { createManagerShell, getManagerShell, managerNativeTerminalIo, stopManagerShell } from '@/api/client'
import { clampDrawerHeight, DEFAULT_DRAWER_HEIGHT } from '../task-workspace/drawer-state'
import { projectTerminalScope, type TerminalScope } from '../task-workspace/terminal-scope'

export type ManagerTab = 'chat' | 'terminal'

export interface ManagerViewState {
  tab?: ManagerTab
  dock: { open: boolean; height: number }
}

export function managerViewStorageKey(id: string): string {
  return `cez-manager-view:${id}`
}

function defaultManagerView(): ManagerViewState {
  return { dock: { open: false, height: DEFAULT_DRAWER_HEIGHT } }
}

function isManagerTab(value: unknown): value is ManagerTab {
  return value === 'chat' || value === 'terminal'
}

/** Missing or hand-edited storage falls back per field, never throws. */
export function readManagerView(id: string): ManagerViewState {
  try {
    const raw = localStorage.getItem(managerViewStorageKey(id))
    if (raw === null) return defaultManagerView()
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return defaultManagerView()
    }
    const source = parsed as { tab?: unknown; dock?: { open?: unknown; height?: unknown } }
    const dock = typeof source.dock === 'object' && source.dock !== null ? source.dock : {}
    const state: ManagerViewState = {
      dock: { open: dock.open === true, height: clampDrawerHeight(dock.height) },
    }
    if (isManagerTab(source.tab)) state.tab = source.tab
    return state
  } catch {
    // Absent, private mode, or non-JSON: the defaults still give the page a usable answer.
    return defaultManagerView()
  }
}

export function writeManagerView(id: string, state: ManagerViewState): void {
  try {
    localStorage.setItem(
      managerViewStorageKey(id),
      JSON.stringify({
        ...(isManagerTab(state.tab) ? { tab: state.tab } : {}),
        dock: { open: state.dock.open === true, height: clampDrawerHeight(state.dock.height) },
      }),
    )
  } catch {
    // Private mode / full quota: the choice still applies for this page.
  }
}

/**
 * The tab a manager page opens on. Order matters: a chat-first preference wins outright, then a
 * remembered tab (even if the terminal is not ready yet), then the terminal when it is ready.
 */
export function chooseManagerTab(input: {
  stored?: ManagerTab
  preferChat: boolean
  terminalReady: boolean
}): ManagerTab {
  if (input.preferChat) return 'chat'
  if (input.stored !== undefined) return input.stored
  return input.terminalReady ? 'terminal' : 'chat'
}

/**
 * The project whose shell the manager docks: its first project, which is also the folder a
 * terminal manager runs in. Undefined when that project is `all` or not currently connected.
 */
export function managerShellProjectId(
  manager: Pick<ManagerSummary, 'projects' | 'connectedProjectIds'>,
): string | undefined {
  if (!Array.isArray(manager.projects)) return undefined
  const first = manager.projects[0]
  return first !== undefined && manager.connectedProjectIds.includes(first) ? first : undefined
}

/**
 * The shell a manager docks, in its home: the Workspace manager's own folder through its manager-scoped
 * shell route, any other manager's main project through the project terminal. Undefined when there is none.
 */
export function managerShellScope(
  manager: Pick<ManagerSummary, 'id' | 'projects' | 'connectedProjectIds' | 'workspace'>,
): TerminalScope | undefined {
  if (manager.workspace) {
    const { id } = manager
    return {
      key: `manager-shell:${id}`,
      runId: null,
      state: () => getManagerShell(id),
      create: (body) => createManagerShell(id, body),
      stop: (sessionId) => stopManagerShell(id, sessionId),
      write: (sessionId, data) => managerNativeTerminalIo(id, sessionId).write(data),
      io: (sessionId) => managerNativeTerminalIo(id, sessionId),
      // The workspace folder is no project: it has no scripts to offer.
      commands: async () => ({ commands: [] }),
    }
  }
  const projectId = managerShellProjectId(manager)
  return projectId === undefined ? undefined : projectTerminalScope(projectId)
}
