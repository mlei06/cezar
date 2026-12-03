import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ManagerNativeTerminal } from './manager-native-terminal'

const api = vi.hoisted(() => ({
  connectManagerTerminal: vi.fn(),
  getManagerNativeTerminal: vi.fn(async () => ({ sessions: [] })),
  managerNativeTerminalIo: vi.fn(),
  openManagerNativeTerminal: vi.fn(),
}))
const phone = vi.hoisted(() => vi.fn(() => false))
vi.mock('@/api/client', () => api)
vi.mock('@/api/queries', () => ({ useHealth: () => ({ data: { capabilities: { terminal: true } } }) }))
vi.mock('@/lib/phone-app', () => ({ isPhone: phone, isCezarShell: () => false }))
vi.mock('../task-workspace/terminal-pane', () => ({ TerminalPane: () => <div>Session</div> }))

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  phone.mockReturnValue(false)
})

function visit(preferChat: boolean, created = true) {
  api.connectManagerTerminal.mockResolvedValue({ kind: 'terminal', created, session: { id: 'native-session', label: 'Sales terminal', exitCode: null } })
  return render(<QueryClientProvider client={new QueryClient()}><ManagerNativeTerminal id="sales" preferChat={preferChat} /></QueryClientProvider>)
}

it('keeps a phone in chat until the operator explicitly opens the terminal', async () => {
  phone.mockReturnValue(true)
  visit(false)
  expect(api.connectManagerTerminal).not.toHaveBeenCalled()
  expect(screen.queryByRole('dialog')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Manager terminal' }))
  expect(await screen.findByRole('dialog')).toBeTruthy()
  expect(api.connectManagerTerminal).toHaveBeenCalledTimes(1)
})

it('connects a desktop in the background when its visit has a decision or a draft', async () => {
  visit(true)
  await waitFor(() => expect(api.connectManagerTerminal).toHaveBeenCalledTimes(1))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(api.getManagerNativeTerminal).not.toHaveBeenCalled()
})

it.each([true, false])('opens the project terminal on a regular desktop visit (created=%s)', async created => {
  visit(false, created)
  expect(await screen.findByText('Session')).toBeTruthy()
  expect(api.openManagerNativeTerminal).not.toHaveBeenCalled()
})
