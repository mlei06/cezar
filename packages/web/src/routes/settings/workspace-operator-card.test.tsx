import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { queryKeys } from '@/api/queries'
import { WorkspaceOperatorCard } from './workspace-operator-card'

vi.mock('../task-workspace/terminal-pane', () => ({
  TerminalPane: () => null,
}))

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

function renderOperator(localHandoff: boolean, terminal = true, defaultFullAccess = false) {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } })
  client.setQueryData(queryKeys.health, { capabilities: { localHandoff, terminal, singleProject: false } })
  render(<QueryClientProvider client={client}><WorkspaceOperatorCard defaultFullAccess={defaultFullAccess} /></QueryClientProvider>)
}

it('hides the launcher when the host terminal is disabled', () => {
  renderOperator(false, false)
  expect(screen.queryByRole('button', { name: 'Open terminal' })).toBeNull()
})

it('sends the selected launch options and shows the manual command on a handoff failure', async () => {
  const bodies: unknown[] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url !== '/api/v1/workspace/operator/open') return Response.json({ profiles: [] })
    bodies.push(JSON.parse(String(init?.body)))
    return Response.json({ error: 'No terminal emulator could be opened.', command: 'cezar operator --runner codex --full-access --resume native-1' }, { status: 409 })
  }))
  renderOperator(true)
  fireEvent.click(screen.getByRole('switch', { name: 'Operator Full access' }))
  fireEvent.change(screen.getByRole('textbox', { name: 'Native session ID' }), { target: { value: 'native-1' } })
  fireEvent.click(screen.getByRole('button', { name: 'Open terminal' }))
  await waitFor(() => expect(bodies).toEqual([{ runner: 'codex', fullAccess: true, resume: 'native-1' }]))
  expect((await screen.findByRole('alert')).textContent).toContain('cezar operator --runner codex --full-access --resume native-1')
})

it('launches a hosted PTY and reattaches to it through the workspace session list', async () => {
  const bodies: unknown[] = []
  const session = { id: 'host-session', topic: 'terminal:host-session', exitCode: null, label: 'Operator · codex', startedAt: '2026-11-30T12:00:00Z' }
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/v1/workspace/operator/terminal') {
      if (init?.method === 'POST') {
        bodies.push(JSON.parse(String(init.body)))
        return Response.json(session, { status: 201 })
      }
      return Response.json({ available: true, sessions: bodies.length ? [session] : [] })
    }
    return Response.json({ profiles: [] })
  }))
  renderOperator(false)
  const launch = screen.getByRole<HTMLButtonElement>('button', { name: 'Open terminal' })
  await waitFor(() => expect(launch.disabled).toBe(false))
  fireEvent.click(launch)
  expect(await screen.findByRole('combobox', { name: 'Operator session' })).toBeTruthy()
  expect(bodies).toEqual([{ runner: 'codex' }])
})

it('can override a saved Full access default for one launch', async () => {
  const requests: unknown[] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url !== '/api/v1/workspace/operator/open') return Response.json({ profiles: [] })
    requests.push(JSON.parse(String(init?.body)))
    return Response.json({ opened: true })
  }))
  renderOperator(true, true, true)
  const toggle = screen.getByRole('switch', { name: 'Operator Full access' })
  expect(toggle.getAttribute('aria-checked')).toBe('true')
  fireEvent.click(toggle)
  fireEvent.click(screen.getByRole('button', { name: 'Open terminal' }))
  await waitFor(() => expect(requests).toEqual([{ runner: 'codex', fullAccess: false }]))
  await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'))
})
