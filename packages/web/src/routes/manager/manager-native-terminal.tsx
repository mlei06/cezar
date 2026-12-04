import { useMutation, useQuery } from '@tanstack/react-query'
import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { TerminalIcon } from 'lucide-react'
import { connectManagerTerminal, getManagerNativeTerminal, managerNativeTerminalIo, openManagerNativeTerminal } from '@/api/client'
import { isCezarShell, isPhone } from '@/lib/phone-app'
import { useHealth } from '@/api/queries'
import { Switch } from '@/components/ui/switch'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'

const TerminalPane = lazy(() => import('../task-workspace/terminal-pane').then((module) => ({ default: module.TerminalPane })))

export function ManagerNativeTerminal({ id, preferChat }: { id: string; preferChat: boolean }) {
  const caps = useHealth().data?.capabilities
  const [open, setOpen] = useState(false)
  const [fullAccess, setFullAccess] = useState(false)
  const phone = isPhone() || isCezarShell()
  const mayAutoOpen = useRef(!phone && !preferChat)
  const connection = useQuery({
    queryKey: ['manager', id, 'connect-terminal'],
    queryFn: () => connectManagerTerminal(id),
    enabled: !!caps?.terminal && !caps.singleProject && !phone,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: query => query.state.data?.kind === 'waiting',
    refetchInterval: query => query.state.data?.kind === 'waiting' ? 2000 : false,
    staleTime: Infinity,
    gcTime: 0,
  })
  useEffect(() => {
    if (preferChat) mayAutoOpen.current = false
    if (!connection.data || connection.data.kind === 'waiting' || !mayAutoOpen.current) return
    mayAutoOpen.current = false
    if ((connection.data.kind === 'terminal' || (connection.data.kind === 'external' && 'peer' in connection.data)) && !document.activeElement?.closest('[data-slot="composer"]')) setOpen(true)
  }, [connection.data, preferChat])
  const state = useQuery({
    queryKey: ['manager', id, 'native-terminal'],
    queryFn: () => getManagerNativeTerminal(id),
    enabled: open,
    refetchInterval: open ? 2000 : false,
  })
  const experiment = useMutation({
    mutationFn: async () => {
      const result = await connectManagerTerminal(id, true)
      if (result.kind === 'waiting') throw new Error(result.reason)
      if (result.kind !== 'terminal') throw new Error('The experimental Claude terminal is unavailable for this manager.')
    },
    onSuccess: async () => { await connection.refetch(); await state.refetch() },
  })
  const launch = useMutation({
    mutationFn: () => openManagerNativeTerminal(id, fullAccess),
    onSuccess: () => { setFullAccess(false); void state.refetch() },
  })
  if (!caps?.terminal || caps.singleProject) return null
  const connected = connection.data?.kind === 'terminal' ? connection.data.session : undefined
  const sessions = state.data?.sessions
  let session = connected
  if (connected) session = sessions?.find(entry => entry.id === connected.id) ?? connected
  else if (connection.data?.kind === 'ordinary') session = sessions?.find(entry => entry.exitCode === null) ?? sessions?.at(-1)
  const external = connection.data?.kind === 'external'
  return (
    <>
      <Button variant="ghost" size="icon" type="button" aria-label="Manager terminal" title="Manager terminal" onClick={() => { setOpen(true); void connection.refetch() }}>
        <TerminalIcon />
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-3xl sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle>Manager terminal</DialogTitle>
            <DialogDescription>
              {external ? 'Connected to your project terminal. Messages here and in the terminal share one conversation.'
                : 'Use the manager terminal for native skills, commands and project work.'}
            </DialogDescription>
          </DialogHeader>
          {connection.data?.kind === 'external' && 'peer' in connection.data && (
            <a className="underline" href={new URL(`/manager/${encodeURIComponent(id)}`, connection.data.peer.origin).href}>Open terminal in its cockpit</a>
          )}
          {connection.data?.kind === 'waiting' && <p role="status">{connection.data.reason}</p>}
          {connection.data?.kind === 'ordinary' && <code className="select-all overflow-x-auto rounded bg-muted p-2 text-sm">cezar manager attach {id}</code>}
          {connection.data?.kind === 'terminal' && session?.label.startsWith('Project manager · ') && <p className="text-sm">To join from the project folder, run <code>cezar manager terminal open</code>.</p>}
          {open && session && (
            <div className="relative h-96">
              <Suspense fallback={<p>Loading terminal…</p>}>
                <TerminalPane key={session.id} runId={session.id} session={session} active io={managerNativeTerminalIo(id, session.id)} />
              </Suspense>
            </div>
          )}
          {session?.exitCode === null && <p className="text-sm text-muted-foreground">{session.label}</p>}
          {session && session.exitCode !== null && connection.data?.kind === 'terminal' && (
            <Button disabled={connection.isFetching} onClick={() => { void connection.refetch().then(() => state.refetch()) }}>Reopen manager terminal</Button>
          )}
          {connection.data?.kind === 'ordinary' && 'experimentalClaude' in connection.data && session?.exitCode !== null && (
            <Button disabled={experiment.isPending} onClick={() => experiment.mutate()}>Open experimental Claude project terminal</Button>
          )}
          {experiment.error && <p role="alert">{experiment.error.message}</p>}
          {!external && connection.data?.kind === 'ordinary' && session?.exitCode !== null && (
            <div className="flex flex-wrap items-center gap-3">
              <label className="flex items-center gap-2 text-sm">
                <Switch checked={fullAccess} onCheckedChange={setFullAccess} /> Full access for this launch
              </label>
              <Button disabled={!state.data?.available || launch.isPending} onClick={() => launch.mutate()}>
                {launch.isPending ? 'Opening…' : 'Open native session'}
              </Button>
            </div>
          )}
          {(state.error || connection.error || launch.error || state.data?.reason) && (
            <p role="alert">{(launch.error ?? connection.error ?? state.error)?.message ?? state.data?.reason}</p>
          )}
        </DialogContent>
      </Dialog>
    </>
  )
}
