import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ProjectManagerRecordsRoute } from './manager-records'

const plan = (over: object) => ({
  id: 'p', managerId: 'global', revision: 1, history: [], objective: 'Objective', acceptance: 'Done when it works.',
  prerequisites: [], decisions: [], nextAction: 'Next', steps: [{ id: 's', title: 'Step', dependsOn: [], taskIds: [], state: 'pending' }],
  status: 'active', ...over,
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('project brief', () => {
  it('shows draft plans in their own group and labels an awaiting step "Awaiting check"', async () => {
    const records = {
      plans: [
        plan({ id: 'draft-one', objective: 'Draft idea', status: 'draft', file: 'plans/draft-one.md', steps: [{ id: 's', title: 'Wait step', dependsOn: [], taskIds: [], state: 'awaiting-verification' }] }),
        plan({ id: 'live-one', objective: 'Live work' }),
      ],
      notes: [],
    }
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(records), { status: 200, headers: { 'content-type': 'application/json' } })))
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter><ProjectManagerRecordsRoute /></MemoryRouter>
      </QueryClientProvider>,
    )
    expect(await screen.findByRole('heading', { name: 'Drafts' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Active plans' })).toBeTruthy()
    const draft = screen.getByText('Draft idea').closest('details')!
    expect(draft.textContent).toContain('Draft ·')
    expect(draft.textContent).toContain('Awaiting check')
    expect(screen.getByText('Live work').closest('details')!.textContent).toContain('Active ·')
  })

  it('shows a withdrawal instruction but not the file path a file withdrawal records', async () => {
    const at = '2026-12-05T00:00:00.000Z'
    const actor = { type: 'manager', managerId: 'global' }
    const records = {
      plans: [
        plan({ id: 'by-file', objective: 'File plan', status: 'withdrawn', file: 'plans/by-file.md', history: [{ at, actor, action: 'withdraw-plan', detail: 'plans/by-file.md' }] }),
        plan({ id: 'by-command', objective: 'Command plan', status: 'withdrawn', history: [{ at, actor, action: 'withdraw-plan', detail: 'Client stopped the report.' }] }),
      ],
      notes: [],
    }
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(records), { status: 200, headers: { 'content-type': 'application/json' } })))
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter><ProjectManagerRecordsRoute /></MemoryRouter>
      </QueryClientProvider>,
    )
    const command = (await screen.findByText('Command plan')).closest('details')!
    expect(command.textContent).toContain('Client stopped the report.')
    expect(screen.getByText('File plan').closest('details')!.textContent).not.toContain('plans/by-file.md')
  })
})
