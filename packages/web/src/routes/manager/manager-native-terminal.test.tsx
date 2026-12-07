import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ManagerNativeTerminal, ManagerTerminalBody, useManagerTerminal } from './manager-native-terminal'

const api = vi.hoisted(() => ({
  connectManagerTerminal: vi.fn(),
  getManagerNativeTerminal: vi.fn(async (): Promise<{ sessions: never[]; available?: boolean }> => ({ sessions: [] })),
  managerNativeTerminalIo: vi.fn(),
  openManagerNativeTerminal: vi.fn(),
}))
const phone = vi.hoisted(() => vi.fn(() => false))
vi.mock('@/api/client', () => api)
vi.mock('@/api/queries', () => ({ useHealth: () => ({ data: { capabilities: { terminal: true } } }) }))
vi.mock('@/lib/phone-app', () => ({ isPhone: phone, isCezarShell: () => false }))
vi.mock('../task-workspace/terminal-pane', () => ({ TerminalPane: ({ runId }: { runId: string }) => <div>Session {runId}</div> }))

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  phone.mockReturnValue(false)
})

function visit(preferChat: boolean, created = true, client = new QueryClient()) {
  api.connectManagerTerminal.mockResolvedValue({ kind: 'terminal', created, session: { id: 'native-session', label: 'Project manager · Sales', exitCode: null } })
  return render(<QueryClientProvider client={client}><ManagerNativeTerminal id="sales" preferChat={preferChat} /></QueryClientProvider>)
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
  expect(await screen.findByText('Session native-session')).toBeTruthy()
  expect(api.openManagerNativeTerminal).not.toHaveBeenCalled()
})

it('keeps the connected owner on screen when the session list still contains its predecessor', async () => {
  const client = new QueryClient()
  client.setQueryData(['manager', 'sales', 'native-terminal'], { sessions: [{ id: 'previous', label: 'Previous terminal', exitCode: 0 }] })
  // Keep the stale list visible until the next poll, as on a slow connection.
  api.getManagerNativeTerminal.mockImplementationOnce(() => new Promise(() => {}))
  visit(false, true, client)
  expect(await screen.findByText('Session native-session')).toBeTruthy()
  expect(screen.queryByText('Session previous')).toBeNull()
  expect(api.managerNativeTerminalIo).not.toHaveBeenCalledWith('sales', 'previous')
})

// Stands in for the docked terminal: the hook plus the body, with no pop-up around them.
function Body({ fill }: { fill?: boolean }) {
  const terminal = useManagerTerminal('sales', { connect: true, poll: true })
  return <ManagerTerminalBody id="sales" terminal={terminal} fill={fill} />
}

it('renders the launch controls in the body when no terminal runs', async () => {
  api.connectManagerTerminal.mockResolvedValue({ kind: 'ordinary', experimentalClaude: true })
  api.getManagerNativeTerminal.mockResolvedValue({ sessions: [], available: true })
  render(<QueryClientProvider client={new QueryClient()}><Body fill /></QueryClientProvider>)
  expect(await screen.findByRole('button', { name: 'Open experimental Claude project terminal' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Open native session' })).toBeTruthy()
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('fills its container with the connected session', async () => {
  api.connectManagerTerminal.mockResolvedValue({ kind: 'terminal', created: false, session: { id: 'native-session', label: 'Project manager · Sales', exitCode: null } })
  render(<QueryClientProvider client={new QueryClient()}><Body fill /></QueryClientProvider>)
  const pane = await screen.findByText('Session native-session')
  expect(pane.closest('[data-slot="manager-terminal-pane"]')?.className).toContain('flex-1')
  // A flex child, not a percentage height, so the pane never depends on its parent's height.
  const body = pane.closest('[data-slot="manager-terminal-body"]')
  expect(body?.className).toContain('flex-1')
  expect(body?.className).not.toContain('h-full')
})

const EXTERNAL = 'Connected to your project terminal. Messages here and in the terminal share one conversation.'

it('says the tab is connected to the project terminal when the manager runs in the user\'s own shell', async () => {
  api.connectManagerTerminal.mockResolvedValue({ kind: 'external' })
  render(<QueryClientProvider client={new QueryClient()}><Body fill /></QueryClientProvider>)
  expect(await screen.findByText(EXTERNAL)).toBeTruthy()
})

it('keeps the pop-up to one copy of the external sentence', async () => {
  api.connectManagerTerminal.mockResolvedValue({ kind: 'external' })
  render(<QueryClientProvider client={new QueryClient()}><ManagerNativeTerminal id="sales" preferChat /></QueryClientProvider>)
  fireEvent.click(screen.getByRole('button', { name: 'Manager terminal' }))
  await waitFor(() => expect(screen.getByRole('dialog').textContent).toContain(EXTERNAL))
  expect(screen.getAllByText(EXTERNAL)).toHaveLength(1)
})

it('says it is connecting until the connection answers', async () => {
  api.connectManagerTerminal.mockImplementation(() => new Promise(() => {}))
  render(<QueryClientProvider client={new QueryClient()}><Body fill /></QueryClientProvider>)
  expect((await screen.findByRole('status')).textContent).toBe('Connecting…')
})
