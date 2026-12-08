import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { AccountPicker, MainProjectSelect, ManagerRunnerPicker, ModelPicker, ProjectsPicker, RefreshPicker, TaskRunnerPicker } from './manager-pickers'

vi.mock('@/api/queries', () => ({
  useProjects: () => ({ data: { projects: [
    { id: 'alpha', name: 'Alpha' },
    { id: 'beta', name: 'Beta' },
    { id: 'gamma', name: 'Gamma' },
  ] } }),
  useHealth: () => ({ data: { defaultRunner: 'claude' } }),
  useProviderStatus: () => ({ data: { providers: [
    { provider: 'claude', status: 'connected', enabled: true },
    { provider: 'codex', status: 'connected', enabled: true },
    { provider: 'pi', status: 'connected', enabled: true },
    { provider: 'opencode', status: 'connected', enabled: true },
  ] } }),
  useRunnerModels: () => ({ data: undefined }),
  useAgentProfiles: () => ({ data: { defaults: { codex: 'work' }, profiles: [
    { provider: 'codex', id: 'default', label: 'Default' },
    { provider: 'codex', id: 'work', label: 'Work' },
    { provider: 'claude', id: 'personal', label: 'Personal' },
    { provider: 'claude', id: 'second', label: 'Second' },
  ] } }),
}))

afterEach(cleanup)

// Radix Select scrolls the highlighted option into view; jsdom has no layout to scroll.
Element.prototype.scrollIntoView = vi.fn()

describe('manager agent and account selection', () => {
  it('keeps the dialog agent picker restricted and clears incompatible model/account pins', async () => {
    const onChange = vi.fn()
    render(<ManagerRunnerPicker runner="claude" onChange={onChange} />)
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Manager agent' }))
    const opencode = await screen.findByRole('menuitemradio', { name: 'opencode' })
    expect(screen.queryByRole('menuitemradio', { name: 'pi' })).toBeNull()
    // Codex enforces the manager's fence through cezar's broker.
    expect(screen.getByRole('menuitemradio', { name: 'codex' })).toBeTruthy()
    fireEvent.click(opencode)
    expect(onChange).toHaveBeenCalledWith({ runner: 'opencode', model: null, agentProfile: null })
  })

  it('keeps the model and account pins when the current agent is chosen again', async () => {
    const onChange = vi.fn()
    render(<ManagerRunnerPicker runner="claude" onChange={onChange} />)
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Manager agent' }))
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'claude' }))
    expect(onChange).not.toHaveBeenCalled()
  })

  it('pins the default agent without clearing its pins when none was pinned', async () => {
    const onChange = vi.fn()
    render(<ManagerRunnerPicker onChange={onChange} />)
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Manager agent' }))
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'claude' }))
    expect(onChange).toHaveBeenCalledWith({ runner: 'claude' })
  })

  it.each(['claude', 'codex'])('offers model and effort for %s when the dialog has separate agent/account fields', async runner => {
    const onChange = vi.fn()
    render(<ModelPicker runner={runner} modelOnly onChange={onChange} />)
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Model and effort' }))
    expect(await screen.findByRole('menuitemradio', { name: 'High' })).toBeTruthy()
    expect(screen.queryByRole('menuitemradio', { name: 'codex' })).toBeNull()
    expect(screen.queryByRole('menuitemradio', { name: 'Use workspace default (Default)' })).toBeNull()
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'High' }))
    expect(onChange).toHaveBeenCalledWith({ effort: 'high' })
  })

  it('offers accounts in the model menu on the selected agent', async () => {
    const onChange = vi.fn()
    render(<ModelPicker runner="codex" agentProfile="work" onChange={onChange} />)
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Model and effort' }))
    const work = await screen.findByRole('menuitemradio', { name: 'Work' })
    expect(work.getAttribute('aria-checked')).toBe('true')
    expect(screen.queryByRole('menuitemradio', { name: 'Personal' })).toBeNull()
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Default' }))
    expect(onChange).toHaveBeenCalledWith({ agentProfile: 'default' })
  })

  it('drops the previous model and account when switching agents', async () => {
    const onChange = vi.fn()
    render(<ModelPicker runner="claude" model="opus" agentProfile="personal" onChange={onChange} />)
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Model and effort' }))
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'opencode' }))
    expect(onChange).toHaveBeenCalledWith({ runner: 'opencode', model: null, agentProfile: null })
  })

  it('shows the workspace account and lets the user return to automatic account selection', async () => {
    const onChange = vi.fn()
    render(<AccountPicker runner="codex" agentProfile="default" onChange={onChange} />)
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Agent account' }))
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Use workspace default (Work)' }))
    expect(onChange).toHaveBeenCalledWith({ agentProfile: null })
  })

  it('labels an inherited account using the workspace default', () => {
    render(<AccountPicker runner="codex" onChange={vi.fn()} />)
    expect(screen.getByRole('button', { name: 'Agent account' }).textContent).toContain('Work')
  })
})

