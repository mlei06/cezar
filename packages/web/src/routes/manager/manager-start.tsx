import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ChevronDownIcon, PlayIcon } from 'lucide-react'
import { useState } from 'react'
import { DEFAULT_AGENT_ACCOUNT_ID, type ManagerSummary } from '@open-mercato/cezar-api-client'

import { connectManagerTerminal } from '@/api/client'
import { managerKeys, useRestartManagerOn } from '@/api/managers'
import { useAgentProfiles, useProviderStatus } from '@/api/queries'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { toast } from '@/components/ui/toaster'
import { usableRunners } from '@/lib/provider-status'

import { useManagerRunner } from './manager-pickers'

const NAME = { claude: 'Claude', codex: 'Codex' } as const

type StartAgent = { runner: 'claude' | 'codex'; agentProfile?: string; label: string }
type Launch = { fresh: true } | { resume: true } | { fresh: true; experimentalClaude: true }

/** Copy for a session the owner started in their own terminal (spec 2026-12-08-terminal-only-managers, fixed copy). */
export function runningInYourTerminal(pid: number | undefined): string {
  return pid === undefined ? 'Running in your terminal' : `Running in your terminal (pid ${pid})`
}

/** Claude and Codex as installed, one entry per named account when there are any, as Restart on <agent> offers them. */
function useStartAgents(): StartAgent[] {
  const runners = usableRunners(useProviderStatus().data)
  const profiles = useAgentProfiles().data?.profiles ?? []
  return (['claude', 'codex'] as const).filter((runner) => runners.includes(runner)).flatMap((runner): StartAgent[] => {
    const named = profiles.filter((account) => account.provider === runner && !account.isDefault && !account.pending && account.id !== DEFAULT_AGENT_ACCOUNT_ID)
    if (!named.length) return [{ runner, label: NAME[runner] }]
    return named.map((account) => ({ runner, agentProfile: account.id, label: named.length > 1 ? `${NAME[runner]} (${account.label || account.id})` : NAME[runner] }))
  })
}

/**
 * **Start** (spec 2026-12-08-terminal-only-managers rule 6, § Cockpit): shown whenever no session holds the manager, with
 * `<n> waiting` when items are held for it. The menu starts it on another agent, or continues the last conversation.
 * Nothing starts without a click.
 */
export function ManagerStart({ manager, onStarted, className }: { manager: ManagerSummary; onStarted?: () => void; className?: string }) {
  const queryClient = useQueryClient()
  const runner = useManagerRunner(manager.runner)
  const agents = useStartAgents()
  const restart = useRestartManagerOn(manager.id)
  const [experimental, setExperimental] = useState(false)
  const opened = () => {
    void queryClient.invalidateQueries({ queryKey: managerKeys.list })
    void queryClient.invalidateQueries({ queryKey: ['manager', manager.id, 'native-terminal'] })
    onStarted?.()
  }
  const start = useMutation({
    mutationFn: (launch: Launch) => connectManagerTerminal(manager.id, launch),
    onSuccess: (result) => {
      if (result.kind === 'terminal') {
        setExperimental(false)
        opened()
      } else if (result.kind === 'waiting') toast(result.reason)
      else if (result.kind === 'external') toast('Another terminal already holds the manager.')
      else if ('experimentalClaude' in result) {
        setExperimental(true)
        toast('This Claude Code version needs the experimental terminal.')
      } else toast("This manager's session can't open here.", { tone: 'danger' })
    },
    onError: (error) => toast(error.message, { tone: 'danger' }),
  })
  if (manager.session || manager.inactive) return null
  const busy = start.isPending || restart.isPending
  const current = (agent: StartAgent) => agent.runner === runner && agent.agentProfile === manager.agentProfile
  const startOn = (agent: StartAgent) => {
    if (current(agent)) return start.mutate({ fresh: true })
    restart.mutate(
      { runner: agent.runner, ...(agent.agentProfile ? { agentProfile: agent.agentProfile } : {}) },
      {
        onSuccess: (result) => (result.opened === false ? toast(result.note ?? "The session didn't open.") : opened()),
        onError: (error) => toast(error.message, { tone: 'danger' }),
      },
    )
  }
  const waiting = manager.waiting ?? 0
  return (
    <div data-slot="manager-start" className={className ?? 'flex shrink-0 items-center gap-2'}>
      {waiting > 0 ? <span data-slot="manager-start-waiting" className="text-meta text-muted-foreground tabular-nums">{waiting} waiting</span> : null}
      <div className="flex">
        <Button size="sm" variant="primary" className="rounded-r-none pointer-coarse:min-h-11" disabled={busy} onClick={() => start.mutate({ fresh: true })}>
          <PlayIcon aria-hidden="true" />
          Start
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="sm" variant="primary" aria-label="More ways to start" className="rounded-l-none border-l border-primary-foreground/30 px-1.5 pointer-coarse:min-h-11" disabled={busy}>
              <ChevronDownIcon aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" data-slot="manager-start-menu">
            {agents.length ? <DropdownMenuLabel>Start on</DropdownMenuLabel> : null}
            {agents.map((agent) => (
              <DropdownMenuItem key={agent.runner + (agent.agentProfile ?? '')} onSelect={() => startOn(agent)}>
                {agent.label}{current(agent) ? <span className="ml-auto text-meta text-muted-foreground">current</span> : null}
              </DropdownMenuItem>
            ))}
            {agents.length ? <DropdownMenuSeparator /> : null}
            <DropdownMenuItem onSelect={() => start.mutate({ resume: true })}>Continue last conversation</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {experimental ? (
        <Button size="sm" variant="outline" disabled={busy} onClick={() => start.mutate({ fresh: true, experimentalClaude: true })}>
          Open experimental Claude project terminal
        </Button>
      ) : null}
    </div>
  )
}
