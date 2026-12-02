import { constants } from 'node:fs';
import { lstat, open, realpath, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { MAX_ATTACHMENT_BASE64, MAX_ATTACHMENTS_TOTAL_BASE64, BINARY_ATTACHMENT_MEDIA_TYPE, sanitizeAttachmentName, type RunArtifact, type RunArtifactsEvent, type RunArtifactVersion, type ArtifactInput } from '@open-mercato/cezar-contract';
import { existingVersionDir, findArtifact } from '../runs/artifacts.ts';
import { artifactsDir } from '../runs/store.ts';
import { imageMimeType } from './git-changes.ts';
import { artifactPickerScript } from './preview/picker-script.ts';

/**
 * Serving run artifacts (spec `.ai/specs/2026-10-22-html-artifacts-and-impact.md` § Serving).
 *
 * HTML runs on the cockpit origin but in an OPAQUE one: the CSP `sandbox` directive (no
 * `allow-same-origin`) holds even when the URL is opened directly in a tab. Never add
 * `allow-same-origin` here — it re-opens the API to every page an agent writes.
 */

const CDN_SCRIPT = ['https://cdnjs.cloudflare.com', 'https://cdn.jsdelivr.net', 'https://unpkg.com'];
const CDN_STYLE = ['https://fonts.googleapis.com', 'https://cdnjs.cloudflare.com', 'https://cdn.jsdelivr.net'];
const CDN_FONT = ['https://fonts.gstatic.com'];

/**
 * The exact CSP of an HTML artifact (Q3 + Q4). `cdnEnabled` false drops every `https:` source.
 * `ownBase` is this run's artifacts URL (`artifactsBaseUrl`): images and media load from there
 * only. `'self'` is not used — it would admit every cockpit route, and no other run's files.
 */
export function artifactCsp(cdnEnabled: boolean, ownBase?: string): string {
  const src = (base: string[], cdn: string[]) => [...base, ...(cdnEnabled ? cdn : [])].join(' ');
  const own = ownBase ? ` ${ownBase}` : '';
  return [
    'sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox',
    "default-src 'none'",
    `script-src ${src(["'unsafe-inline'"], CDN_SCRIPT)}`,
    `style-src ${src(["'unsafe-inline'"], CDN_STYLE)}`,
    `font-src ${src(['data:'], CDN_FONT)}`,
    `img-src data: blob:${own}`,
    `media-src data: blob:${own}`,
    "connect-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
  ].join('; ');
}

/** The no-script set the raw image route already sends (`/runs/:id/files?raw=1`). */
const INERT_CSP = "default-src 'none'; style-src 'unsafe-inline'; sandbox";

/**
 * The run's artifacts directory as a CSP source, from the URL the artifact was requested at:
 * everything up to and including `/runs/<id>/artifacts/`, so a page's relative `<img src>` resolves inside
 * it whichever alias (`/api/v1/…` or `/api/v1/p/<project>/…`) served the page. `undefined` when the
 * URL holds anything a CSP source list could misread. The host is the one this server saw: behind
 * a proxy that rewrites `Host` (the Vite dev proxy included) the images fail closed.
 */
export function artifactsBaseUrl(requestUrl: string): string | undefined {
  let url: URL;
  try {
    url = new URL(requestUrl);
  } catch {
    return undefined;
  }
  // The route's own `/runs/<id>/artifacts/`, never a folder that happens to be named `artifacts`.
  const route = /^.*?\/(?:runs\/[^/]+\/artifacts|published-artifacts\/[^/]+\/files)\//.exec(url.pathname);
  if (!route || (url.protocol !== 'http:' && url.protocol !== 'https:')) return undefined;
  const base = `${url.origin}${route[0]}`;
  return /^[A-Za-z0-9:/._~%@[\]-]+$/.test(base) ? base : undefined;
}

/**
 * The cockpit origins an artifact's picker may talk to: the request's authority over both
 * `http:` and `https:` (a TLS proxy in front sees one, this server the other). `undefined` for
 * a URL that is not http(s) — the page is then served unmodified.
 */
export function artifactPickerOrigins(requestUrl: string): string[] | undefined {
  let url: URL;
  try {
    url = new URL(requestUrl);
  } catch {
    return undefined;
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || !url.host) return undefined;
  return [`http://${url.host}`, `https://${url.host}`];
}

/** The inline `<script>` appended to a picked HTML artifact; `</` is escaped so nothing in it ends the element. */
export function artifactPickerTag(origins: string[]): string {
  return `\n<script>${artifactPickerScript(origins).replace(/<\//g, '<\\/')}</script>\n`;
}

/**
 * The file's bytes, then `tail` — streamed, never buffered. Appended, not prepended: a script
 * before the doctype would drop the page into quirks mode.
 */
export function appendToStream(stream: ReadableStream<Uint8Array>, tail: string): ReadableStream<Uint8Array> {
  const reader = stream.getReader();
  let done = false;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (done) return;
      const chunk = await reader.read();
      if (!chunk.done) {
        controller.enqueue(chunk.value);
        return;
      }
      done = true;
      controller.enqueue(new TextEncoder().encode(tail));
      controller.close();
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
}

/** Response headers for one listed artifact, by kind. */
export function artifactHeaders(artifact: RunArtifact, cdnEnabled: boolean, ownBase?: string): Record<string, string> {
  const common = { 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' };
  switch (artifact.kind) {
    case 'html':
      return {
        ...common,
        'content-type': 'text/html; charset=utf-8',
        'content-security-policy': artifactCsp(cdnEnabled, ownBase),
        'referrer-policy': 'no-referrer',
        'cross-origin-resource-policy': 'same-origin',
      };
    case 'markdown':
      return { ...common, 'content-type': 'text/markdown; charset=utf-8', 'content-security-policy': INERT_CSP };
    case 'json':
      return { ...common, 'content-type': 'application/json; charset=utf-8', 'content-security-policy': INERT_CSP };
    case 'image':
      return {
        ...common,
        'content-type': imageMimeType(artifact.name) ?? 'application/octet-stream',
        'content-security-policy': INERT_CSP,
      };
    default:
      return {
        ...common,
        'content-type': 'application/octet-stream',
        'content-security-policy': INERT_CSP,
        'content-disposition': `attachment; filename="${artifact.name}"`,
      };
  }
}

/**
 * Open a listed artifact for streaming. `O_NOFOLLOW` + an fstat on the opened handle close the
 * window between the membership scan and the read: a file swapped for a symlink is refused. For
 * a nested name `O_NOFOLLOW` guards only the last segment, so the opened file must also be the
 * one its real path names inside `dir` — a folder swapped for a symlink is refused too.
 */
export async function openArtifact(dir: string, name: string): Promise<ReadableStream<Uint8Array> | null> {
  let handle;
  try {
    const path = join(dir, name);
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const opened = await handle.stat();
    if (!opened.isFile() || (name.includes('/') && !(await sameFileInside(dir, path, opened)))) {
      await handle.close();
      return null;
    }
  } catch {
    await handle?.close().catch(() => undefined);
    return null;
  }
  return Readable.toWeb(handle.createReadStream()) as ReadableStream<Uint8Array>;
}

/** Decoded bytes per staged artifact: what one inline attachment may carry (`attachmentInputSchema`). */
const MAX_SELECTED_ARTIFACT_BYTES = Math.floor((MAX_ATTACHMENT_BASE64 * 3) / 4);

const TEXT_ARTIFACT_EXTENSIONS = new Set(['txt', 'html', 'htm', 'json', 'csv', 'log', 'diff', 'patch', 'yaml', 'yml', 'xml', 'svg', 'ndjson']);

/** The attachment media type a staged artifact travels as: an image stays viewable, Markdown and
 *  PDF keep theirs, other text lands as `.txt` so a reader's file tools open it, the rest as bytes. */
function selectedArtifactMediaType(name: string): string {
  const ext = name.includes('.') ? (name.split('.').pop() ?? '').toLowerCase() : '';
  const image = imageMimeType(name);
  if (image && ext !== 'svg') return image;
  if (ext === 'md' || ext === 'markdown') return 'text/markdown';
  if (ext === 'pdf') return 'application/pdf';
  return TEXT_ARTIFACT_EXTENSIONS.has(ext) ? 'text/plain' : BINARY_ATTACHMENT_MEDIA_TYPE;
}

interface StagedArtifact {
  mediaType: string;
  data: string;
  sourceName?: string;
}

/**
 * Read the artifacts a new task selected from prior tasks (a review's evidence), by the serving
 * route's rules: the run must be in THIS project's store, the file must pass `findArtifact` (no
 * dot paths, no symlinks, top level or one real folder down) and is opened without following a
 * link. Only the selected files are read; an unknown run or file is a 404, as `GET` answers it.
 */
export async function readSelectedArtifacts(
  dataDir: string,
  hasRun: (id: string) => boolean,
  selections: readonly ArtifactInput[],
  remainingBase64 = MAX_ATTACHMENTS_TOTAL_BASE64,
  openPublished?: (id: string) => Promise<{ entry: RunArtifact; stream: ReadableStream<Uint8Array> } | null>,
): Promise<StagedArtifact[] | { error: string; status: 404 | 400 }> {
  const staged: StagedArtifact[] = [];
  for (const selection of selections) {
    const label = 'publishedId' in selection ? selection.publishedId
      : `${selection.runId}/${selection.name}${selection.version ? ` (revision ${selection.version})` : ''}`;
    const source = 'publishedId' in selection
      ? await openPublished?.(selection.publishedId)
      : await openTaskArtifact(dataDir, hasRun, selection);
    if (!source) return { error: `artifact not found: ${label}`, status: 404 };
    const { stream, entry } = source;
    const byteLimit = Math.min(MAX_SELECTED_ARTIFACT_BYTES, Math.floor(remainingBase64 / 4) * 3);
    const limitError = {
      error: entry.size > MAX_SELECTED_ARTIFACT_BYTES ? `artifact too large to attach: ${label}`
        : 'task attachments exceed the combined size limit',
      status: 400 as const,
    };
    if (entry.size > byteLimit) {
      await stream.cancel().catch(() => undefined);
      return limitError;
    }
    const reader = stream.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > byteLimit) {
          await reader.cancel();
          return limitError;
        }
        chunks.push(value);
      }
    } catch {
      return { error: `artifact not found: ${label}`, status: 404 };
    } finally {
      reader.releaseLock();
    }
    const data = Buffer.concat(chunks, size).toString('base64');
    remainingBase64 -= data.length;
    const mediaType = selectedArtifactMediaType(entry.name);
    const sourceName = mediaType === BINARY_ATTACHMENT_MEDIA_TYPE ? sanitizeAttachmentName(basename(entry.name), mediaType) : null;
    staged.push({ mediaType, data, ...(sourceName ? { sourceName } : {}) });
  }
  return staged;
}

