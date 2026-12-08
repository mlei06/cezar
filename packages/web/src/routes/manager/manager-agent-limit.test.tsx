import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ManagerMessage } from '@open-mercato/cezar-api-client'
import { managerKeys } from '@/api/managers'
import { ManagerMessageRow } from './manager-message'

const origin = { id: 'sales', name: 'Sales' }

const card = (agentLimit: Extract<ManagerMessage, { kind: 'notice' }>['agentLimit']): ManagerMessage => ({
  kind: 'notice', id: 'agent-limit:claude:1', seq: 4, at: '2026-12-08T10:00:00Z', text: 'Claude is out of usage until 20:00', agentLimit,
})

function renderCard(message: ManagerMessage, runner?: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  client.setQueryData(managerKeys.list, { managers: [{ id: 'sales', ...(runner ? { runner } : {}) }] })
  const invalidate = vi.spyOn(client, 'invalidateQueries')
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <ManagerMessageRow message={message} origin={origin} onDecide={vi.fn()} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return { invalidate }
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})))
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('the Restart on another agent card', () => {
  it('says the agent is out of usage until its reset, with one button per other agent and account', () => {
    renderCard(card({ runner: 'claude', reason: 'usage-limit', until: '2026-12-08T20:00:00Z', options: [
      { runner: 'codex', agentProfile: 'work', label: 'Restart on Codex (Work)' },
      { runner: 'codex', agentProfile: 'home', label: 'Restart on Codex (Home)' },
    ] }))
    expect(document.querySelector('[data-slot="manager-agent-limit"]')?.textContent).toMatch(/^Claude is out of usage until /)
    expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual(['Restart on Codex (Work)', 'Restart on Codex (Home)'])
    // Nothing restarts until a click.
    expect(fetch).not.toHaveBeenCalled()
  })

  it('posts the chosen agent and account to restart-on and reconnects the terminal', async () => {
    const { invalidate } = renderCard(card({ runner: 'claude', reason: 'usage-limit', options: [{ runner: 'codex', agentProfile: 'work', label: 'Restart on Codex' }] }))
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ id: 'sales', runner: 'codex' }))
    fireEvent.click(screen.getByRole('button', { name: 'Restart on Codex' }))
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
    const [url, init] = vi.mocked(fetch).mock.calls[0]! as [string | URL | Request, RequestInit]
    expect(String(url instanceof Request ? url.url : url)).toContain('/api/v1/workspace/managers/sales/restart-on')
    expect(init.method ?? (url as Request).method).toBe('POST')
    expect(JSON.parse(String(init.body))).toEqual({ runner: 'codex', agentProfile: 'work' })
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ['manager', 'sales', 'connect-terminal'] }))
  })

  it('shows the note when the agent switched but no session opened', async () => {
    renderCard(card({ runner: 'codex', reason: 'usage-limit', options: [{ runner: 'claude', label: 'Restart on Claude' }] }), 'codex')
    const note = "Switched to Claude, but the session didn't open: this Claude Code version needs the experimental terminal. Open it from the Terminal tab."
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ id: 'sales', runner: 'claude', opened: false, note }))
    fireEvent.click(screen.getByRole('button', { name: 'Restart on Claude' }))
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe(note))
  })

  it('retires its buttons once the manager runs on another agent', () => {
    renderCard(card({ runner: 'claude', reason: 'usage-limit', options: [{ runner: 'codex', label: 'Restart on Codex' }] }), 'codex')
    expect((screen.getByRole('button', { name: 'Restart on Codex' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('asks for a new sign-in and, for a session in the owner\'s terminal, to close it first', () => {
    renderCard(card({ runner: 'codex', reason: 'auth', options: [{ runner: 'claude', label: 'Restart on Claude' }], external: true }))
    expect(document.querySelector('[data-slot="manager-agent-limit"]')?.textContent)
      .toContain('Codex needs you to sign in again. Close the Codex session in your terminal first.')
    expect(screen.getByRole('button', { name: 'Restart on Claude' })).toBeTruthy()
  })
})