describe('manager task agent selection', () => {
  it('offers Automatic and account checkboxes for usable backends, including Pi', async () => {
    const onChange = vi.fn()
    render(<TaskRunnerPicker onChange={onChange} />)
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Agent for new tasks' }))
    expect((await screen.findByRole('menuitemcheckbox', { name: 'Automatic' })).getAttribute('aria-checked')).toBe('true')
    expect(screen.getByRole('menuitemcheckbox', { name: 'pi · Default' })).toBeTruthy()
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'codex · Work' }))
    expect(onChange).toHaveBeenCalledWith({ taskRunner: null, taskAgents: [{ runner: 'codex', agentProfile: 'work' }] })
  })

  it('keeps two Claude accounts and one Codex account selected even before saves return', async () => {
    const onChange = vi.fn()
    render(<TaskRunnerPicker onChange={onChange} />)
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Agent for new tasks' }))
    for (const name of ['claude · Personal', 'claude · Second', 'codex · Work']) {
      fireEvent.click(await screen.findByRole('menuitemcheckbox', { name }))
    }
    expect(onChange.mock.calls.at(-1)?.[0]).toEqual({ taskRunner: null, taskAgents: [
      { runner: 'claude', agentProfile: 'personal' }, { runner: 'claude', agentProfile: 'second' }, { runner: 'codex', agentProfile: 'work' },
    ] })
    expect(screen.getByRole('menuitemcheckbox', { name: 'claude · Personal' }).getAttribute('aria-checked')).toBe('true')
    expect(document.querySelector('[data-slot="manager-task-runner-picker"]')?.textContent).toContain('3 accounts')
  })

  it('can clear a legacy pinned backend back to Automatic', async () => {
    const onChange = vi.fn()
    render(<TaskRunnerPicker taskRunner="codex" onChange={onChange} />)
    expect(screen.getByRole('button', { name: 'Agent for new tasks' }).textContent).toContain('Tasks: codex')
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Agent for new tasks' }))
    fireEvent.click(await screen.findByRole('menuitemcheckbox', { name: 'Automatic' }))
    expect(onChange).toHaveBeenCalledWith({ taskRunner: null, taskAgents: null })
  })
})

