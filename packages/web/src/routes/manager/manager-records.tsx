import { managerRecordsSchema, managerWorkspaceRecordsSchema, type ManagerNote, type ManagerPlan } from '@open-mercato/cezar-api-client'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { cez, unwrap } from '@/api/client'
import { useProjectScope } from '@/api/project-scope-context'
import { Button } from '@/components/ui/button'
import { Link } from '@/lib/project-router'
import { Markdown } from '@/routes/task-thread/markdown'

const recordKeys = ['manager-records'] as const
const projectRecords = () => cez.api.v1.p[':projectId']['manager-records']
const managerRecords = () => cez.api.v1.workspace.managers[':id'].records

function NoteRows({ projectId, notes, showProject = false, preview = false }: { projectId: string; notes: ManagerNote[]; showProject?: boolean; preview?: boolean }) {
  const cache = useQueryClient()
  const update = useMutation({
    mutationFn: async ({ note, action }: { note: ManagerNote; action: 'acknowledge-note' | 'resolve-note' }) =>
      unwrap(await projectRecords()[':id'].$post({
        param: { projectId: encodeURIComponent(projectId), id: encodeURIComponent(note.managerId) },
        json: { action, id: note.id, revision: note.revision },
      }), '/manager-records'),
    onSettled: () => cache.invalidateQueries({ queryKey: recordKeys }),
  })
  return (
    <div className="min-w-0 divide-y divide-border">
      {update.isError ? <p role="alert" className="break-words py-2 text-sm">{update.error.message}</p> : null}
      {notes.map((note) => (
        <article key={note.id} className="py-3">
          <details className="group min-w-0">
            <summary className="cursor-pointer break-words text-sm font-medium focus-visible:outline-ring">
              {note.title}
              {showProject ? <span className="ml-2 font-normal text-muted-foreground">{projectId}</span> : null}
              {preview ? <span className="mt-1 block truncate font-normal text-muted-foreground group-open:hidden">{note.body.split('\n', 1)[0]}</span> : null}
            </summary>
            <div className="mt-2 min-w-0 space-y-2 break-words text-sm">
              <Markdown>{note.body}</Markdown>
              {note.evidence.map((item, index) => <Markdown key={index}>{item}</Markdown>)}
              {!note.resolved ? (
                <Button variant="ghost" size="sm" disabled={update.isPending} onClick={() => update.mutate({ note, action: 'resolve-note' })}>Resolve</Button>
              ) : null}
            </div>
          </details>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            {note.resolved ? <span>Resolved</span> : null}
            {note.acknowledged ? <span>{note.acknowledged.actor.type === 'manager' ? 'Acknowledged by manager on your behalf' : 'Read'}</span> : null}
            {!note.acknowledged && !note.resolved ? (
              <Button variant="outline" size="sm" disabled={update.isPending} onClick={() => update.mutate({ note, action: 'acknowledge-note' })}>Mark as read</Button>
            ) : null}
          </div>
        </article>
      ))}
    </div>
  )
}

function PlanRows({ projectId, plans }: { projectId: string; plans: ManagerPlan[] }) {
  const taskBase = `/p/${encodeURIComponent(projectId)}/tasks`
  return (
    <div className="min-w-0 divide-y divide-border">
      {plans.map((plan) => (
        <details key={plan.id} className="min-w-0 py-3">
          <summary className="cursor-pointer break-words text-sm focus-visible:outline-ring">
            <span className="font-medium">{plan.objective}</span>
            <span className="ml-2 text-muted-foreground">
              {plan.status === 'done' ? 'Complete' : plan.status === 'blocked' ? 'Blocked' : 'Active'} · {plan.steps.filter((step) => step.state === 'done').length}/{plan.steps.length} steps
            </span>
          </summary>
          {plan.status !== 'done' ? <p className="mt-1 break-words text-sm text-muted-foreground">{plan.blocker ?? plan.nextAction}</p> : null}
          <div className="mt-3 space-y-3 break-words text-sm">
            <Markdown>{plan.acceptance}</Markdown>
            {plan.completionEvidence ? <Markdown>{plan.completionEvidence}</Markdown> : null}
            {plan.decisions.length ? (
              <section>
                <h3 className="font-medium">Decisions</h3>
                <ul className="list-disc pl-5">{plan.decisions.map((decision, index) => <li key={index}>{decision}</li>)}</ul>
              </section>
            ) : null}
            <section>
              <h3 className="font-medium">Steps</h3>
              <ol className="list-decimal space-y-2 pl-5">
                {plan.steps.map((step) => (
                  <li key={step.id}>
                    <span>{step.title} <span className="text-muted-foreground">· {step.state === 'done' ? 'Complete' : step.state.replaceAll('-', ' ')}</span></span>
                    {step.evidence ? <Markdown>{step.evidence}</Markdown> : null}
                    {step.taskIds.map((taskId) => (
                      <Link key={taskId} className="mr-3 underline underline-offset-2" title={taskId} to={`${taskBase}/${encodeURIComponent(taskId)}`}>
                        {step.taskIds.length === 1 ? 'Open task' : `Task ${taskId.slice(0, 8)}`}
                      </Link>
                    ))}
                  </li>
                ))}
              </ol>
            </section>
          </div>
        </details>
      ))}
    </div>
  )
}

