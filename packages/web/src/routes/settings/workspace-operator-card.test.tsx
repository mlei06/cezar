import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { queryKeys } from '@/api/queries'
import { WorkspaceOperatorCard } from './workspace-operator-card'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

function renderOperator(localHandoff: boolean) {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } })
  client.setQueryData(queryKeys.health, { capabilities: { localHandoff, terminal: true, singleProject: false } })
  render(<QueryClientProvider client={client}><WorkspaceOperatorCard /></QueryClientProvider>)
}

it('only offers the native launch on a local cockpit', () => {
  renderOperator(false)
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
