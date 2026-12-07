import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { queryKeys, workspaceQueryKeys } from '@/api/queries'
import type { ManagerMessage, ManagerSummary } from '@open-mercato/cezar-api-client'

import { ManagerChatRoute, forgetChatPlaces } from './manager-chat'
import { managerFixture } from './manager-fixtures'
import { managerViewStorageKey, readManagerView, writeManagerView } from './manager-view-state'

const terminal = vi.hoisted(() => ({ ready: false }))
const terminalCalls = vi.hoisted(() => [] as Array<{ id: string; connect: boolean; poll: boolean }>)
const phone = vi.hoisted(() => ({ value: false }))

vi.mock('./manager-native-terminal', () => ({
  useManagerTerminal: (id: string, options: { connect: boolean; poll: boolean }) => {
    terminalCalls.push({ id, ...options })
    return { ...terminal }
  },
  ManagerTerminalBody: ({ id }: { id: string }) => <div>Terminal body {id}</div>,
  ManagerNativeTerminal: () => <button type="button">Manager terminal</button>,
}))
vi.mock('@/lib/phone-app', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/phone-app')>()),
  isPhone: () => phone.value,
  isCezarShell: () => false,
}))

let server: { managers: ManagerSummary[]; messages: ManagerMessage[] }

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

function stubServer() {
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'
    if (input === '/api/v1/workspace/managers' && method === 'GET') return json({ managers: server.managers })
    if (input.endsWith('/records') && method === 'GET') return json({ projects: [] })
    if (/\/messages\?/.test(input)) return json({ messages: server.messages, hasMore: false })
    return json({})
  }))
}

function GoTo() {
  const navigate = useNavigate()
  return <button type="button" hidden data-testid="go-m2" onClick={() => void navigate('/manager/m2')} />
}

function renderAt(entry: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  client.setQueryData(queryKeys.health, { capabilities: { managers: true, terminal: true }, defaultRunner: 'claude', bootProject: 'alpha', checks: [] })
  client.setQueryData(workspaceQueryKeys.projects, {
    projects: [{ id: 'alpha', name: 'Alpha' }, { id: 'beta', name: 'Beta' }],
    bootProject: 'alpha',
    projectsDir: '',
  })
  client.setQueryData(workspaceQueryKeys.runsIndex, { runs: [] })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[entry]}>
        <GoTo />
        <Routes>
          <Route path="/manager/:id" element={<ManagerChatRoute />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return client
}

const tab = (name: string) => screen.getByRole('tab', { name })
// Radix tabs select on mousedown, as the settings tab tests do.
const pick = (element: HTMLElement) => fireEvent.mouseDown(element, { button: 0, ctrlKey: false })

beforeEach(() => {
  terminal.ready = false
  terminalCalls.length = 0
  phone.value = false
  server = {
    managers: [
      managerFixture({ id: 'm1', name: 'One', autonomous: true, projects: ['beta'] }),
      managerFixture({ id: 'm2', name: 'Two', autonomous: true, projects: ['beta'] }),
    ],
    messages: [],
  }
  localStorage.removeItem(managerViewStorageKey('m1'))
  localStorage.removeItem(managerViewStorageKey('m2'))
  stubServer()
  Element.prototype.scrollIntoView = vi.fn()
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} takeRecords() { return [] } })
})
afterEach(() => {
  cleanup()
  forgetChatPlaces()
  vi.unstubAllGlobals()
})