export function ProjectManagerRecordsRoute() {
  const { projectId } = useProjectScope()
  const id = projectId ?? 'default'
  const records = useQuery({
    queryKey: [...recordKeys, 'project', id],
    queryFn: async ({ signal }) => managerRecordsSchema.parse(await unwrap(await projectRecords().$get({
      param: { projectId: encodeURIComponent(id) },
    }, { init: { signal } }), '/manager-records')),
    refetchInterval: 10_000,
  })
  const plans = records.data?.plans ?? []
  const notes = records.data?.notes ?? []
  const active = plans.filter((plan) => plan.status !== 'done')
  const completed = plans.filter((plan) => plan.status === 'done')
  return (
    <main className="mx-auto grid min-w-0 max-w-3xl gap-5 p-4 md:p-6">
      <h1 className="sr-only text-lg font-semibold md:not-sr-only">Plans and notes</h1>
      {records.isPending ? <p role="status">Loading plans and notes…</p> : null}
      {records.isError ? <p role="alert">{records.error.message}</p> : null}
      {records.data && !plans.length && !notes.length ? <p className="text-sm text-muted-foreground">No plans or notes yet.</p> : null}
      {active.length ? <section><h2 className="text-sm font-semibold">Active plans</h2><PlanRows projectId={id} plans={active} /></section> : null}
      {completed.length ? (
        <details>
          <summary className="cursor-pointer text-sm font-medium focus-visible:outline-ring">Completed plans <span className="ml-1 text-muted-foreground">{completed.length}</span></summary>
          <PlanRows projectId={id} plans={completed} />
        </details>
      ) : null}
      {notes.length ? <section><h2 className="text-sm font-semibold">Notes</h2><NoteRows projectId={id} notes={notes} /></section> : null}
    </main>
  )
}

export function ManagerReturnCards({ managerId }: { managerId: string }) {
  const records = useQuery({
    queryKey: [...recordKeys, 'manager', managerId],
    queryFn: async ({ signal }) => managerWorkspaceRecordsSchema.parse(await unwrap(await managerRecords().$get({
      param: { id: encodeURIComponent(managerId) },
    }, { init: { signal } }), '/workspace/managers/records')),
    refetchInterval: 10_000,
  })
  const projects = records.data?.projects
    .map(({ projectId, notes }) => ({ projectId, notes: notes.filter((note) => !note.acknowledged && !note.resolved) }))
    .filter(({ notes }) => notes.length > 0) ?? []
  const unread = projects.flatMap(({ notes }) => notes).sort((a, b) => (b.history[0]?.at ?? '').localeCompare(a.history[0]?.at ?? ''))
  const latest = unread[0]
  if (!latest) return null
  return (
    <aside aria-label="Unread notes" className="min-w-0 shrink-0 border-b border-border px-3 py-2 md:px-5">
      <details>
        <summary className="cursor-pointer text-sm font-medium focus-visible:outline-ring">
          Unread notes <span className="ml-1 text-muted-foreground">{unread.length}</span>
          <span className="ml-2 inline-block max-w-[55%] truncate align-bottom font-normal text-muted-foreground">{latest.title}</span>
        </summary>
        <div className="mt-2 max-h-[28vh] overflow-auto">
          {projects.map(({ projectId, notes }) => <NoteRows key={projectId} projectId={projectId} notes={notes} showProject={projects.length > 1} preview />)}
        </div>
      </details>
    </aside>
  )
}
