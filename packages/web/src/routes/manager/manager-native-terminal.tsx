import { useMutation, useQuery, type UseMutationResult, type UseQueryResult } from '@tanstack/react-query'
import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { TerminalIcon } from 'lucide-react'
import type { TerminalSession, TerminalState } from '@open-mercato/cezar-api-client'
import { connectManagerTerminal, getManagerNativeTerminal, managerNativeTerminalIo, openManagerNativeTerminal } from '@/api/client'
import { isCezarShell, isPhone } from '@/lib/phone-app'
import { useHealth } from '@/api/queries'
import { Switch } from '@/components/ui/switch'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'

const TerminalPane = lazy(() => import('../task-workspace/terminal-pane').then((module) => ({ default: module.TerminalPane })))

const EXTERNAL_LINE = 'Connected to your project terminal. Messages here and in the terminal share one conversation.'

type Connection = Awaited<ReturnType<typeof connectManagerTerminal>>

export interface ManagerTerminal {
  connection: UseQueryResult<Connection>
  state: UseQueryResult<TerminalState>
  experiment: UseMutationResult<void, Error, void>
  launch: UseMutationResult<TerminalSession, Error, void>
  fullAccess: boolean
  setFullAccess: (value: boolean) => void
  session: TerminalSession | undefined
  external: boolean
  ready: boolean
}

// One connection for the pop-up and the docked terminal (spec 2026-12-06-manager-terminal-tabs-design.md).
export function useManagerTerminal(id: string, { connect, poll }: { connect: boolean; poll: boolean }): ManagerTerminal {
  const caps = useHealth().data?.capabilities
  const [fullAccess, setFullAccess] = useState(false)
  const connection = useQuery({
    queryKey: ['manager', id, 'connect-terminal'],
    queryFn: () => connectManagerTerminal(id),
    enabled: !!caps?.terminal && !caps.singleProject && connect,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: query => query.state.data?.kind === 'waiting',
    refetchInterval: query => query.state.data?.kind === 'waiting' ? 2000 : false,
    staleTime: Infinity,
    gcTime: 0,
  })
  const state = useQuery({
    queryKey: ['manager', id, 'native-terminal'],
    queryFn: () => getManagerNativeTerminal(id),
    enabled: poll,
    refetchInterval: poll ? 2000 : false,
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
  const connected = connection.data?.kind === 'terminal' ? connection.data.session : undefined
  const sessions = state.data?.sessions
  let session = connected
  if (connected) session = sessions?.find(entry => entry.id === connected.id) ?? connected
  else if (connection.data?.kind === 'ordinary') session = sessions?.find(entry => entry.exitCode === null) ?? sessions?.at(-1)
  const external = connection.data?.kind === 'external'
  const ready = connection.data?.kind === 'terminal' || (connection.data?.kind === 'external' && 'peer' in connection.data)
  return { connection, state, experiment, launch, fullAccess, setFullAccess, session, external, ready }
}

export function ManagerTerminalBody({ id, terminal, fill }: { id: string; terminal: ManagerTerminal; fill?: boolean }) {
  const { connection, state, experiment, launch, fullAccess, setFullAccess, session, external } = terminal
  return (
    <div data-slot="manager-terminal-body" className={fill ? 'flex min-h-0 flex-1 flex-col gap-4' : 'contents'}>
      {connection.isLoading && <p role="status" className="text-sm text-muted-foreground">Connecting…</p>}
      {/* The tab has no pop-up description to say this (spec 2026-12-06-manager-terminal-tabs-design.md). */}
      {fill && connection.data?.kind === 'external' && !('peer' in connection.data) && <p className="text-sm">{EXTERNAL_LINE}</p>}
      {connection.data?.kind === 'external' && 'peer' in connection.data && (
        <a className="underline" href={new URL(`/manager/${encodeURIComponent(id)}`, connection.data.peer.origin).href}>Open terminal in its cockpit</a>
      )}
      {connection.data?.kind === 'waiting' && <p role="status">{connection.data.reason}</p>}
      {connection.data?.kind === 'ordinary' && <code className="select-all overflow-x-auto rounded bg-muted p-2 text-sm">cezar manager attach {id}</code>}
      {connection.data?.kind === 'terminal' && session?.label.startsWith('Project manager · ') && <p className="text-sm">To join from the project folder, run <code>cezar manager terminal open</code>.</p>}
      {session && (
        <div data-slot="manager-terminal-pane" className={fill ? 'relative min-h-0 flex-1' : 'relative h-96'}>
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
    </div>
  )
}

export function ManagerNativeTerminal({ id, preferChat }: { id: string; preferChat: boolean }) {
  const caps = useHealth().data?.capabilities
  const [open, setOpen] = useState(false)
  const phone = isPhone() || isCezarShell()
  const mayAutoOpen = useRef(!phone && !preferChat)
  // A phone connects only after the tap that opens the pop-up.
  const terminal = useManagerTerminal(id, { connect: !phone || open, poll: open })
  const { connection, ready, external } = terminal
  useEffect(() => {
    if (preferChat) mayAutoOpen.current = false
    if (!connection.data || connection.data.kind === 'waiting' || !mayAutoOpen.current) return
    mayAutoOpen.current = false
    if (ready && !document.activeElement?.closest('[data-slot="composer"]')) setOpen(true)
  }, [connection.data, ready, preferChat])
  if (!caps?.terminal || caps.singleProject) return null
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
              {external ? EXTERNAL_LINE
                : 'Use the manager terminal for native skills, commands and project work.'}
            </DialogDescription>
          </DialogHeader>
          <ManagerTerminalBody id={id} terminal={terminal} />
        </DialogContent>
      </Dialog>
    </>
  )
}
