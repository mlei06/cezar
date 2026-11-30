import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'

import {
  deletePublishedArtifact,
  getPublishedArtifacts,
  publishedArtifactUrl,
  publishTaskArtifact,
  revealPublishedArtifact,
} from '@/api/client'
import { useHealth } from '@/api/queries'
import { Button } from '@/components/ui/button'
import { useActiveProjectId } from '@/lib/project-router'

export function usePublishedArtifacts(runId?: string, enabled = true) {
  const projectId = useActiveProjectId()
  return useQuery({
    queryKey: ['published-artifacts', projectId, runId],
    queryFn: ({ signal }) => getPublishedArtifacts(runId, { signal }),
    retry: false,
    enabled,
  })
}

export function PublishedArtifacts({ runId }: { runId?: string }) {
  const projectId = useActiveProjectId()
  const queryClient = useQueryClient()
  const [deleteId, setDeleteId] = useState<string>()
  const [copyError, setCopyError] = useState(false)
  const localHandoff = useHealth().data?.capabilities?.localHandoff
  const listing = usePublishedArtifacts(runId)
  const remove = useMutation({
    mutationFn: deletePublishedArtifact,
    onSuccess: () => {
      setDeleteId(undefined)
      return queryClient.invalidateQueries({ queryKey: ['published-artifacts', projectId] })
    },
  })
  const reveal = useMutation({ mutationFn: revealPublishedArtifact })

  if (listing.isError) return <p role="alert">Could not load published files. {listing.error.message}</p>
  if (!listing.data?.length) return null

  return (
    <section aria-label="Published project files" className="flex flex-col gap-2">
      <h2 className="text-ui font-semibold">Published project files</h2>
      {listing.data.map((entry) => (
        <div key={entry.id} className="min-w-0 rounded-lg border border-border p-3 text-ui">
          <p className="break-words font-medium">{entry.label}</p>
          {entry.removed ? <p className="text-muted-foreground">Removed from project</p> : (
            <>
              <p className="break-all font-mono text-label text-muted-foreground">{entry.localPath}</p>
              <div className="mt-2 flex flex-wrap gap-2">
                {entry.kind !== 'other' ? (
                  <Button asChild variant="outline" size="sm">
                    <a href={publishedArtifactUrl(entry.id)} target="_blank" rel="noreferrer">Open</a>
                  </Button>
                ) : null}
                <Button asChild variant="outline" size="sm">
                  <a href={publishedArtifactUrl(entry.id)} download={entry.name.split('/').at(-1)}>Download</a>
                </Button>
                <Button variant="outline" size="sm" onClick={() => {
                  if (!navigator.clipboard) {
                    setCopyError(true)
                    return
                  }
                  setCopyError(false)
                  void navigator.clipboard.writeText(entry.localPath).catch(() => setCopyError(true))
                }}>Copy path</Button>
                {localHandoff ? (
                  <Button variant="outline" size="sm" onClick={() => reveal.mutate(entry.id)}>Show in folder</Button>
                ) : null}
                {deleteId === entry.id ? (
                  <>
                    <Button variant="destructive" size="sm" disabled={remove.isPending} onClick={() => remove.mutate(entry.id)}>Confirm removal</Button>
                    <Button variant="ghost" size="sm" onClick={() => setDeleteId(undefined)}>Cancel</Button>
                  </>
                ) : (
                  <Button variant="ghost" size="sm" onClick={() => setDeleteId(entry.id)}>Delete</Button>
                )}
              </div>
            </>
          )}
        </div>
      ))}
      {copyError ? <p role="alert">Could not copy the path. Select it above to copy it manually.</p> : null}
      {reveal.error || remove.error ? <p role="alert">{(reveal.error ?? remove.error)?.message}</p> : null}
    </section>
  )
}

export function PublishArtifactButton({ runId, name, version }: { runId: string; name: string; version?: number }) {
  const projectId = useActiveProjectId()
  const queryClient = useQueryClient()
  const publish = useMutation({
    mutationFn: () => publishTaskArtifact({ runId, name, version }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['published-artifacts', projectId] }),
  })
  return (
    <>
      <Button variant="outline" size="sm" disabled={publish.isPending} onClick={() => publish.mutate()}>
        {publish.isPending ? 'Publishing…' : 'Publish to project'}
      </Button>
      {publish.error ? <span role="alert">{publish.error.message}</span> : null}
    </>
  )
}
