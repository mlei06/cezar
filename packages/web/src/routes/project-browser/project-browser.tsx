import { useMutation, useQuery } from '@tanstack/react-query'
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import type { ProjectBrowserAction, ProjectBrowserSession } from '@open-mercato/cezar-api-client'
import { projectBrowserClient } from '@/api/client'
import { useHealth, useRuns } from '@/api/queries'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { useActiveProjectId } from '@/lib/project-router'

const keys = new Set(['Enter', 'Tab', 'Escape', 'Backspace', 'Delete', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown'])

export function ProjectBrowserRoute() {
  const projectId = useActiveProjectId() ?? 'default'
  const enabled = useHealth().data?.capabilities.projectBrowser
  if (!enabled) return <p className="p-6 text-muted-foreground">Project browser sessions are unavailable.</p>
  return <ProjectBrowsers key={projectId} projectId={projectId} />
}

function ProjectBrowsers({ projectId }: { projectId: string }) {
  const api = useMemo(() => projectBrowserClient(projectId), [projectId])
  const [picked, choose] = useState<string>()
  const [name, setName] = useState('')
  const [url, setUrl] = useState('')
  const sessions = useQuery({ queryKey: ['project-browser', projectId], queryFn: api.list, refetchInterval: 1500 })
  const active = sessions.data?.sessions.find(({ id }) => id === picked) ?? sessions.data?.sessions[0]
  const start = useMutation({
    mutationFn: () => api.start({ name, ...(url.trim() ? { url: url.trim() } : {}) }),
    onSuccess: (session) => { choose(session.id); setName(''); setUrl(''); void sessions.refetch() },
  })
  return (
    <main className="mx-auto flex w-full max-w-6xl flex-col gap-4 p-4 md:p-6">
      <h1 className="text-xl font-semibold">Project browser</h1>
      <form className="flex flex-col items-stretch gap-2 sm:flex-row sm:items-center" onSubmit={(event) => { event.preventDefault(); start.mutate() }}>
        <Input aria-label="Session name" placeholder="Session name" value={name} onChange={(event) => setName(event.target.value)} className="sm:w-40" maxLength={80} required />
        <Input aria-label="Starting URL" placeholder="http://localhost:3000" value={url} onChange={(event) => setUrl(event.target.value)} className="min-w-0 sm:flex-1" />
        <Button className="self-start sm:self-auto" type="submit" disabled={start.isPending || !name.trim()}>Start session</Button>
      </form>
      {(sessions.error || start.error) && <p role="alert">{(sessions.error ?? start.error)?.message}</p>}
      {active && (
        <>
          <Select value={active.id} onValueChange={choose}>
            <SelectTrigger aria-label="Browser session"><SelectValue /></SelectTrigger>
            <SelectContent>{sessions.data?.sessions.map((session) => <SelectItem key={session.id} value={session.id}>{session.name}</SelectItem>)}</SelectContent>
          </Select>
          <BrowserSession key={active.id} session={active} api={api} refresh={() => { void sessions.refetch() }} />
        </>
      )}
    </main>
  )
}

function BrowserSession({ session, api, refresh }: { session: ProjectBrowserSession; api: ReturnType<typeof projectBrowserClient>; refresh: () => void }) {
  const { id, activeTabId } = session
  const owner = session.controller == null
  const [task, setTask] = useState('')
  const [address, setAddress] = useState('')
  const addressRef = useRef<HTMLInputElement>(null)
  const [frame, setFrame] = useState(Date.now)
  const [error, setError] = useState<string>()
  const queue = useRef(Promise.resolve())
  const runs = useRuns()
  const tasks = runs.data?.filter((run) => (run.status === 'running' || run.status === 'waiting') && !run.readOnly && !run.replayOf) ?? []
  const tabs = useQuery({
    queryKey: ['project-browser-tabs', id],
    queryFn: () => api.action(id, { kind: 'tabs' }),
    refetchInterval: 1500,
  })
  useEffect(() => {
    const timer = window.setInterval(() => { if (!document.hidden) setFrame(Date.now()) }, 1200)
    return () => window.clearInterval(timer)
  }, [])
  const change = useMutation({
    mutationFn: (operation: () => Promise<unknown>) => operation(),
    onSuccess: () => { refresh(); void tabs.refetch(); setFrame(Date.now()); setError(undefined) },
  })
  const input = (action: ProjectBrowserAction) => {
    queue.current = queue.current.then(async () => {
      try { await api.action(id, action); setError(undefined) }
      catch (error) { setError(error instanceof Error ? error.message : String(error)) }
    })
  }
  const keyboard = (event: KeyboardEvent<HTMLImageElement>) => {
    if (!owner || !activeTabId || event.altKey || event.nativeEvent.isComposing) return
    event.stopPropagation()
    if (event.shiftKey && event.key === 'Escape') {
      event.preventDefault()
      addressRef.current?.focus()
      return
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a') {
      event.preventDefault()
      input({ kind: 'key', tabId: activeTabId, key: 'ControlOrMeta+A' })
    } else if (!event.ctrlKey && !event.metaKey && event.key.length === 1) {
      event.preventDefault()
      input({ kind: 'text', tabId: activeTabId, text: event.key })
    } else if (!event.ctrlKey && !event.metaKey && keys.has(event.key)) {
      event.preventDefault()
      const key = event.key === 'Tab' && event.shiftKey ? 'Shift+Tab' : event.key
      input({ kind: 'key', tabId: activeTabId, key: key as Extract<ProjectBrowserAction, { kind: 'key' }>['key'] })
    }
  }
  const entries = tabs.data && 'tabs' in tabs.data ? tabs.data.tabs : []
  return (
    <section aria-label={session.name} className="flex min-w-0 flex-col gap-3 rounded-lg border bg-card p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="mr-auto text-sm text-muted-foreground">{owner ? 'You have control' : 'Task has control'}</span>
        {owner ? (
          <>
            <Select value={task} onValueChange={setTask}>
              <SelectTrigger aria-label="Task for control"><SelectValue placeholder="Choose a task" /></SelectTrigger>
              <SelectContent>{tasks.map((run) => <SelectItem key={run.id} value={run.id}>{run.title}</SelectItem>)}</SelectContent>
            </Select>
            <Button variant="outline" disabled={!task || change.isPending} onClick={() => change.mutate(() => api.control(id, task))}>Hand off</Button>
          </>
        ) : <Button variant="outline" disabled={change.isPending} onClick={() => change.mutate(() => api.control(id, null))}>Take control</Button>}
        <Button variant="outline" disabled={change.isPending} onClick={() => change.mutate(() => api.close(id))}>Close session</Button>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {entries?.map((tab, index) => (
          <Button key={tab.id} variant={tab.id === activeTabId ? 'outline' : 'ghost'} aria-pressed={tab.id === activeTabId}
            disabled={!owner || change.isPending} onClick={() => change.mutate(() => api.action(id, { kind: 'select-tab', tabId: tab.id }))}>
            Tab {index + 1}
          </Button>
        ))}
        <Button variant="outline" disabled={!owner || change.isPending} onClick={() => change.mutate(() => api.action(id, { kind: 'new-tab' }))}>New tab</Button>
      </div>
      <form className="flex items-center gap-2" onSubmit={(event) => {
        event.preventDefault()
        if (address.trim()) change.mutate(() => api.navigate(id, address.trim()), { onSuccess: () => setAddress('') })
      }}>
        <Input ref={addressRef} aria-label="Browser address" value={address} placeholder={session.url} disabled={!owner} onChange={(event) => setAddress(event.target.value)} />
        <Button variant="outline" type="submit" disabled={!owner || change.isPending || !address.trim()}>Go</Button>
      </form>
      {(error || change.error) && <p role="alert">{error ?? change.error?.message}</p>}
      {activeTabId && (
        <img key={activeTabId} alt="Live browser view" aria-keyshortcuts="Shift+Escape" title={owner ? 'Click to type. Shift+Esc returns to the controls.' : undefined} tabIndex={owner ? 0 : -1} draggable={false}
          className="aspect-video w-full rounded border bg-background object-contain focus-visible:outline-2 focus-visible:outline-ring"
          src={api.screenshot(id, frame)} onKeyDown={keyboard}
          onPaste={(event) => {
            if (!owner) return
            const text = event.clipboardData.getData('text')
            if (text) { event.preventDefault(); input({ kind: 'text', tabId: activeTabId, text }) }
          }}
          onClick={(event) => {
            if (!owner) return
            event.currentTarget.focus()
            const box = event.currentTarget.getBoundingClientRect()
            const ratio = (value: number, extent: number) => Math.max(0, Math.min(1, value / extent))
            input({ kind: 'pointer', tabId: activeTabId, x: ratio(event.clientX - box.left, box.width), y: ratio(event.clientY - box.top, box.height) })
          }} />
      )}
    </section>
  )
}