describe('the main project', () => {
  const pick = async (name: string) => {
    fireEvent.keyDown(screen.getByRole('combobox', { name: 'Main project' }), { key: 'ArrowDown' })
    fireEvent.click(await screen.findByRole('option', { name }))
  }

  it('is not offered for one project or for all of them', () => {
    const { rerender } = render(<MainProjectSelect manager={{ projects: ['alpha'] }} onPatch={vi.fn()} />)
    expect(screen.queryByRole('combobox', { name: 'Main project' })).toBeNull()
    rerender(<MainProjectSelect manager={{ projects: 'all' }} onPatch={vi.fn()} />)
    expect(screen.queryByRole('combobox', { name: 'Main project' })).toBeNull()
  })

  it('puts the chosen project first and keeps the others in order', async () => {
    const onPatch = vi.fn()
    render(<MainProjectSelect manager={{ projects: ['alpha', 'beta', 'gamma'] }} onPatch={onPatch} />)
    expect(screen.getByRole('combobox', { name: 'Main project' }).textContent).toContain('Alpha')
    expect(screen.getByText('A running session keeps its folder until it restarts.')).toBeTruthy()
    await pick('Gamma')
    expect(onPatch).toHaveBeenCalledWith({ projects: ['gamma', 'alpha', 'beta'] })
  })

  it('shows the server\'s refusal inline and clears it on the next try', async () => {
    const refusal = 'Gamma is already the main project of Shop.'
    const onPatch = vi.fn().mockRejectedValueOnce(new Error(refusal)).mockResolvedValue(undefined)
    render(<MainProjectSelect manager={{ projects: ['alpha', 'beta', 'gamma'] }} onPatch={onPatch} />)
    await pick('Gamma')
    expect((await screen.findByRole('alert')).textContent).toBe(refusal)
    await waitFor(() => expect((screen.getByRole('combobox', { name: 'Main project' }) as HTMLButtonElement).disabled).toBe(false))
    await pick('Beta')
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
  })

  it('locks the main project\'s tick, labelled Main project, but leaves its access switch working', async () => {
    const onChange = vi.fn()
    const onAccess = vi.fn()
    render(<ProjectsPicker value={['alpha', 'beta']} projectAccess={{ alpha: 'write' }} onChange={onChange} onAccess={onAccess} />)
    fireEvent.click(screen.getByRole('button', { name: 'Connected projects' }))
    const main = await screen.findByRole('option', { name: /Alpha/ })
    expect(main.textContent).toContain('Main project')
    expect(main.querySelector('[data-slot="manager-project-check"]')?.getAttribute('aria-disabled')).toBe('true')
    // Not a disabled cmdk row: that would drop pointer events and keyboard focus for its access switch too.
    expect(main.getAttribute('data-disabled')).not.toBe('true')
    fireEvent.click(main)
    expect(onChange).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: /Alpha: write access/ }))
    expect(onAccess).toHaveBeenCalledWith({ projectAccess: { alpha: 'read' } })
    const other = screen.getByRole('option', { name: /Beta/ })
    expect(other.textContent).not.toContain('Main project')
    fireEvent.click(other)
    expect(onChange).toHaveBeenCalledWith(['alpha'])
  })

  it('leaves a lone project and the setup screen\'s picker free to change', async () => {
    const { unmount } = render(<ProjectsPicker value={['alpha']} onChange={vi.fn()} onAccess={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Connected projects' }))
    expect((await screen.findByRole('option', { name: /Alpha/ })).querySelector('[data-slot="manager-project-check"]')?.getAttribute('aria-disabled')).toBeNull()
    unmount()
    render(<ProjectsPicker value={['alpha', 'beta']} lockMain={false} onChange={vi.fn()} onAccess={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Connected projects' }))
    expect((await screen.findByRole('option', { name: /Alpha/ })).querySelector('[data-slot="manager-project-check"]')?.getAttribute('aria-disabled')).toBeNull()
  })
})

describe('the attention check cadence', () => {
  it('reads as "Attention check every <cadence>", or off', () => {
    const { rerender } = render(<RefreshPicker minutes={15} onChange={vi.fn()} />)
    expect(screen.getByRole('button', { name: 'Attention check cadence' }).textContent).toBe('Attention check every 15 min')
    rerender(<RefreshPicker minutes={240} onChange={vi.fn()} />)
    expect(screen.getByRole('button', { name: 'Attention check cadence' }).textContent).toBe('Attention check every 4 hours')
    rerender(<RefreshPicker minutes={0} onChange={vi.fn()} />)
    expect(screen.getByRole('button', { name: 'Attention check cadence' }).textContent).toBe('Attention check off')
  })
})
