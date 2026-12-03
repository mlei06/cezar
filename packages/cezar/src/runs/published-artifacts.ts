import { createHash, randomUUID } from 'node:crypto';
import { constants, createWriteStream } from 'node:fs';
import { lstat, mkdir, mkdtemp, open, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { ARTIFACT_PATH_RE, publishedArtifactIdSchema, runArtifactSchema } from '@open-mercato/cezar-contract';
import { z } from 'zod';
import { openArtifact } from '../server/artifacts.ts';
import { existingVersionDir, findArtifact } from './artifacts.ts';
import { artifactsDir } from './store.ts';

const entrySchema = runArtifactSchema.extend({
  id: publishedArtifactIdSchema,
  name: z.string().regex(ARTIFACT_PATH_RE),
  label: z.string().min(1).max(200),
  sourceRunId: z.string(),
  sourceVersion: z.number().int().positive().optional(),
  publishedAt: z.string(),
  supportingFiles: z.array(z.string().regex(ARTIFACT_PATH_RE)).max(20).optional(),
});
type Entry = z.infer<typeof entrySchema>;
export type PublishedArtifact = Entry & { localPath: string; removed: boolean };

function projectLibrary(dataDir: string): string {
  return join(dataDir, 'published-artifacts');
}

async function isDirectory(path: string): Promise<boolean> {
  return (await lstat(path).catch(() => undefined))?.isDirectory() ?? false;
}

function pathFor(dir: string, entry: Entry): string {
  return join(dir, 'files', entry.name);
}

export async function workingArtifactDirectory(dataDir: string, sourceRunId: string): Promise<string | null> {
  if (!/^[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}$/.test(sourceRunId)) return null;
  const root = join(dataDir, 'artifacts');
  const runDir = artifactsDir(dataDir, sourceRunId);
  if (!(await isDirectory(root)) || !(await isDirectory(runDir))) return null;
  return runDir;
}

/** The caller resolves the source run against the project before calling. */
export async function publishArtifact(
  dataDir: string,
  sourceRunId: string,
  name: string,
  options: { version?: number; label?: string; id?: string; supportingFiles?: string[] } = {},
): Promise<PublishedArtifact | null> {
  const runDir = await workingArtifactDirectory(dataDir, sourceRunId);
  if (!runDir) return null;
  const sourceDir = options.version === undefined ? runDir : await existingVersionDir(runDir, options.version);
  const file = sourceDir && await findArtifact(sourceDir, name);
  const supportingFiles = [...new Set(options.supportingFiles)].filter((path) => path !== name);
  if (!sourceDir || !file) return null;

  const id = options.id ?? randomUUID();
  if (!publishedArtifactIdSchema.safeParse(id).success) return null;
  if (options.id) {
    const previous = await getPublishedArtifact(dataDir, id);
    if (previous) return previous;
  }
  const entry = entrySchema.parse({
    ...file,
    id,
    label: options.label?.trim() || file.title || file.name.slice(0, 200),
    sourceRunId,
    sourceVersion: options.version,
    publishedAt: new Date().toISOString(),
    ...(supportingFiles.length ? { supportingFiles } : {}),
  });
  const library = projectLibrary(dataDir);
  await mkdir(library, { recursive: true, mode: 0o700 });
  if (!(await isDirectory(library))) return null;
  const staging = await mkdtemp(join(library, '.publish-'));
  try {
    for (const path of [name, ...supportingFiles]) {
      if (!(await findArtifact(sourceDir, path))) return null;
      const destination = join(staging, 'files', path);
      await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
      const source = await openArtifact(sourceDir, path);
      if (!source) return null;
      await pipeline(Readable.fromWeb(source), createWriteStream(destination, { flags: 'wx', mode: 0o600 }));
    }
    entry.size = (await lstat(pathFor(staging, entry))).size;
    await writeFile(join(staging, 'artifact.json'), JSON.stringify(entry), { flag: 'wx', mode: 0o600 });
    const dir = join(library, id);
    try {
      await rename(staging, dir);
    } catch (error) {
      const previous = options.id && await getPublishedArtifact(dataDir, id);
      if (previous) return previous;
      throw error;
    }
    return { ...entry, localPath: pathFor(dir, entry), removed: false };
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

export async function getPublishedArtifact(dataDir: string, id: string): Promise<PublishedArtifact | null> {
  const library = projectLibrary(dataDir);
  const dir = join(library, id);
  if (!publishedArtifactIdSchema.safeParse(id).success || !(await isDirectory(library)) || !(await isDirectory(dir))) return null;
  try {
    const metadata = join(dir, 'artifact.json');
    if (!(await lstat(metadata)).isFile()) return null;
    const parsed = entrySchema.safeParse(JSON.parse(await readFile(metadata, 'utf8')));
    if (!parsed.success || parsed.data.id !== id) return null;
    const entry = parsed.data;
    const files = join(dir, 'files');
    const available = await isDirectory(files) && Boolean(await findArtifact(files, entry.name));
    return { ...entry, localPath: pathFor(dir, entry), removed: !available };
  } catch {
    return null;
  }
}

export async function listPublishedArtifacts(
  dataDir: string,
  options: { sourceRunId?: string } = {},
): Promise<PublishedArtifact[]> {
  const library = projectLibrary(dataDir);
  if (!(await isDirectory(library))) return [];
  const ids = await readdir(library).catch(() => []);
  const entries: PublishedArtifact[] = [];
  for (const id of ids) {
    const entry = await getPublishedArtifact(dataDir, id);
    if (entry && (options.sourceRunId === undefined ? !entry.removed : entry.sourceRunId === options.sourceRunId)) {
      entries.push(entry);
    }
  }
  return entries.sort((a, b) => b.publishedAt.localeCompare(a.publishedAt) || a.id.localeCompare(b.id));
}

/** Keep the provenance entry so the producing task can show that its published file was removed. */
export async function removePublishedArtifact(dataDir: string, id: string): Promise<boolean> {
  const entry = await getPublishedArtifact(dataDir, id);
  if (!entry) return false;
  const dir = join(projectLibrary(dataDir), id);
  const removed = join(dir, '.removed');
  if (!entry.removed) {
    await rename(join(dir, 'files'), removed).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
    });
  }
  await rm(removed, { recursive: true, force: true });
  return true;
}

/** Serving accepts a stable ID and uses the validated recorded name. */
export async function openPublishedArtifact(
  dataDir: string,
  id: string,
  name?: string,
): Promise<{ entry: Entry; stream: ReadableStream<Uint8Array> } | null> {
  const entry = await getPublishedArtifact(dataDir, id);
  if (!entry || entry.removed) return null;
  const path = name ?? entry.name;
  if (path !== entry.name && !entry.supportingFiles?.includes(path)) return null;
  const dir = join(projectLibrary(dataDir), id, 'files');
  const file = path === entry.name ? entry : await findArtifact(dir, path);
  if (!file) return null;
  const stream = await openArtifact(dir, path);
  return stream ? { entry: { ...entry, ...file }, stream } : null;
}

const publicationRequest = z.array(z.object({
  name: z.string().regex(ARTIFACT_PATH_RE),
  label: z.string().trim().min(1).max(200).optional(),
  supportingFiles: z.array(z.string().regex(ARTIFACT_PATH_RE)).max(20).optional(),
})).max(20);
const MAX_REQUEST_BYTES = 16 * 1024;

/** A task can request publication only for files in its own output directory. */
export async function publishRequestedArtifacts(dataDir: string, runId: string): Promise<boolean> {
  const dir = artifactsDir(dataDir, runId);
  if (!(await isDirectory(join(dataDir, 'artifacts'))) || !(await isDirectory(dir))) return false;
  const request = await open(join(dir, '.publish.json'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    .catch(() => undefined);
  if (!request) return false;
  let entries: z.infer<typeof publicationRequest>;
  try {
    const info = await request.stat();
    if (!info.isFile() || info.size > MAX_REQUEST_BYTES) return false;
    const buffer = Buffer.alloc(MAX_REQUEST_BYTES + 1);
    const { bytesRead } = await request.read(buffer);
    if (bytesRead > MAX_REQUEST_BYTES) return false;
    entries = publicationRequest.parse(JSON.parse(buffer.toString('utf8', 0, bytesRead)));
  } catch {
    return false;
  } finally {
    await request.close();
  }
  let published = false;
  for (const { name, label, supportingFiles } of entries) {
    const hash = createHash('sha256').update(JSON.stringify(supportingFiles?.length ? [runId, name, label, supportingFiles] : [runId, name, label])).digest('hex');
    const id = `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
    if (await getPublishedArtifact(dataDir, id)) continue;
    const entry = await publishArtifact(dataDir, runId, name, { label, id, supportingFiles }).catch(() => null);
    published ||= Boolean(entry && !entry.removed);
  }
  return published;
}
