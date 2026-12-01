import { managerRecordsSchema, managerWorkspaceRecordsSchema, type ManagerNote, type ManagerRecords } from '@open-mercato/cezar-api-client'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { cez, unwrap } from '@/api/client'
import { useProjectScope } from '@/api/project-scope-context'
import { Button } from '@/components/ui/button'
import { Link } from '@/lib/project-router'

const recordKeys = ['manager-records'] as const
const projectRecords = () => cez.api.v1.p[':projectId']['manager-records']
const managerRecords = () => cez.api.v1.workspace.managers[':id'].records

function RecordCards({ projectId, data, welcome = false }: { projectId: string; data: ManagerRecords; welcome?: boolean }) {
  const cache = useQueryClient()
  const update = useMutation({
    mutationFn: async ({ note, action }: { note: ManagerNote; action: 'acknowledge-note' | 'resolve-note' }) =>
      unwrap(await projectRecords()[':id'].$post({
        param: { projectId: encodeURIComponent(projectId), id: encodeURIComponent(note.managerId) },
        json: { action, id: note.id, revision: note.revision },
      }), '/manager-records'),
    onSettled: () => cache.invalidateQueries({ queryKey: recordKeys }),
  })
  const plans = welcome ? data.plans.filter((item) => item.status !== 'done') : data.plans
  const notes = welcome ? data.notes.filter((item) => !item.acknowledged && !item.resolved) : data.notes
  return (
    <div className="grid gap-3">
      {update.isError ? <p role="alert" className="text-sm">{update.error.message}</p> : null}
      {notes.length ? (
        <section className="grid gap-2">
          <h2 className="text-sm font-semibold">{welcome ? 'Since you were away' : 'Notes'}</h2>
          {notes.map((note) => (
            <article key={note.id} className="grid min-w-0 gap-2 rounded-md border border-border bg-card p-3">
              <h3 className="break-words font-medium">{note.title}</h3>
              <p className="whitespace-pre-wrap break-words text-sm">{note.body}</p>
              {note.evidence.length ? <ul className="list-disc break-words pl-5 text-sm">{note.evidence.map((item, index) => <li key={index}>{item}</li>)}</ul> : null}
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                {note.acknowledged ? <span>{note.acknowledged.actor.type === 'manager' ? 'Acknowledged by manager on your behalf' : 'Acknowledged'}</span> : (
                  <Button variant="outline" size="sm" disabled={update.isPending} onClick={() => update.mutate({ note, action: 'acknowledge-note' })}>Mark as read</Button>
                )}
                {note.resolved ? <span>Resolved</span> : (
                  <Button variant="ghost" size="sm" disabled={update.isPending} onClick={() => update.mutate({ note, action: 'resolve-note' })}>Resolve</Button>
                )}
              </div>
            </article>
          ))}
        </section>
      ) : null}
      {plans.length ? (
        <section className="grid gap-2">
          <h2 className="text-sm font-semibold">Plans</h2>
          {plans.map((plan) => (
            <details key={plan.id} className="rounded-md border border-border bg-card p-3">
              <summary className="cursor-pointer break-words text-sm font-medium">{plan.objective} · {plan.steps.filter((step) => step.state === 'done').length}/{plan.steps.length} · {plan.status}</summary>
              <div className="mt-3 grid gap-2 break-words text-sm">
                {plan.status === 'done' ? <p>{plan.completionEvidence}</p> : <p>{plan.nextAction}</p>}
                {plan.blocker ? <p>{plan.blocker}</p> : null}
                <p className="text-muted-foreground">{plan.acceptance}</p>
                <ol className="list-decimal space-y-2 pl-5">
                  {plan.steps.map((step) => (
                    <li key={step.id}>
                      <span>{step.title} · {step.state}</span>
                      {step.evidence ? <p className="text-muted-foreground">{step.evidence}</p> : null}
                      {step.taskIds.map((taskId) => (
                        <Link key={taskId} className="mr-2 underline" to={`/p/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(taskId)}`}>{taskId.slice(0, 8)}</Link>
                      ))}
                    </li>
                  ))}
                </ol>
              </div>
            </details>
          ))}
        </section>
      ) : null}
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
  return (
    <main className="mx-auto grid max-w-3xl gap-4 p-4 md:p-6">
      <h1 className="sr-only text-lg font-semibold md:not-sr-only">Plans and notes</h1>
      {records.isPending ? <p role="status">Loading plans and notes…</p> : null}
      {records.isError ? <p role="alert">{records.error.message}</p> : null}
      {records.data ? (
        records.data.plans.length || records.data.notes.length
          ? <RecordCards projectId={id} data={records.data} />
          : <p className="text-sm text-muted-foreground">No plans or notes yet.</p>
      ) : null}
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
  const projects = records.data?.projects.filter((project) =>
    project.plans.some((plan) => plan.status !== 'done') || project.notes.some((note) => !note.acknowledged && !note.resolved),
  )
  if (!projects?.length) return null
  return (
    <aside aria-label="Plans and unread notes" className="grid max-h-[34vh] shrink-0 gap-3 overflow-auto border-b border-border px-3 py-2 md:px-5">
      {projects.map((project) => <RecordCards key={project.projectId} projectId={project.projectId} data={project} welcome />)}
    </aside>
  )
}
