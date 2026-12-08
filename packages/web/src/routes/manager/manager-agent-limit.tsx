import { CircleAlertIcon, RotateCcwIcon } from 'lucide-react'
import type { ManagerMessage, ManagerRestartOption } from '@open-mercato/cezar-api-client'
import { useManagers, useRestartManagerOn } from '@/api/managers'
import { Button } from '@/components/ui/button'
import { toast } from '@/components/ui/toaster'

const NAME = { claude: 'Claude', codex: 'Codex' } as const

/** A reset today reads as a time; a later one names its day. */
function resetTime(iso: string) {
  const until = new Date(iso)
  const later = until.getTime() - Date.now() > 20 * 60 * 60_000
  return until.toLocaleString([], { ...(later ? { weekday: 'short', month: 'short', day: 'numeric' } : {}), hour: '2-digit', minute: '2-digit' })
}

/**
 * The manager's own agent ran out of usage or lost its login (spec 2026-12-08-terminal-only-managers § Usage limit on
 * the manager's own agent): one **Restart on <agent>** per other agent and account. Nothing restarts without a click.
 */
export function AgentLimitNotice({ message, managerId }: { message: Extract<ManagerMessage, { kind: 'notice' }>; managerId: string }) {
  const restart = useRestartManagerOn(managerId)
  const limit = message.agentLimit!
  const name = NAME[limit.runner]
  // Retired once the manager runs on another agent: this card's restart is done.
  const runner = useManagers().data?.managers.find((entry) => entry.id === managerId)?.runner
  const retired = runner !== undefined && runner !== limit.runner
  const choose = (option: ManagerRestartOption) => restart.mutate(
    { runner: option.runner, ...(option.agentProfile ? { agentProfile: option.agentProfile } : {}) },
    { onError: (error) => toast(error.message, { tone: 'danger' }) },
  )
  return (
    <div data-slot="manager-agent-limit" data-reason={limit.reason} className="flex items-start gap-2.5 rounded-xl border border-border bg-card px-3 py-2.5 text-sm">
      <CircleAlertIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-pending-strong" />
      <div className="min-w-0 flex-1 space-y-2">
        <p>
          {limit.reason === 'auth' ? <>{name} needs you to sign in again</> : <>{name} is out of usage{limit.until ? <> until <b>{resetTime(limit.until)}</b></> : null}</>}
          {limit.external ? <span className="text-muted-foreground">. Close the {name} session in your terminal first.</span> : null}
        </p>
        {limit.options.length ? (
          <div className="flex flex-wrap gap-2">
            {limit.options.map((option) => (
              <Button key={option.runner + (option.agentProfile ?? '')} size="sm" variant="outline" className="pointer-coarse:h-11" disabled={restart.isPending || retired} onClick={() => choose(option)}>
                <RotateCcwIcon aria-hidden="true" />
                {option.label}
              </Button>
            ))}
          </div>
        ) : null}
        {restart.data?.note ? <p role="status" className="text-muted-foreground">{restart.data.note}</p> : null}
      </div>
    </div>
  )
}