async function openTaskArtifact(
  dataDir: string,
  hasRun: (id: string) => boolean,
  selection: Exclude<ArtifactInput, { publishedId: string }>,
): Promise<{ entry: RunArtifact; stream: ReadableStream<Uint8Array> } | null> {
  if (!hasRun(selection.runId)) return null;
  const runDir = artifactsDir(dataDir, selection.runId);
  const [rootInfo, runInfo] = await Promise.all([
    lstat(dirname(runDir)).catch(() => undefined),
    lstat(runDir).catch(() => undefined),
  ]);
  if (!rootInfo?.isDirectory() || !runInfo?.isDirectory()) return null;
  const dir = selection.version === undefined ? runDir : await existingVersionDir(runDir, selection.version);
  const entry = dir && await findArtifact(dir, selection.name);
  if (!dir || !entry) return null;
  const stream = await openArtifact(dir, selection.name);
  return stream ? { stream, entry } : null;
}

/**
 * Exported for tests. On win32 `stat().dev` is 0 while a handle's fstat reports the volume
 * serial (#2359), so `dev` is not comparable there: identity is `ino` plus `size`.
 */
export async function sameFileInside(
  dir: string,
  path: string,
  opened: { dev: number; ino: number; size?: number },
  platform: NodeJS.Platform = process.platform,
  statFn: (p: string) => Promise<{ dev: number; ino: number; size: number }> = stat,
): Promise<boolean> {
  const [root, real] = await Promise.all([realpath(dir), realpath(path)]);
  if (dirname(dirname(real)) !== root) return false;
  const now = await statFn(real);
  if (platform === 'win32') {
    return now.ino === opened.ino && (opened.size === undefined || now.size === opened.size);
  }
  return now.dev === opened.dev && now.ino === opened.ino;
}

/** What `RunStore.publishArtifacts` emits as `('artifacts', …)`. */
export interface ArtifactsBusPayload {
  runId: string;
  artifacts: RunArtifact[];
  truncated: boolean;
  versions?: RunArtifactVersion[];
}

/** The `artifacts` SSE frame; `project` only on the workspace stream. */
export function artifactsFrame(payload: ArtifactsBusPayload, project?: string): RunArtifactsEvent {
  return {
    type: 'artifacts',
    runId: payload.runId,
    artifacts: payload.artifacts,
    truncated: payload.truncated,
    ...(payload.versions?.length ? { versions: payload.versions } : {}),
    ...(project !== undefined ? { project } : {}),
  };
}
