import { useMutation } from '@tanstack/react-query'
import { useState } from 'react'
import type { WorkspaceOperatorOpenInput } from '@open-mercato/cezar-api-client'
import { ApiError, openWorkspaceOperator } from '@/api/client'
import { useAgentProfiles, useHealth } from '@/api/queries'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { toast } from '@/components/ui/toaster'
import { FormRow, SettingsCard } from './form-row'

const RUNNERS = { codex: 'Codex', claude: 'Claude Code', opencode: 'OpenCode' } as const

export function WorkspaceOperatorCard() {
  const caps = useHealth().data?.capabilities
  if (!caps?.localHandoff || !caps.terminal || caps.singleProject) return null
  return <OperatorControls />
}

function OperatorControls() {
  const [runner, setRunner] = useState<WorkspaceOperatorOpenInput['runner']>('codex')
  const [profile, setProfile] = useState('default')
  const [fullAccess, setFullAccess] = useState(false)
  const [resume, setResume] = useState('')
  const accounts = useAgentProfiles().data?.profiles.filter((account) => account.provider === runner && !account.isDefault) ?? []
  const launch = useMutation({
    mutationFn: openWorkspaceOperator,
    onSuccess: () => toast('Workspace operator terminal opened'),
  })
  const command = launch.error instanceof ApiError ? launch.error.command : undefined

  return (
    <SettingsCard title="Workspace operator" description="Open a native agent terminal with access to your workspace.">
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
      {runner !== 'opencode' && (
        <FormRow label="Full access" description="Apply to this launch. Otherwise use the harness’s configured permissions.">
          <Switch aria-label="Operator Full access" checked={fullAccess} onCheckedChange={setFullAccess} />
        </FormRow>
      )}
      <FormRow label="Native session ID" description="Optional. Use an operator session from this harness and account.">
        <Input aria-label="Native session ID" value={resume} onChange={(event) => setResume(event.target.value)} maxLength={200} />
      </FormRow>
      <FormRow label="Terminal">
        <Button disabled={launch.isPending} onClick={() => launch.mutate({
          runner,
          ...(runner !== 'opencode' && profile !== 'default' ? { profile } : {}),
          ...(runner !== 'opencode' && fullAccess ? { fullAccess: true } : {}),
          ...(resume.trim() ? { resume: resume.trim() } : {}),
        })}>
          {launch.isPending ? 'Opening…' : 'Open terminal'}
        </Button>
      </FormRow>
      {launch.error && (
        <div role="alert" className="space-y-2 px-4 pb-4 text-sm">
          <p>{launch.error.message}</p>
          {command && <code className="block wrap-anywhere select-all">{command}</code>}
        </div>
      )}
    </SettingsCard>
  )
}
