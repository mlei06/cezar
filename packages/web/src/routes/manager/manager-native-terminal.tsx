import { useQuery, type UseQueryResult } from '@tanstack/react-query'
import { lazy, Suspense, useState } from 'react'
import { TerminalIcon } from 'lucide-react'
import type { ManagerSummary, TerminalSession, TerminalState } from '@open-mercato/cezar-api-client'
import { getManagerNativeTerminal, managerNativeTerminalIo } from '@/api/client'
import { useHealth } from '@/api/queries'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'

import { ManagerStart, runningInYourTerminal } from './manager-start'

const TerminalPane = lazy(() => import('../task-workspace/terminal-pane').then((module) => ({ default: module.TerminalPane })))

export interface ManagerTerminal {
  state: UseQueryResult<TerminalState>
  /** The cockpit terminal the manager's **Start** session runs in. */
  session: TerminalSession | undefined
}

/**
 * One terminal view for the pop-up and the docked tab (spec 2026-12-06-manager-terminal-tabs-design.md). Watching never
 * opens a session: only **Start** does (spec 2026-12-08-terminal-only-managers rule 6).
 */
export function useManagerTerminal(id: string, { poll }: { poll: boolean }): ManagerTerminal {
  const state = useQuery({
    queryKey: ['manager', id, 'native-terminal'],
    queryFn: () => getManagerNativeTerminal(id),
    enabled: poll,
    refetchInterval: poll ? 2000 : false,
  })
  const sessions = state.data?.sessions
  return { state, session: sessions?.find((entry) => entry.exitCode === null) }
}

export function ManagerTerminalBody({ manager, terminal, fill, onStarted }: { manager: ManagerSummary; terminal: ManagerTerminal; fill?: boolean; onStarted?: () => void }) {
  const { state, session } = terminal
  const held = manager.session
  return (
    <div data-slot="manager-terminal-body" className={fill ? 'flex min-h-0 flex-1 flex-col gap-4' : 'contents'}>
      {held?.where === 'external' ? <p role="status" className="text-sm">{runningInYourTerminal(held.pid)}</p> : null}
      {held?.where === 'cockpit' && !session && state.isPending ? <p role="status" className="text-sm text-muted-foreground">Connecting…</p> : null}
      {session?.label.startsWith('Project manager · ') && <p className="text-sm">To join from the project folder, run <code>cezar manager terminal open</code>.</p>}
      {session && (
        <div data-slot="manager-terminal-pane" className={fill ? 'relative min-h-0 flex-1' : 'relative h-96'}>
          <Suspense fallback={<p>Loading terminal…</p>}>
            <TerminalPane key={session.id} runId={session.id} session={session} active io={managerNativeTerminalIo(manager.id, session.id)} />
          </Suspense>
        </div>
      )}
      {session ? <p className="text-sm text-muted-foreground">{session.label}</p> : null}
      {!held && !session ? <ManagerStart manager={manager} {...(onStarted ? { onStarted } : {})} className="flex flex-wrap items-center gap-2" /> : null}
      {(state.error || state.data?.reason) && <p role="alert">{state.error?.message ?? state.data?.reason}</p>}
    </div>
  )
}

/** Phones and other single-view pages: the terminal in a pop-up, opened only by a tap. */
export function ManagerNativeTerminal({ manager }: { manager: ManagerSummary }) {
  const caps = useHealth().data?.capabilities
  const [open, setOpen] = useState(false)
  const terminal = useManagerTerminal(manager.id, { poll: open })
  if (!caps?.terminal || caps.singleProject) return null
  return (
    <>
      <Button variant="ghost" size="icon" type="button" aria-label="Manager terminal" title="Manager terminal" onClick={() => setOpen(true)}>
        <TerminalIcon />
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-3xl sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle>Manager terminal</DialogTitle>
            <DialogDescription>Use the manager terminal for native skills, commands and project work.</DialogDescription>
          </DialogHeader>
          <ManagerTerminalBody manager={manager} terminal={terminal} />
        </DialogContent>
      </Dialog>
    </>
  )
}
