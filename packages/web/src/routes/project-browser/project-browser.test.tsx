import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { projectBrowserClient } from '@/api/client'
import { ProjectBrowserRoute } from './project-browser'

vi.mock('@/api/client', () => ({ projectBrowserClient: vi.fn() }))
vi.mock('@/api/queries', () => ({
  useHealth: () => ({ data: { capabilities: { projectBrowser: true } } }),
  useRuns: () => ({ data: [] }),
}))
vi.mock('@/lib/project-router', () => ({ useActiveProjectId: () => 'fixture' }))

afterEach(cleanup)

it('sends typed text to the browser without firing cockpit shortcuts', async () => {
  const action = vi.fn().mockResolvedValue({ tabs: [] })
  vi.mocked(projectBrowserClient).mockReturnValue({
    list: vi.fn().mockResolvedValue({ sessions: [{ id: 'session', name: 'Fixture', activeTabId: 'tab' }] }),
    action,
    screenshot: () => '/fixture.png',
    start: vi.fn(),
    close: vi.fn(),
    control: vi.fn(),
    navigate: vi.fn(),
  })
  const shortcut = vi.fn()
  window.addEventListener('keydown', shortcut)
  const client = new QueryClient()

  try {
    render(<QueryClientProvider client={client}><ProjectBrowserRoute /></QueryClientProvider>)
    const view = await screen.findByRole('img', { name: 'Live browser view' })
    view.focus()
    fireEvent.keyDown(view, { key: 'k' })
    await waitFor(() => expect(action).toHaveBeenCalledWith('session', { kind: 'text', tabId: 'tab', text: 'k' }))
    expect(shortcut).not.toHaveBeenCalled()

    fireEvent.keyDown(view, { key: 'Escape', shiftKey: true })
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Browser address' }))
  } finally {
    window.removeEventListener('keydown', shortcut)
    client.clear()
  }
})