describe('manager Chat and Terminal tabs', () => {
  it('opens the terminal tab on a desktop visit once the terminal is ready', async () => {
    terminal.ready = true
    renderAt('/manager/m1')
    expect(await screen.findByText('Terminal body m1')).toBeTruthy()
    expect(tab('Terminal').getAttribute('aria-selected')).toBe('true')
    expect(screen.queryByRole('button', { name: 'Manager terminal' })).toBeNull()
    expect(terminalCalls.at(-1)).toEqual({ id: 'm1', connect: true, poll: true })
  })

  it('stays on chat when a decision is waiting, and badges the tab', async () => {
    terminal.ready = true
    server.managers = [managerFixture({ id: 'm1', autonomous: true, projects: ['beta'], pendingActions: 1, pendingQuestions: 1 })]
    renderAt('/manager/m1')
    expect(await screen.findByRole('tab', { name: 'Chat, 2 waiting' })).toBeTruthy()
    expect(screen.queryByText('Terminal body m1')).toBeNull()
    expect(readManagerView('m1').tab).toBeUndefined()
  })

  it('remembers the tab the user picked for that manager only', async () => {
    terminal.ready = true
    renderAt('/manager/m1')
    await screen.findByText('Terminal body m1')
    pick(tab('Chat'))
    expect(tab('Chat').getAttribute('aria-selected')).toBe('true')
    expect(readManagerView('m1').tab).toBe('chat')
    expect(readManagerView('m2').tab).toBeUndefined()
  })

  it('keeps a draft across a switch to terminal and back', async () => {
    renderAt('/manager/m1')
    fireEvent.change(await screen.findByRole('textbox'), { target: { value: 'half a thought' } })
    pick(tab('Terminal'))
    expect(screen.getByText('Terminal body m1')).toBeTruthy()
    pick(tab('Chat'))
    expect(screen.queryByText('Terminal body m1')).toBeNull()
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('half a thought')
    // The page keeps drafts per manager for the module's life; a leftover draft would force Chat next test.
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '' } })
  })

  it('does not move a focused composer to the terminal when it becomes ready', async () => {
    const client = renderAt('/manager/m1')
    fireEvent.focus(await screen.findByRole('textbox'))
    terminal.ready = true
    // Any re-render picks up the now-ready terminal; a health refresh is one.
    act(() => client.setQueryData(queryKeys.health, { capabilities: { managers: true, terminal: true }, defaultRunner: 'claude', bootProject: 'alpha', checks: [] }))
    await waitFor(() => expect(terminalCalls.at(-1)?.poll).toBe(false))
    expect(tab('Chat').getAttribute('aria-selected')).toBe('true')
    expect(screen.queryByText('Terminal body m1')).toBeNull()
  })

  it('moves an untouched chat to the terminal when it becomes ready', async () => {
    const client = renderAt('/manager/m1')
    await screen.findByRole('textbox')
    terminal.ready = true
    act(() => client.setQueryData(queryKeys.health, { capabilities: { managers: true, terminal: true }, defaultRunner: 'claude', bootProject: 'alpha', checks: [] }))
    expect(await screen.findByText('Terminal body m1')).toBeTruthy()
    expect(readManagerView('m1').tab).toBeUndefined()
  })

  it("shows the second manager's own tab after navigating between managers", async () => {
    writeManagerView('m1', { tab: 'terminal', dock: { open: false, height: 256 } })
    writeManagerView('m2', { tab: 'chat', dock: { open: false, height: 256 } })
    renderAt('/manager/m1')
    expect(await screen.findByText('Terminal body m1')).toBeTruthy()
    fireEvent.click(screen.getByTestId('go-m2'))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Two' })).toBeTruthy())
    expect(tab('Chat').getAttribute('aria-selected')).toBe('true')
    expect(screen.queryByText(/Terminal body/)).toBeNull()
  })

  it.each([
    ['phone', true, true],
    ['inactive manager', false, false],
  ])("keeps today's single view for a %s", async (_, isPhoneValue, active) => {
    phone.value = isPhoneValue
    terminal.ready = true
    server.managers = [managerFixture({
      id: 'm1',
      name: 'One',
      projects: ['beta'],
      autonomous: true,
      ...(active ? {} : { inactive: { since: '2026-12-01T00:00:00.000Z' } }),
    })]
    renderAt('/manager/m1')
    await screen.findByRole('heading', { name: 'One' })
    expect(screen.queryByRole('tablist')).toBeNull()
    expect(screen.queryByText('Terminal body m1')).toBeNull()
    if (isPhoneValue) expect(screen.getByRole('button', { name: 'Manager terminal' })).toBeTruthy()
    else expect(screen.queryByRole('button', { name: 'Manager terminal' })).toBeNull()
  })
})
