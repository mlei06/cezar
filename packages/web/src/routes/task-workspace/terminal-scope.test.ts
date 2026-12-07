import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { projectTerminalScope } from './terminal-scope'

const urls: string[] = []

beforeEach(() => {
  urls.length = 0
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
    urls.push(new URL(typeof input === 'string' || input instanceof URL ? String(input) : input.url, 'http://x').pathname)
    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
  }))
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('projectTerminalScope', () => {
  it('sends every project shell call to the scope it was built for', async () => {
    const scope = projectTerminalScope('beta')
    await scope.state()
    await scope.create({})
    await scope.write('s1', 'ls\n')
    await scope.stop('s1')
    await scope.io('s1').read(0)
    await scope.io('s1').resize(80, 24)
    await scope.commands()
    expect(urls).toHaveLength(7)
    expect(urls.every((url) => url.startsWith('/api/v1/p/beta/terminal'))).toBe(true)
  })
})
