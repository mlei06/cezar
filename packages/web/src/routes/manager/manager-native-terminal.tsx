import { useMutation, useQuery } from '@tanstack/react-query'
import { lazy, Suspense, useState } from 'react'
import { TerminalIcon } from 'lucide-react'
import { getManagerNativeTerminal, managerNativeTerminalIo, openManagerNativeTerminal } from '@/api/client'
import { useHealth } from '@/api/queries'
import { Switch } from '@/components/ui/switch'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'

const TerminalPane = lazy(() => import('../task-workspace/terminal-pane').then((module) => ({ default: module.TerminalPane })))

export function ManagerNativeTerminal({ id }: { id: string }) {
  const caps = useHealth().data?.capabilities
  const [open, setOpen] = useState(false)
  const [fullAccess, setFullAccess] = useState(false)
  const state = useQuery({
    queryKey: ['manager', id, 'native-terminal'],
    queryFn: () => getManagerNativeTerminal(id),
    enabled: open,
    refetchInterval: open ? 2000 : false,
  })
  const launch = useMutation({
    mutationFn: () => openManagerNativeTerminal(id, fullAccess),
    onSuccess: () => { setFullAccess(false); void state.refetch() },
  })
  if (!caps?.terminal || caps.singleProject) return null
  const session = state.data?.sessions.find((entry) => entry.exitCode === null) ?? state.data?.sessions.at(-1)
  return (
    <>
      <Button variant="ghost" size="icon" type="button" aria-label="Manager terminal" title="Manager terminal" onClick={() => setOpen(true)}>
        <TerminalIcon />
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-3xl sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle>Manager terminal</DialogTitle>
            <DialogDescription>
              Attach from a shell on the cockpit host to share this conversation. Open a native session for direct harness control and exit it to return control to Cezar.
            </DialogDescription>
          </DialogHeader>
          <code className="select-all overflow-x-auto rounded bg-muted p-2 text-sm">cezar manager attach {id}</code>
          {open && session && (
            <div className="relative h-96">
              <Suspense fallback={<p>Loading terminal…</p>}>
                <TerminalPane key={session.id} runId={session.id} session={session} active io={managerNativeTerminalIo(id, session.id)} />
              </Suspense>
            </div>
          )}
          {session?.exitCode === null && <p className="text-sm text-muted-foreground">{session.label}</p>}
          {session?.exitCode !== null && (
            <div className="flex flex-wrap items-center gap-3">
              <label className="flex items-center gap-2 text-sm">
                <Switch checked={fullAccess} onCheckedChange={setFullAccess} /> Full access for this launch
              </label>
              <Button disabled={!state.data?.available || launch.isPending} onClick={() => launch.mutate()}>
                {launch.isPending ? 'Opening…' : 'Open native session'}
              </Button>
            </div>
          )}
          {(state.error || launch.error || state.data?.reason) && (
            <p role="alert">{(launch.error ?? state.error)?.message ?? state.data?.reason}</p>
          )}
        </DialogContent>
      </Dialog>
    </>
  )
}
