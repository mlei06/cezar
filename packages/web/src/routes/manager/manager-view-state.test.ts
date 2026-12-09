import { afterEach, describe, expect, it, vi } from 'vitest'

import { DEFAULT_DRAWER_HEIGHT, MIN_DRAWER_HEIGHT } from '../task-workspace/drawer-state'
import {
  chooseManagerTab,
  managerShellProjectId,
  managerShellScope,
  managerViewStorageKey,
  readManagerView,
  writeManagerView,
} from './manager-view-state'

afterEach(() => {
  localStorage.clear()
})

describe('manager view state', () => {
  it('defaults to no remembered tab and a closed dock at the default height', () => {
    expect(readManagerView('m1')).toEqual({ dock: { open: false, height: DEFAULT_DRAWER_HEIGHT } })
  })

  it('round-trips a choice per manager', () => {
    writeManagerView('m1', { tab: 'terminal', dock: { open: true, height: 300 } })
    expect(readManagerView('m1')).toEqual({ tab: 'terminal', dock: { open: true, height: 300 } })
    expect(readManagerView('m2').tab).toBeUndefined()
  })

  it.each(['not json', '{"tab":"files","dock":{"open":"yes","height":"huge"}}', '[]', 'null'])(
    'falls back to defaults for %s',
    (raw) => {
      localStorage.setItem(managerViewStorageKey('m1'), raw)
      expect(readManagerView('m1')).toEqual({ dock: { open: false, height: DEFAULT_DRAWER_HEIGHT } })
    },
  )

  it('clamps a stored height', () => {
    localStorage.setItem(managerViewStorageKey('m1'), JSON.stringify({ dock: { open: true, height: 5 } }))
    expect(readManagerView('m1').dock).toEqual({ open: true, height: MIN_DRAWER_HEIGHT })
  })

  it('namespaces the storage key per manager', () => {
    expect(managerViewStorageKey('m1')).toBe('cez-manager-view:m1')
  })

  it.each([
    [{ stored: 'terminal', preferChat: true, terminalReady: true }, 'chat'],
    [{ stored: 'chat', preferChat: false, terminalReady: true }, 'chat'],
    [{ stored: 'terminal', preferChat: false, terminalReady: false }, 'terminal'],
    [{ preferChat: false, terminalReady: true }, 'terminal'],
    [{ preferChat: false, terminalReady: false }, 'chat'],
  ] as const)('chooseManagerTab(%o) is %s', (input, tab) => {
    expect(chooseManagerTab(input)).toBe(tab)
  })
})

describe('managerShellProjectId', () => {
  it.each<[Parameters<typeof managerShellProjectId>[0], string | undefined]>([
    [{ projects: ['beta'], connectedProjectIds: ['beta'] }, 'beta'],
    [{ projects: ['beta', 'alpha'], connectedProjectIds: ['alpha', 'beta'] }, 'beta'],
    [{ projects: ['gone'], connectedProjectIds: [] }, undefined],
    [{ projects: 'all', connectedProjectIds: ['alpha', 'beta'] }, undefined],
  ])('managerShellProjectId(%o) is %s', (manager, id) => {
    expect(managerShellProjectId(manager)).toBe(id)
  })
})

describe('managerShellScope', () => {
  it("is the Workspace manager's own shell, a project manager's main project, or none", () => {
    expect(managerShellScope({ id: 'ws', projects: 'all', connectedProjectIds: ['alpha'], workspace: true })?.key).toBe('manager-shell:ws')
    expect(managerShellScope({ id: 'm1', projects: ['beta'], connectedProjectIds: ['beta'] })?.key).toBe('project:beta')
    expect(managerShellScope({ id: 'm2', projects: 'all', connectedProjectIds: ['alpha'] })).toBeUndefined()
  })

  it('opens and stops the Workspace shell through its manager route', async () => {
    const calls: Array<[string, string]> = []
    vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
      calls.push([init?.method ?? 'GET', input])
      return new Response(JSON.stringify({ stopped: true }), { status: 200, headers: { 'content-type': 'application/json' } })
    }))
    try {
      const scope = managerShellScope({ id: 'ws', projects: 'all', connectedProjectIds: [], workspace: true })!
      await scope.stop('s1')
      await scope.state()
      expect(calls).toEqual([
        ['DELETE', '/api/v1/workspace/managers/ws/shell/s1'],
        ['GET', '/api/v1/workspace/managers/ws/shell'],
      ])
      expect(await scope.commands()).toEqual({ commands: [] })
    } finally { vi.unstubAllGlobals() }
  })
})
