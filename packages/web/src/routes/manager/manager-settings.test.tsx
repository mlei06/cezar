import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { workspaceQueryKeys } from '@/api/queries'
import { TOUCH_PRIMARY_QUERY } from '@/lib/enter-key'

import { managerFixture } from './manager-fixtures'
import { ManagerSettings, PersonaDialog } from './manager-settings'

afterEach(cleanup)

describe('PersonaDialog', () => {
  it('saves a chosen mascot without changing its instructions or legacy avatar', async () => {
    const onSave = vi.fn(() => Promise.resolve())
    const manager = managerFixture({ avatar: 7, instructions: 'Review safely' })
    render(<PersonaDialog manager={manager} open onOpenChange={vi.fn()} onSave={onSave} />)
    fireEvent.click(screen.getByRole('radio', { name: 'Reviewer' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(onSave).toHaveBeenCalledWith({ name: manager.name, instructions: 'Review safely', avatar: 7, mascot: 'reviewer' })
  })

  it('keeps an existing avatar when no mascot was selected', () => {
    const onSave = vi.fn(() => Promise.resolve())
    const manager = managerFixture({ avatar: 7 })
    render(<PersonaDialog manager={manager} open onOpenChange={vi.fn()} onSave={onSave} />)
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(onSave).toHaveBeenCalledWith({ name: manager.name, instructions: manager.instructions, avatar: 7 })
  })
})

describe('PersonaDialog on a phone', () => {
  it('keeps Save out of the scrolling body and the name first', () => {
    render(<PersonaDialog manager={managerFixture({ mascot: 'scout' })} open onOpenChange={() => {}} onSave={() => Promise.resolve()} />)
    const save = screen.getByRole('button', { name: 'Save' })
    const name = screen.getByRole('textbox', { name: 'Name' })
    const body = name.closest('.overflow-y-auto')
    expect(body).not.toBeNull()
    expect(body!.contains(save)).toBe(false)
    expect(body!.firstElementChild!.contains(name)).toBe(true)
    expect(body!.contains(screen.getByRole('textbox', { name: 'Instructions' }))).toBe(true)
  })

  it('opens as the approval sheet: pinned to the bottom below md, above the keyboard', () => {
    render(<PersonaDialog manager={managerFixture({ mascot: 'scout' })} open onOpenChange={() => {}} onSave={() => Promise.resolve()} />)
    const sheet = screen.getByRole('dialog')
    expect(sheet.dataset.slot).toBe('manager-persona-sheet')
    for (const token of ['max-md:bottom-[var(--kb,0px)]', 'max-md:rounded-b-none', 'max-md:data-[state=open]:slide-in-from-bottom', 'grid-rows-[auto_minmax(0,1fr)_auto]']) {
      expect(sheet.className).toContain(token)
    }
    expect(screen.getByRole('button', { name: 'Save' }).className).toContain('h-11')
  })

  function stubTouch(touch: boolean) {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: touch && query === TOUCH_PRIMARY_QUERY, media: query, addEventListener() {}, removeEventListener() {},
    }))
  }

  it('does not focus Name on a touch-primary device, so no keyboard covers the form', async () => {
    stubTouch(true)
    try {
      render(<PersonaDialog manager={managerFixture({ mascot: 'scout' })} open onOpenChange={() => {}} onSave={() => Promise.resolve()} />)
      const dialog = await screen.findByRole('dialog')
      await waitFor(() => expect(document.activeElement).toBe(dialog))
      expect(document.activeElement).not.toBe(screen.getByRole('textbox', { name: 'Name' }))
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('still focuses Name with a mouse', async () => {
    stubTouch(false)
    try {
      render(<PersonaDialog manager={managerFixture({ mascot: 'scout' })} open onOpenChange={() => {}} onSave={() => Promise.resolve()} />)
      const name = screen.getByRole('textbox', { name: 'Name' })
      await waitFor(() => expect(document.activeElement).toBe(name))
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('ManagerSettings', () => {
  it('draws its actions as the same quiet rows as the pickers', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={client}><ManagerSettings manager={managerFixture()} onPatch={vi.fn()} /></QueryClientProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'Manager settings' }))
    const picker = await screen.findByRole('button', { name: 'Attention check cadence' })
    expect(screen.getByRole('switch', { name: 'Cancel or switch any task' })).toBeTruthy()
    expect(screen.getByText('Cancel or switch any task').title).toContain('another vendor or use another account’s quota')
    const rows = ['Persona…', 'Connectors…', 'Check now', 'Delete…'].map((name) => screen.getByRole('button', { name }))
    for (const row of rows) {
      expect(row.dataset.slot).toBe('manager-menu-row')
      for (const token of ['min-h-8', 'pointer-coarse:min-h-11', 'px-1.5', 'text-sm', 'w-full']) expect(row.className).toContain(token)
      expect(row.querySelector('svg')).not.toBeNull()
    }
    expect(picker.className.split(' ').filter((token) => !rows[0]!.className.includes(token))).toEqual([])
  })

  it.each([
    ['Persona…', 'Cancel'],
    ['Delete…', 'Cancel'],
    ['Persona…', 'Escape'],
    ['Delete…', 'Escape'],
  ])('returns focus to the settings button when %s closes on %s', async (item, how) => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={client}><ManagerSettings manager={managerFixture()} onPatch={vi.fn()} /></QueryClientProvider>)
    const trigger = screen.getByRole('button', { name: 'Manager settings' })
    fireEvent.click(trigger)
    fireEvent.click(await screen.findByRole('button', { name: item }))
    const dialog = await screen.findByRole(item === 'Delete…' ? 'alertdialog' : 'dialog')
    if (how === 'Escape') fireEvent.keyDown(dialog, { key: 'Escape' })
    else fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole(item === 'Delete…' ? 'alertdialog' : 'dialog')).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(trigger))
  })

  it('gives the Workspace manager no Delete and locked projects', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={client}><ManagerSettings manager={managerFixture({ name: 'Workspace', workspace: true })} onPatch={vi.fn()} /></QueryClientProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'Manager settings' }))
    await screen.findByRole('button', { name: 'Persona…' })
    expect(screen.queryByRole('button', { name: 'Delete…' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Connected projects' })).toBeNull()
    expect(document.querySelector('[data-slot="manager-projects-locked"]')?.textContent).toBe('All projects')
  })

  it('counts granted connectors and opens their dialog', async () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})))
    try {
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
      const manager = managerFixture({ connectors: { a: { level: 'read' }, b: { level: 'off', tools: { t: 'deny' } } } })
      render(<QueryClientProvider client={client}><ManagerSettings manager={manager} onPatch={vi.fn()} /></QueryClientProvider>)
      fireEvent.click(screen.getByRole('button', { name: 'Manager settings' }))
      fireEvent.click(await screen.findByRole('button', { name: 'Connectors (1)…' }))
      expect(await screen.findByRole('dialog', { name: 'Connectors' })).toBeTruthy()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('has no jobs editor and no autonomy switch', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={client}><ManagerSettings manager={managerFixture({ jobs: [{ id: 'j1', name: 'Nightly', prompt: 'x', everyMinutes: 60, enabled: true }], autonomous: true })} onPatch={vi.fn()} /></QueryClientProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'Manager settings' }))
    await screen.findByRole('button', { name: 'Attention check cadence' })
    expect(screen.queryByRole('switch', { name: 'Act without asking' })).toBeNull()
    expect(screen.queryByRole('button', { name: /^Jobs/ })).toBeNull()
    // The shell allow-list was for background turns; a terminal session asks in its own terminal.
    expect(screen.queryByRole('button', { name: /^Shell access/ })).toBeNull()
  })

  it('offers the main project once two are listed and shows the server\'s refusal inline', async () => {
    const refusal = 'Beta is already the main project of Shop.'
    const calls: unknown[] = []
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'PATCH') {
        calls.push(JSON.parse(String(init.body)))
        return new Response(JSON.stringify({ error: refusal }), { status: 409, headers: { 'content-type': 'application/json' } })
      }
      return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
    }))
    Element.prototype.scrollIntoView = vi.fn()
    try {
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
      client.setQueryData(workspaceQueryKeys.projects, { projects: [{ id: 'alpha', name: 'Alpha' }, { id: 'beta', name: 'Beta' }], bootProject: 'alpha', projectsDir: '' })
      const onPatch = vi.fn()
      render(<QueryClientProvider client={client}><ManagerSettings manager={managerFixture({ projects: ['alpha', 'beta'] })} onPatch={onPatch} /></QueryClientProvider>)
      fireEvent.click(screen.getByRole('button', { name: 'Manager settings' }))
      fireEvent.keyDown(await screen.findByRole('combobox', { name: 'Main project' }), { key: 'ArrowDown' })
      fireEvent.click(await screen.findByRole('option', { name: 'Beta' }))
      expect((await screen.findByRole('alert')).textContent).toBe(refusal)
      expect(calls).toEqual([{ projects: ['beta', 'alpha'] }])
      expect(onPatch).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
