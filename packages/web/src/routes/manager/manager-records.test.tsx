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
})
