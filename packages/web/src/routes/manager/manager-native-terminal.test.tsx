import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { ManagerSummary } from '@open-mercato/cezar-api-client'
import { ManagerNativeTerminal, ManagerTerminalBody, useManagerTerminal } from './manager-native-terminal'
import { managerFixture } from './manager-fixtures'

const api = vi.hoisted(() => ({
  connectManagerTerminal: vi.fn(),
  getManagerNativeTerminal: vi.fn(async (): Promise<{ sessions: unknown[]; available?: boolean }> => ({ sessions: [] })),
  managerNativeTerminalIo: vi.fn(),
}))
const restart = vi.hoisted(() => ({ mutate: vi.fn(), isPending: false }))
vi.mock('@/api/client', () => api)
vi.mock('@/api/managers', () => ({ managerKeys: { list: ['managers'] }, useRestartManagerOn: () => restart }))
vi.mock('@/api/queries', () => ({
  useHealth: () => ({ data: { capabilities: { terminal: true }, defaultRunner: 'claude' } }),
  useProviderStatus: () => ({ data: undefined }),
  useAgentProfiles: () => ({ data: undefined }),
}))
vi.mock('../task-workspace/terminal-pane', () => ({ TerminalPane: ({ runId }: { runId: string }) => <div>Session {runId}</div> }))

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  api.getManagerNativeTerminal.mockImplementation(async () => ({ sessions: [] }))
})

const LIVE = { id: 'native-session', label: 'Project manager · Claude (experimental)', exitCode: null }

// Stands in for the docked terminal: the hook plus the body, with no pop-up around them.
function Body({ manager }: { manager: ManagerSummary }) {
  const terminal = useManagerTerminal(manager.id, { poll: true })
  return <ManagerTerminalBody manager={manager} terminal={terminal} fill />
}

const renderBody = (manager: ManagerSummary) =>
  render(<QueryClientProvider client={new QueryClient()}><Body manager={manager} /></QueryClientProvider>)

it('opens nothing on a visit, and the pop-up only on a tap', async () => {
  render(<QueryClientProvider client={new QueryClient()}><ManagerNativeTerminal manager={managerFixture({ id: 'sales' })} /></QueryClientProvider>)
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(api.getManagerNativeTerminal).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Manager terminal' }))
  expect(await screen.findByRole('dialog')).toBeTruthy()
  expect(await screen.findByRole('button', { name: 'Start' })).toBeTruthy()
  expect(api.connectManagerTerminal).not.toHaveBeenCalled()
})

it('no session shows Start, and Open native session is gone', async () => {
  renderBody(managerFixture({ id: 'sales', waiting: 3 }))
  expect(await screen.findByRole('button', { name: 'Start' })).toBeTruthy()
  expect(screen.getByText('3 waiting')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Open native session' })).toBeNull()
  expect(screen.queryByText(/Full access for this launch/)).toBeNull()
  expect(api.connectManagerTerminal).not.toHaveBeenCalled()
})

it('Start opens a fresh session; the menu continues the last conversation', async () => {
  api.connectManagerTerminal.mockResolvedValue({ kind: 'terminal', created: true, session: LIVE })
  renderBody(managerFixture({ id: 'sales' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Start' }))
  await waitFor(() => expect(api.connectManagerTerminal).toHaveBeenCalledWith('sales', { fresh: true }))
  fireEvent.pointerDown(screen.getByRole('button', { name: 'More ways to start' }), { button: 0, ctrlKey: false })
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Continue last conversation' }))
  await waitFor(() => expect(api.connectManagerTerminal).toHaveBeenCalledWith('sales', { resume: true }))
})

it('external session shows Running in your terminal', async () => {
  renderBody(managerFixture({ id: 'sales', session: { where: 'external', pid: 4242 } }))
  expect((await screen.findByRole('status')).textContent).toBe('Running in your terminal (pid 4242)')
  expect(screen.queryByRole('button', { name: 'Start' })).toBeNull()
})

it('shows the Start session the cockpit runs, filling its container', async () => {
  api.getManagerNativeTerminal.mockResolvedValue({ sessions: [{ id: 'old', label: 'Earlier', exitCode: 0 }, LIVE], available: true })
  renderBody(managerFixture({ id: 'sales', session: { where: 'cockpit', pid: 77 } }))
  const pane = await screen.findByText('Session native-session')
  expect(screen.queryByText('Session old')).toBeNull()
  expect(pane.closest('[data-slot="manager-terminal-pane"]')?.className).toContain('flex-1')
  // A flex child, not a percentage height, so the pane never depends on its parent's height.
  const body = pane.closest('[data-slot="manager-terminal-body"]')
  expect(body?.className).toContain('flex-1')
  expect(body?.className).not.toContain('h-full')
  expect(screen.queryByRole('button', { name: 'Start' })).toBeNull()
})

it('says it is connecting until the cockpit session answers', async () => {
  api.getManagerNativeTerminal.mockImplementation(() => new Promise(() => {}))
  renderBody(managerFixture({ id: 'sales', session: { where: 'cockpit' } }))
  expect((await screen.findByRole('status')).textContent).toBe('Connecting…')
})
