import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { lazy, Suspense, useState } from 'react'
import type { WorkspaceOperatorOpenInput } from '@open-mercato/cezar-api-client'
import { ApiError, createOperatorTerminal, getOperatorTerminal, openWorkspaceOperator, operatorTerminalIo, putWorkspaceConfig, resumeOperatorWithPermissions, stopOperatorTerminal } from '@/api/client'
import { useAgentProfiles, useHealth, workspaceQueryKeys } from '@/api/queries'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { toast } from '@/components/ui/toaster'
import { FormRow, SettingsCard } from './form-row'

const TerminalPane = lazy(() => import('../task-workspace/terminal-pane').then((module) => ({ default: module.TerminalPane })))

const RUNNERS = { codex: 'Codex', claude: 'Claude Code', opencode: 'OpenCode' } as const

export function WorkspaceOperatorCard({ defaultFullAccess = false }: { defaultFullAccess?: boolean }) {
  const caps = useHealth().data?.capabilities
  if (!caps?.terminal || caps.singleProject) return null
  return <OperatorControls browser={!caps.localHandoff} defaultFullAccess={defaultFullAccess} />
}

function OperatorControls({ browser, defaultFullAccess }: { browser: boolean; defaultFullAccess: boolean }) {
  const [runner, setRunner] = useState<WorkspaceOperatorOpenInput['runner']>('codex')
  const [profile, setProfile] = useState('default')
  const [fullAccess, setFullAccess] = useState<boolean>()
  const queryClient = useQueryClient()
  const saveDefault = useMutation({
    mutationFn: (enabled: boolean) => putWorkspaceConfig({ operatorFullAccess: enabled }),
    onSuccess: (config) => queryClient.setQueryData(workspaceQueryKeys.config, config),
  })
  const [resume, setResume] = useState('')
  const accounts = useAgentProfiles().data?.profiles.filter((account) => account.provider === runner && !account.isDefault) ?? []
  const [selected, setSelected] = useState<string>()
  const terminal = useQuery({
    queryKey: ['workspace', 'operator-terminal'],
    queryFn: getOperatorTerminal,
    enabled: browser,
    refetchInterval: browser ? 2000 : false,
  })
  const sessions = terminal.data?.sessions ?? []
  const active = sessions.find(({ id }) => id === selected) ?? sessions.at(-1)
  const launch = useMutation({
    mutationFn: async (input: WorkspaceOperatorOpenInput) => {
      if (browser) return (await createOperatorTerminal(input)).id
      await openWorkspaceOperator(input)
      return undefined
    },
    onSuccess: (id) => {
      setFullAccess(undefined)
      if (id) {
        setSelected(id)
        void terminal.refetch()
      } else {
        toast('Workspace operator terminal opened')
      }
    },
  })
  const close = useMutation({
    mutationFn: stopOperatorTerminal,
    onSuccess: () => { void terminal.refetch() },
  })
  const [relaunchId, setRelaunchId] = useState('')
  const [relaunchFullAccess, setRelaunchFullAccess] = useState(false)
  const relaunch = useMutation({
    mutationFn: (sessionId: string) => resumeOperatorWithPermissions(sessionId, { resume: relaunchId.trim(), fullAccess: relaunchFullAccess }),
    onSuccess: (session) => {
      setRelaunchId('')
      setSelected(session.id)
      void terminal.refetch()
    },
  })
  const command = launch.error instanceof ApiError ? launch.error.command : undefined

  return (
    <SettingsCard title="Workspace operator" description={browser ? 'Open an agent terminal on the cockpit host.' : 'Open a native agent terminal with access to your workspace.'}>
      <FormRow label="Harness">
        <Select value={runner} onValueChange={(value) => {
          if (value !== 'codex' && value !== 'claude' && value !== 'opencode') return
          setRunner(value)
          setProfile('default')
          setResume('')
          launch.reset()
        }}>
          <SelectTrigger aria-label="Operator harness"><SelectValue /></SelectTrigger>
          <SelectContent>
            {Object.entries(RUNNERS).map(([id, label]) => <SelectItem key={id} value={id}>{label}</SelectItem>)}
          </SelectContent>
        </Select>
      </FormRow>
      {runner !== 'opencode' && accounts.length > 0 && (
        <FormRow label="Agent account">
          <Select value={profile} onValueChange={(value) => { setProfile(value); setResume('') }}>
            <SelectTrigger aria-label="Operator account"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="default">Default</SelectItem>
              {accounts.map((account) => <SelectItem key={account.id} value={account.id}>{account.label}</SelectItem>)}
            </SelectContent>
          </Select>
        </FormRow>
      )}
      <FormRow label="Default permissions" description="Use Full access for future Codex and Claude operator launches.">
        <Switch aria-label="Default to Full access" checked={defaultFullAccess} disabled={saveDefault.isPending}
          onCheckedChange={(enabled) => saveDefault.mutate(enabled)} />
      </FormRow>
      {runner !== 'opencode' && (
        <FormRow label="Full access" description="Apply to this launch. Otherwise use the harness’s configured permissions.">
          <Switch aria-label="Operator Full access" checked={fullAccess ?? defaultFullAccess} onCheckedChange={setFullAccess} />
        </FormRow>
      )}
      <FormRow label="Native session ID" description="Optional. Use an operator session from this harness and account.">
        <Input aria-label="Native session ID" value={resume} onChange={(event) => setResume(event.target.value)} maxLength={200} />
      </FormRow>
      <FormRow label="Terminal">
        <Button disabled={launch.isPending || (browser && !terminal.data?.available)} onClick={() => launch.mutate({
          runner,
          ...(runner !== 'opencode' && profile !== 'default' ? { profile } : {}),
          ...(runner !== 'opencode' && fullAccess !== undefined ? { fullAccess } : {}),
          ...(resume.trim() ? { resume: resume.trim() } : {}),
        })}>
          {launch.isPending ? 'Opening…' : 'Open terminal'}
        </Button>
      </FormRow>
      {browser && terminal.data?.reason && <p role="status" className="px-4 pb-4 text-sm">{terminal.data.reason}</p>}
      {active && (
        <>
          <FormRow label="Operator session" description={active.exitCode === null ? 'To change permissions, copy the native session ID and exit the harness.' : undefined}>
            <div className="flex flex-wrap gap-2">
              <Select value={active.id} onValueChange={(id) => { setSelected(id); setRelaunchId(''); relaunch.reset() }}>
                <SelectTrigger aria-label="Operator session"><SelectValue /></SelectTrigger>
                <SelectContent>{sessions.map((session) => (
                  <SelectItem key={session.id} value={session.id}>{session.label} · {session.startedAt.slice(11, 19)}</SelectItem>
                ))}</SelectContent>
              </Select>
              <Button variant="outline" disabled={close.isPending} onClick={() => close.mutate(active.id)}>Close session</Button>
            </div>
          </FormRow>
          {active.exitCode !== null && !active.label.startsWith('Operator · opencode ·') && (
            <FormRow label="Resume with different permissions" description="Enter the native session ID to resume on the same harness and account.">
              <div className="flex flex-wrap items-center gap-2">
                <Input aria-label="Resume operator session ID" value={relaunchId} onChange={(event) => setRelaunchId(event.target.value)} maxLength={200} />
                <Switch aria-label="Resume with Full access" checked={relaunchFullAccess} onCheckedChange={setRelaunchFullAccess} />
                <Button variant="outline" disabled={!relaunchId.trim() || relaunch.isPending} onClick={() => relaunch.mutate(active.id)}>Resume session</Button>
              </div>
            </FormRow>
          )}
          <div className="relative flex h-96 min-h-0 flex-col">
            <Suspense fallback={<p>Loading terminal…</p>}>
              <TerminalPane key={active.id} runId={active.id} session={active} active io={operatorTerminalIo(active.id)} />
            </Suspense>
          </div>
        </>
      )}
      {(launch.error || close.error || terminal.error || saveDefault.error || relaunch.error) && (
        <div role="alert" className="space-y-2 px-4 pb-4 text-sm">
          <p>{(launch.error ?? close.error ?? terminal.error ?? saveDefault.error ?? relaunch.error)?.message}</p>
          {command && <code className="block wrap-anywhere select-all">{command}</code>}
        </div>
      )}
    </SettingsCard>
  )
}
