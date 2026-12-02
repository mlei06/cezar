import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'

import {
  deletePublishedArtifact,
  getPublishedArtifacts,
  getPublishedArtifactText,
  publishedArtifactUrl,
  publishTaskArtifact,
  revealPublishedArtifact,
  revealTaskArtifact,
} from '@/api/client'
import { useHealth } from '@/api/queries'
import { Button } from '@/components/ui/button'
import { Link, useActiveProjectId } from '@/lib/project-router'

import { Markdown } from '../task-thread/markdown'
import { ARTIFACT_IFRAME_SANDBOX } from './assets-model'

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
  const [previewId, setPreviewId] = useState<string>()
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
          {runId === undefined && entry.sourceAvailable ? (
            <Link className="text-label underline" to={`/tasks/${entry.sourceRunId}/assets/${encodeURIComponent(entry.name)}`}>Source task</Link>
          ) : null}
          {entry.removed ? <p className="text-muted-foreground">Removed from project</p> : (
            <>
              <p className="break-all font-mono text-label text-muted-foreground">{entry.localPath}</p>
              <div className="mt-2 flex flex-wrap gap-2">
                {/\.pdf$/i.test(entry.name) ? (
                  <Button asChild variant="outline" size="sm">
                    <a href={publishedArtifactUrl(entry.id, entry.name, 'preview')} target="_blank" rel="noreferrer">Open PDF</a>
                  </Button>
                ) : entry.kind !== 'other' || /\.mp4$/i.test(entry.name) ? (
                  <Button variant="outline" size="sm" onClick={() => setPreviewId(previewId === entry.id ? undefined : entry.id)}>
                    {previewId === entry.id ? 'Close preview' : 'Preview'}
                  </Button>
                ) : null}
                <Button asChild variant="outline" size="sm">
                  <a href={publishedArtifactUrl(entry.id, entry.name, 'download')} download={entry.name.split('/').at(-1)}>Download</a>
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
              {previewId === entry.id ? <PublishedPreview entry={entry} /> : null}
            </>
          )}
        </div>
      ))}
      {copyError ? <p role="alert">Could not copy the path. Select it above to copy it manually.</p> : null}
      {reveal.error || remove.error ? <p role="alert">{(reveal.error ?? remove.error)?.message}</p> : null}
    </section>
  )
}

function PublishedPreview({ entry }: { entry: { id: string; name: string; kind: string; label: string } }) {
  const src = publishedArtifactUrl(entry.id, entry.name, 'preview')
  const text = useQuery({
    queryKey: ['published-artifact-text', useActiveProjectId(), entry.id],
    queryFn: ({ signal }) => getPublishedArtifactText(entry.id, entry.name, { signal }),
    enabled: entry.kind === 'markdown' || entry.kind === 'json',
    retry: false,
  })
  if (entry.kind === 'html') {
    return <iframe className="mt-2 h-80 w-full border" title={entry.label} src={src} sandbox={ARTIFACT_IFRAME_SANDBOX} referrerPolicy="no-referrer" />
  }
  if (entry.kind === 'image') return <img className="mt-2 max-h-80 max-w-full" src={src} alt={entry.label} />
  if (/\.mp4$/i.test(entry.name)) return <video className="mt-2 max-h-80 max-w-full" controls preload="metadata" src={src} aria-label={entry.label} />
  if (text.isPending) return <p>Loading file…</p>
  if (text.isError) return <p role="alert">{text.error.message}</p>
  return entry.kind === 'markdown' ? <Markdown>{text.data}</Markdown> : <pre className="mt-2 overflow-auto">{text.data}</pre>
}

export function TaskArtifactLocation({ runId, path, name, version }: { runId: string; path: string; name: string; version?: number }) {
  const [copyError, setCopyError] = useState(false)
  const localHandoff = useHealth().data?.capabilities?.localHandoff
  const reveal = useMutation({ mutationFn: () => revealTaskArtifact(runId, name, version) })
  return (
    <div className="flex flex-wrap items-center gap-2 text-label">
      <span className="min-w-0 break-all font-mono text-muted-foreground">{path}</span>
      <Button variant="outline" size="sm" onClick={() => {
        setCopyError(!navigator.clipboard)
        void navigator.clipboard?.writeText(path).catch(() => setCopyError(true))
      }}>Copy task path</Button>
      {localHandoff ? <Button variant="outline" size="sm" onClick={() => reveal.mutate()}>Show task file in folder</Button> : null}
      {copyError ? <span role="alert">Could not copy the path. Select it above to copy it manually.</span> : null}
      {reveal.error ? <span role="alert">{reveal.error.message}</span> : null}
    </div>
  )
}

export function PublishArtifactButton({ runId, name, version, supportingFiles = [] }: {
  runId: string; name: string; version?: number; supportingFiles?: readonly string[]
}) {
  const projectId = useActiveProjectId()
  const queryClient = useQueryClient()
  const [selected, setSelected] = useState<string[]>([])
  const publish = useMutation({
    mutationFn: () => publishTaskArtifact({ runId, name, version, ...(selected.length ? { supportingFiles: selected } : {}) }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['published-artifacts', projectId] }),
  })
  return (
    <>
      {!!supportingFiles.length && (
        <details className="text-label">
          <summary>Include files linked by this HTML report</summary>
          {supportingFiles.map((file) => (
            <label className="flex items-center gap-2" key={file}>
              <input type="checkbox" checked={selected.includes(file)} disabled={selected.length >= 20 && !selected.includes(file)}
                onChange={(event) => setSelected(event.target.checked ? [...selected, file] : selected.filter((item) => item !== file))} />
              {file}
            </label>
          ))}
        </details>
      )}
      <Button variant="outline" size="sm" disabled={publish.isPending} onClick={() => publish.mutate()}>
        {publish.isPending ? 'Publishing…' : 'Publish to project'}
      </Button>
      {publish.error ? <span role="alert">{publish.error.message}</span> : null}
    </>
  )
}
