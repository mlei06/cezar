import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { managerKeys } from '@/api/managers'
import { queryKeys, workspaceQueryKeys } from '@/api/queries'
import type { ManagerMessage, ManagerSummary } from '@open-mercato/cezar-api-client'

import { ManagerChatRoute, forgetChatPlaces } from './manager-chat'
import { managerFixture } from './manager-fixtures'
import { managerViewStorageKey, readManagerView, writeManagerView } from './manager-view-state'

const terminalCalls = vi.hoisted(() => [] as Array<{ id: string; poll: boolean }>)
const phone = vi.hoisted(() => ({ value: false }))

vi.mock('./manager-native-terminal', () => ({
  useManagerTerminal: (id: string, options: { poll: boolean }) => {
    terminalCalls.push({ id, ...options })
    return {}
  },
  ManagerTerminalBody: ({ manager }: { manager: { id: string } }) => <div>Terminal body {manager.id}</div>,
  ManagerNativeTerminal: () => <button type="button">Manager terminal</button>,
}))
const dockProps = vi.hoisted(() => [] as Array<{ height: number; autoFocus?: boolean }>)
vi.mock('../task-workspace/terminal-drawer', () => ({
  TerminalDrawer: ({ scope, height, onClose, autoFocus }: { scope: { key: string }; height: number; onClose?: () => void; autoFocus?: boolean }) => {
    dockProps.push({ height, autoFocus })
    return (
      <div>
        <div data-testid="dock">{scope.key}</div>
        <button type="button" onClick={onClose}>Close dock</button>
      </div>
    )
  },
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

/** A Start session in the cockpit's terminal holds every listed manager. */
const started = () => server.managers.forEach((manager) => { manager.session = { where: 'cockpit' } })

beforeEach(() => {
  terminalCalls.length = 0
  dockProps.length = 0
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
  document.querySelectorAll('[data-test-dialog]').forEach((element) => element.remove())
  forgetChatPlaces()
  vi.unstubAllGlobals()
})

describe('manager Chat and Terminal tabs', () => {
  it('opens the terminal tab on a desktop visit when a Start session runs', async () => {
    started()
    renderAt('/manager/m1')
    expect(await screen.findByText('Terminal body m1')).toBeTruthy()
    expect(tab('Terminal').getAttribute('aria-selected')).toBe('true')
    expect(screen.queryByRole('button', { name: 'Manager terminal' })).toBeNull()
    expect(terminalCalls.at(-1)).toEqual({ id: 'm1', poll: true })
  })

  it('opens no session on a visit: no session shows Start and "3 waiting"', async () => {
    server.managers = [managerFixture({ id: 'm1', name: 'One', projects: ['beta'], waiting: 3 })]
    renderAt('/manager/m1')
    const start = await screen.findByRole('button', { name: 'Start' })
    expect(start.closest('header')).toBeTruthy()
    expect(screen.getByText('3 waiting')).toBeTruthy()
    expect(tab('Chat').getAttribute('aria-selected')).toBe('true')
    const fetches = vi.mocked(fetch).mock.calls.map(([url]) => String(url))
    expect(fetches.some((url) => url.includes('connect-terminal'))).toBe(false)
  })

  it('hides Start while a session holds the manager', async () => {
    server.managers = [managerFixture({ id: 'm1', name: 'One', projects: ['beta'], waiting: 3, session: { where: 'external', pid: 9 } })]
    renderAt('/manager/m1')
    await screen.findByRole('heading', { name: 'One' })
    expect(screen.queryByRole('button', { name: 'Start' })).toBeNull()
  })

  it('header shows the home', async () => {
    server.managers = [managerFixture({ id: 'm1', name: 'One', projects: ['beta'], home: '/src/beta' })]
    renderAt('/manager/m1')
    const home = await screen.findByText('/src/beta')
    expect(home.closest('header')).toBeTruthy()
  })

  it('gives a manager that is not autonomous the terminal tab too', async () => {
    server.managers = [managerFixture({ id: 'm1', name: 'One', projects: ['beta'], autonomous: false })]
    renderAt('/manager/m1')
    expect(await screen.findByRole('tab', { name: 'Terminal' })).toBeTruthy()
  })

  it('ties each tab to the region it shows', async () => {
    renderAt('/manager/m1')
    await screen.findByRole('textbox')
    expect(tab('Chat').getAttribute('aria-controls')).toBe(screen.getByRole('tabpanel', { name: 'Chat' }).id)
    pick(tab('Terminal'))
    expect(tab('Terminal').getAttribute('aria-controls')).toBe(screen.getByRole('tabpanel', { name: 'Terminal' }).id)
  })

  it('stays on chat when a decision is waiting, and badges the tab', async () => {
    server.managers = [managerFixture({ id: 'm1', autonomous: true, projects: ['beta'], pendingActions: 1, pendingQuestions: 1, session: { where: 'cockpit' } })]
    renderAt('/manager/m1')
    expect(await screen.findByRole('tab', { name: 'Chat, 2 waiting' })).toBeTruthy()
    expect(screen.queryByText('Terminal body m1')).toBeNull()
    expect(readManagerView('m1').tab).toBeUndefined()
  })

  it('remembers the tab the user picked for that manager only', async () => {
    started()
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

  // A hidden box reads 0 and may fire a scroll; neither is the reader moving (spec 2026-12-06-manager-terminal-tabs-design.md).
  it.each([
    ['their place', 600, 600],
    ['the tail', 1500, 2000],
  ])('brings the transcript back to %s after a switch to terminal and back', async (_, top, expected) => {
    renderAt('/manager/m1')
    await screen.findByRole('textbox')
    const box = document.querySelector<HTMLElement>('[data-slot="manager-transcript"]')!
    Object.defineProperty(box, 'scrollHeight', { value: 2000, configurable: true })
    Object.defineProperty(box, 'clientHeight', { value: 500, configurable: true })
    box.scrollTop = 1500
    fireEvent.scroll(box)
    box.scrollTop = top
    fireEvent.scroll(box)
    pick(tab('Terminal'))
    // What a browser does to a box it stops laying out.
    box.scrollTop = 0
    fireEvent.scroll(box)
    pick(tab('Chat'))
    expect(box.scrollTop).toBe(expected)
  })

  it('does not move a focused composer to the terminal when it becomes ready', async () => {
    const client = renderAt('/manager/m1')
    fireEvent.focus(await screen.findByRole('textbox'))
    started()
    act(() => client.setQueryData(managerKeys.list, { managers: server.managers.map((manager) => ({ ...manager })) }))
    await waitFor(() => expect(terminalCalls.at(-1)?.poll).toBe(false))
    expect(tab('Chat').getAttribute('aria-selected')).toBe('true')
    expect(screen.queryByText('Terminal body m1')).toBeNull()
  })

  it('moves an untouched chat to the terminal when it becomes ready', async () => {
    const client = renderAt('/manager/m1')
    await screen.findByRole('textbox')
    started()
    act(() => client.setQueryData(managerKeys.list, { managers: server.managers.map((manager) => ({ ...manager })) }))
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
    server.managers = [managerFixture({
      session: { where: 'cockpit' },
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

describe('manager docked project shell', () => {
  it("opens the project shell for the manager's own project and remembers it", async () => {
    renderAt('/manager/m1')
    fireEvent.click(await screen.findByRole('button', { name: 'Project shell' }))
    expect((await screen.findByTestId('dock')).textContent).toBe('project:beta')
    expect(screen.getByRole('button', { name: 'Project shell' }).getAttribute('aria-pressed')).toBe('true')
    expect(readManagerView('m1').dock.open).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Close dock' }))
    await waitFor(() => expect(screen.queryByTestId('dock')).toBeNull())
    expect(readManagerView('m1').dock.open).toBe(false)
  })

  it('toggles the dock with ` outside text fields, dialogs and menus only', async () => {
    renderAt('/manager/m1')
    await screen.findByRole('button', { name: 'Project shell' })
    fireEvent.keyDown(document.body, { key: '`' })
    expect(await screen.findByTestId('dock')).toBeTruthy()
    fireEvent.keyDown(screen.getByRole('textbox'), { key: '`' })
    expect(screen.getByTestId('dock')).toBeTruthy()
    fireEvent.keyDown(document.body, { key: '`', ctrlKey: true })
    expect(screen.getByTestId('dock')).toBeTruthy()
    const dialog = document.createElement('div')
    dialog.setAttribute('role', 'dialog')
    dialog.setAttribute('data-test-dialog', '')
    document.body.appendChild(dialog)
    fireEvent.keyDown(document.body, { key: '`' })
    expect(screen.getByTestId('dock')).toBeTruthy()
    dialog.remove()
    fireEvent.keyDown(document.body, { key: '`' })
    await waitFor(() => expect(screen.queryByTestId('dock')).toBeNull())
  })

  it('shows the dock under the terminal tab too', async () => {
    renderAt('/manager/m1')
    fireEvent.click(await screen.findByRole('button', { name: 'Project shell' }))
    await screen.findByTestId('dock')
    pick(tab('Terminal'))
    expect(screen.getByText('Terminal body m1')).toBeTruthy()
    expect(screen.getByTestId('dock')).toBeTruthy()
    // The tab choice and the dock share one stored record; neither write drops the other.
    expect(readManagerView('m1')).toMatchObject({ tab: 'terminal', dock: { open: true } })
  })

  it.each<[string, ManagerSummary['projects']]>([
    ['all projects', 'all'],
    ['an unregistered project', ['gone']],
  ])('has no shell for %s', async (_, projects) => {
    server.managers = [managerFixture({ id: 'm1', name: 'One', autonomous: true, projects })]
    renderAt('/manager/m1')
    await screen.findByRole('tablist')
    expect(screen.queryByRole('button', { name: 'Project shell' })).toBeNull()
    fireEvent.keyDown(document.body, { key: '`' })
    await act(async () => {})
    expect(screen.queryByTestId('dock')).toBeNull()
  })

  it("docks the Workspace manager's shell in its home through its own shell route", async () => {
    server.managers = [managerFixture({ id: 'm1', name: 'Workspace', autonomous: true, projects: 'all', workspace: true })]
    renderAt('/manager/m1')
    fireEvent.click(await screen.findByRole('button', { name: 'Workspace shell' }))
    expect((await screen.findByTestId('dock')).textContent).toBe('manager-shell:m1')
  })

  it('starts closed and restores a stored height', async () => {
    renderAt('/manager/m1')
    await screen.findByRole('button', { name: 'Project shell' })
    expect(screen.queryByTestId('dock')).toBeNull()
    cleanup()
    writeManagerView('m1', { dock: { open: true, height: 400 } })
    renderAt('/manager/m1')
    expect(await screen.findByTestId('dock')).toBeTruthy()
    expect(dockProps.at(-1)?.height).toBe(400)
  })

  it('leaves focus where it was when the dock is restored open, and focuses a dock the user opens', async () => {
    writeManagerView('m1', { tab: 'chat', dock: { open: true, height: 256 } })
    renderAt('/manager/m1')
    await screen.findByTestId('dock')
    expect(dockProps.every((props) => props.autoFocus === false)).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Project shell' }))
    await waitFor(() => expect(screen.queryByTestId('dock')).toBeNull())
    fireEvent.click(screen.getByRole('button', { name: 'Project shell' }))
    await screen.findByTestId('dock')
    expect(dockProps.at(-1)?.autoFocus).toBe(true)
  })

  it('leaves the focus to the terminal tab when the dock is restored open beside it', async () => {
    writeManagerView('m1', { tab: 'terminal', dock: { open: true, height: 256 } })
    renderAt('/manager/m1')
    expect(await screen.findByText('Terminal body m1')).toBeTruthy()
    await screen.findByTestId('dock')
    expect(dockProps.every((props) => props.autoFocus === false)).toBe(true)
  })
})
