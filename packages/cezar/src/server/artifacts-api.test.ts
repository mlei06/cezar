import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runArtifactsEventSchema, runArtifactsResponseSchema } from '@open-mercato/cezar-contract';
import { MAX_ARTIFACT_BYTES } from '../runs/artifacts.ts';
import { artifactsDir, RunStore } from '../runs/store.ts';
import { publishArtifact } from '../runs/published-artifacts.ts';
import type { ArtifactInput } from '@open-mercato/cezar-contract';
import type { PastedContent, RunManager } from '../workflows/run.ts';
import { artifactCsp, artifactPickerOrigins, artifactPickerTag, artifactsBaseUrl, artifactsFrame, openArtifact, readSelectedArtifacts, sameFileInside } from './artifacts.ts';
import { artifactPickerScript } from './preview/picker-script.ts';
import { apiRequest } from './loopback-request.testkit.ts';
import { createApp } from './server.ts';

/**
 * Run artifacts, served (spec `.ai/specs/2026-10-22-html-artifacts-and-impact.md` § Serving).
 * The security boundary first: agent-authored script runs on the cockpit's origin space, so the
 * exact CSP and the membership guard are pinned before anything else.
 */

describe('artifactCsp — the exact header (spec Q3/Q4)', () => {
  it('allows the CDN script allowlist by default, and nothing that can phone home', () => {
    expect(artifactCsp(true)).toBe(
      "sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox; default-src 'none'; " +
        "script-src 'unsafe-inline' https://cdnjs.cloudflare.com https://cdn.jsdelivr.net https://unpkg.com; " +
        "style-src 'unsafe-inline' https://fonts.googleapis.com https://cdnjs.cloudflare.com https://cdn.jsdelivr.net; " +
        "font-src data: https://fonts.gstatic.com; img-src data: blob:; media-src data: blob:; " +
        "connect-src 'none'; form-action 'none'; base-uri 'none'",
    );
  });

  it('drops every https: source with CEZ_ARTIFACTS_CDN=0', () => {
    expect(artifactCsp(false)).toBe(
      "sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox; default-src 'none'; " +
        "script-src 'unsafe-inline'; style-src 'unsafe-inline'; font-src data:; img-src data: blob:; " +
        "media-src data: blob:; connect-src 'none'; form-action 'none'; base-uri 'none'",
    );
  });

  it('never grants the same origin, in either mode', () => {
    for (const cdn of [true, false]) expect(artifactCsp(cdn)).not.toContain('allow-same-origin');
  });

  it("admits images and media from the run's own artifacts URL only — never 'self' or a host", () => {
    const csp = artifactCsp(false, 'http://127.0.0.1:4321/api/v1/runs/r1/artifacts/');
    expect(csp).toContain('img-src data: blob: http://127.0.0.1:4321/api/v1/runs/r1/artifacts/;');
    expect(csp).toContain('media-src data: blob: http://127.0.0.1:4321/api/v1/runs/r1/artifacts/;');
    expect(csp).toContain("connect-src 'none'");
    expect(csp).not.toContain("'self'");
  });
});

describe('artifactsBaseUrl', () => {
  it('cuts the request URL after /artifacts/, on either alias, without the query', () => {
    expect(artifactsBaseUrl('http://127.0.0.1:4321/api/v1/runs/r1/artifacts/report.html?v=2')).toBe(
      'http://127.0.0.1:4321/api/v1/runs/r1/artifacts/',
    );
    expect(artifactsBaseUrl('http://127.0.0.1:4321/api/v1/p/my-app/runs/r1/artifacts/shots/a.png')).toBe(
      'http://127.0.0.1:4321/api/v1/p/my-app/runs/r1/artifacts/',
    );
  });

  it('gives no source for a URL a CSP source list could misread', () => {
    expect(artifactsBaseUrl('not a url')).toBeUndefined();
    expect(artifactsBaseUrl('http://127.0.0.1:4321/api/v1/runs/r1/files')).toBeUndefined();
    expect(artifactsBaseUrl("http://127.0.0.1:4321/api/v1/runs/r;1'/artifacts/x.html")).toBeUndefined();
  });

  it("anchors on the route's own artifacts segment, not a folder named artifacts", () => {
    expect(artifactsBaseUrl('http://127.0.0.1:4321/api/v1/runs/r1/artifacts/artifacts/x.html')).toBe(
      'http://127.0.0.1:4321/api/v1/runs/r1/artifacts/',
    );
  });
});

describe('GET /runs/:id/artifacts[/:name]', () => {
  const savedCdn = process.env.CEZ_ARTIFACTS_CDN;
  let repoRoot: string;
  let outside: string;
  let store: RunStore;
  let app: Hono;
  let runId: string;
  let dir: string;

  beforeEach(() => {
    delete process.env.CEZ_ARTIFACTS_CDN;
    repoRoot = mkdtempSync(join(tmpdir(), 'cez-artifacts-api-'));
    outside = mkdtempSync(join(tmpdir(), 'cez-artifacts-outside-'));
    const dataDir = join(repoRoot, '.ai/cezar');
    store = RunStore.open(dataDir);
    runId = store.createRun({ title: 't', workflow: 'quick-task', task: 't', steps: [] }).id;
    dir = artifactsDir(dataDir, runId);
    mkdirSync(dir, { recursive: true });
    app = createApp({
      repoRoot,
      store,
      manager: { isActive: () => false } as unknown as RunManager,
      version: '0.0.0-test',
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    store.flush();
    rmSync(repoRoot, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
    if (savedCdn === undefined) delete process.env.CEZ_ARTIFACTS_CDN;
    else process.env.CEZ_ARTIFACTS_CDN = savedCdn;
  });

  const get = (path: string) => apiRequest(app, `/api/v1/runs/${runId}/artifacts${path}`);
  // `app.request` resolves a bare path against http://localhost.
  const ownBase = () => `http://localhost/api/v1/runs/${runId}/artifacts/`;

  it('publishes a durable copy visible to the project and run, then leaves a removal marker', async () => {
    const request = (path: string, init?: RequestInit) => apiRequest(app, `/api/v1/published-artifacts${path}`, init);
    writeFileSync(join(dir, 'plan.md'), '# Original plan');
    const publish = await request('', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ runId, name: 'plan.md' }),
    });
    expect(publish.status).toBe(201);
    const entry = await publish.json() as { id: string; localPath: string };
    expect(entry.localPath).toContain('/published-artifacts/');
    writeFileSync(join(dir, 'plan.md'), '# New draft');
    expect(await (await request(`/${entry.id}/file`)).text()).toBe('# Original plan');
    const [asset] = await (await request('')).json() as Array<{
      publishedFile: { baseDir: string; relativePath: string; writable: boolean };
      workingFile: { baseDir: string; relativePath: string; writable: boolean };
    }>;
    expect(asset!.publishedFile.writable).toBe(false);
    expect(asset!.workingFile.writable).toBe(true);
    expect(readFileSync(join(asset!.publishedFile.baseDir, asset!.publishedFile.relativePath), 'utf8')).toBe('# Original plan');
    expect(readFileSync(join(asset!.workingFile.baseDir, asset!.workingFile.relativePath), 'utf8')).toBe('# New draft');
    rmSync(dir, { recursive: true });
    expect(await (await request('')).json()).toEqual([expect.objectContaining({ id: entry.id, sourceRunId: runId })]);
    expect((await request(`/${entry.id}`, { method: 'DELETE' })).status).toBe(200);
    expect((await request(`/${entry.id}/file`)).status).toBe(404);
    expect(await (await request('')).json()).toEqual([]);
    expect(await (await request(`?runId=${runId}`)).json()).toEqual([
      expect.objectContaining({ id: entry.id, removed: true }),
    ]);
  });

  it('keeps only the selected support files in a published HTML bundle', async () => {
    mkdirSync(join(dir, 'report'));
    writeFileSync(join(dir, 'report', 'index.html'), '<img src="shot.png">');
    writeFileSync(join(dir, 'report', 'shot.png'), 'selected image');
    writeFileSync(join(dir, 'report', 'other.png'), 'unselected image');
    const publish = await apiRequest(app, '/api/v1/published-artifacts', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ runId, name: 'report/index.html', supportingFiles: ['report/shot.png'] }),
    });
    expect(publish.status).toBe(201);
    const { id } = await publish.json() as { id: string };
    const base = `/api/v1/published-artifacts/${id}`;
    const html = await apiRequest(app, `${base}/files/report/index.html`);
    expect(html.headers.get('content-security-policy')).toContain(`http://localhost${base}/files/`);
    expect(await html.text()).toBe('<img src="shot.png">');
    expect(await (await apiRequest(app, `${base}/files/report/shot.png`)).text()).toBe('selected image');
    expect((await apiRequest(app, `${base}/files/report/other.png`)).status).toBe(404);
    await apiRequest(app, base, { method: 'DELETE' });
    expect((await apiRequest(app, `${base}/files/report/shot.png`)).status).toBe(404);
  });

  it('downloads a published report with its filename instead of opening the preview', async () => {
    mkdirSync(join(dir, 'report'));
    writeFileSync(join(dir, 'report', 'plan.html'), '<h1>Plan</h1>');
    const published = await publishArtifact(join(repoRoot, '.ai', 'cezar'), runId, 'report/plan.html');
    const url = `/api/v1/published-artifacts/${published!.id}/files/report/plan.html`;
    const download = await apiRequest(app, `${url}?download=1&preview=1`);
    expect(download.status).toBe(200);
    expect(download.headers.get('content-type')).toBe('application/octet-stream');
    expect(download.headers.get('content-disposition')).toBe('attachment; filename="plan.html"');
    expect(await download.text()).toBe('<h1>Plan</h1>');
  });

  it('serves MP4 as video only when preview is requested', async () => {
    writeFileSync(join(dir, 'recording.mp4'), 'video');
    const published = await publishArtifact(join(repoRoot, '.ai/cezar'), runId, 'recording.mp4');
    const url = `/api/v1/published-artifacts/${published!.id}/files/recording.mp4`;
    expect((await apiRequest(app, url)).headers.get('content-disposition')).toMatch(/^attachment/);
    const preview = await apiRequest(app, `${url}?preview=1`);
    expect(preview.headers.get('content-type')).toBe('video/mp4');
    expect(await preview.text()).toBe('video');
  });

  it('preserves the deck extension during binary handoff without naming a project-library copy', async () => {
    writeFileSync(join(dir, 'review.pptx'), 'deck');
    const result = await readSelectedArtifacts(join(repoRoot, '.ai/cezar'), (id) => id === runId, [{ runId, name: 'review.pptx' }]);
    expect(result).toEqual([{
      mediaType: 'application/octet-stream', data: Buffer.from('deck').toString('base64'), sourceName: 'review.pptx',
    }]);
  });

  it('limits the combined size of selected artifacts', async () => {
    writeFileSync(join(dir, 'first.txt'), 'one');
    writeFileSync(join(dir, 'second.txt'), 'two');
    const selections = [{ runId, name: 'first.txt' }, { runId, name: 'second.txt' }];
    expect(await readSelectedArtifacts(join(repoRoot, '.ai/cezar'), (id) => id === runId, selections, 4)).toEqual({
      error: 'task attachments exceed the combined size limit', status: 400,
    });
  });

  it('hands only explicitly selected prior-task bytes to the review attachment pipeline', async () => {
    vi.stubEnv('CEZ_DRY_RUN', '1');
    writeFileSync(join(dir, 'evidence.md'), 'selected evidence');
    writeFileSync(join(dir, 'sibling.md'), 'unselected evidence');
    const startRun = vi.fn((_workflow, input: { images?: PastedContent[] }) => {
      expect(input.images).toEqual([{
        type: 'file', mediaType: 'text/markdown', data: Buffer.from('selected evidence').toString('base64'),
      }]);
      return store.createRun({ title: 'review', workflow: 'review-pr', task: 'Review PR #1', steps: [] });
    });
    app = createApp({
      repoRoot,
      store,
      manager: { isActive: () => false, startRun } as unknown as RunManager,
      version: '0.0.0-test',
    });
    const startReview = (selection: ArtifactInput) => apiRequest(app, '/api/v1/runs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ task: 'Review PR #1', workflow: 'review-pr', runner: 'codex', artifacts: [selection] }),
    });
    const res = await startReview({ runId, name: 'evidence.md' });
    expect(res.status, await res.text()).toBe(201);

    const revision = join(dir, '.versions', '1');
    mkdirSync(revision, { recursive: true });
    writeFileSync(join(revision, 'evidence.md'), 'selected evidence');
    writeFileSync(join(dir, 'evidence.md'), 'new current evidence');
    expect((await startReview({ runId, name: 'evidence.md', version: 1 })).status).toBe(201);
    const projectEntry = await publishArtifact(join(repoRoot, '.ai', 'cezar'), runId, 'evidence.md', { version: 1 });
    expect((await startReview({ publishedId: projectEntry!.id })).status).toBe(201);
    await apiRequest(app, `/api/v1/published-artifacts/${projectEntry!.id}`, { method: 'DELETE' });
    expect((await startReview({ publishedId: projectEntry!.id })).status).toBe(404);
    expect((await startReview({ runId, name: 'evidence.md', version: 2 })).status).toBe(404);
    expect((await startReview({ runId, name: 'missing.md' })).status).toBe(404);
    expect((await startReview({ runId, name: '../evidence.md' })).status).toBe(400);

    const otherData = join(outside, '.ai', 'cezar');
    const otherStore = RunStore.open(otherData);
    const otherId = otherStore.createRun({ title: 'other', workflow: 'quick-task', task: 'other', steps: [] }).id;
    otherStore.flush();
    const otherDir = artifactsDir(otherData, otherId);
    mkdirSync(otherDir, { recursive: true });
    writeFileSync(join(otherDir, 'evidence.md'), 'other project evidence');
    expect((await startReview({ runId: otherId, name: 'evidence.md' })).status).toBe(404);

    symlinkSync(join(otherDir, 'evidence.md'), join(dir, 'link.md'), 'file');
    symlinkSync(otherDir, join(dir, 'linked-folder'), 'junction');
    symlinkSync(revision, join(dir, '.versions', '3'), 'junction');
    expect((await startReview({ runId, name: 'link.md' })).status).toBe(404);
    expect((await startReview({ runId, name: 'linked-folder/evidence.md' })).status).toBe(404);
    expect((await startReview({ runId, name: 'evidence.md', version: 3 })).status).toBe(404);
    const linkedRun = store.createRun({ title: 'linked', workflow: 'quick-task', task: 'linked', steps: [] });
    symlinkSync(otherDir, artifactsDir(join(repoRoot, '.ai', 'cezar'), linkedRun.id), 'junction');
    expect((await startReview({ runId: linkedRun.id, name: 'evidence.md' })).status).toBe(404);

    writeFileSync(join(dir, 'large.md'), '');
    truncateSync(join(dir, 'large.md'), MAX_ARTIFACT_BYTES);
    expect((await startReview({ runId, name: 'large.md' })).status).toBe(400);
    expect(startRun).toHaveBeenCalledTimes(3);
  });

  it('lists and serves a file one folder down, by encoded name and by the relative URL a page uses', async () => {
    mkdirSync(join(dir, 'shots'));
    writeFileSync(join(dir, 'shots', 'a.png'), 'png');
    writeFileSync(join(dir, 'report.html'), '<img src="shots/a.png">');
    const list = runArtifactsResponseSchema.parse(await (await get('')).json());
    expect(list.artifacts.map((a) => a.name).sort()).toEqual(['report.html', 'shots/a.png']);
    for (const path of ['/shots%2Fa.png', '/shots/a.png']) {
      const res = await get(path);
      expect(res.status, path).toBe(200);
      expect(res.headers.get('content-type'), path).toBe('image/png');
      expect(await res.text(), path).toBe('png');
    }
  });

  it("serves a page's images past the listing cap", async () => {
    writeFileSync(join(dir, 'report.html'), '<p>r</p>');
    mkdirSync(join(dir, 'shots'));
    for (let i = 0; i < 80; i++) writeFileSync(join(dir, 'shots', `s${i}.png`), 'png');
    expect((await get('/report.html')).status).toBe(200);
    for (const i of [0, 79]) expect((await get(`/shots/s${i}.png`)).status).toBe(200);
  });

  it('openArtifact refuses a folder that became a symlink after the scan', async () => {
    mkdirSync(join(outside, 'secrets'));
    writeFileSync(join(outside, 'secrets', 'a.png'), 'secret');
    symlinkSync(join(outside, 'secrets'), join(dir, 'shots'));
    expect(await openArtifact(dir, 'shots/a.png')).toBeNull();
  });

  it('refuses a symlinked folder, a dot folder and anything two folders down', async () => {
    mkdirSync(join(outside, 'secrets'));
    writeFileSync(join(outside, 'secrets', 'a.png'), 'secret');
    symlinkSync(join(outside, 'secrets'), join(dir, 'linked'));
    mkdirSync(join(dir, '.versions', '1'), { recursive: true });
    writeFileSync(join(dir, '.versions', '1', 'a.png'), 'old');
    mkdirSync(join(dir, 'deep', 'er'), { recursive: true });
    writeFileSync(join(dir, 'deep', 'er', 'a.png'), 'deep');
    const list = runArtifactsResponseSchema.parse(await (await get('')).json());
    expect(list.artifacts).toEqual([]);
    expect((await get('/linked/a.png')).status).toBe(404);
    expect((await get('/linked%2Fa.png')).status).toBe(404);
    expect((await get('/.versions/a.png')).status).toBe(400);
    expect((await get('/deep%2Fer%2Fa.png')).status).toBe(400);
  });

  it('serves HTML with the sandbox CSP and the isolation headers', async () => {
    writeFileSync(join(dir, 'report.html'), '<title>Report</title><p>hi</p>');
    const res = await get('/report.html');
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('<title>Report</title><p>hi</p>');
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(res.headers.get('content-security-policy')).toBe(artifactCsp(true, ownBase()));
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    expect(res.headers.get('cross-origin-resource-policy')).toBe('same-origin');
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('derives the image source from the Host it saw and ignores X-Forwarded-Host in local mode (#1920, #426)', async () => {
    writeFileSync(join(dir, 'report.html'), '<img src="shots/a.png">');
    const res = await app.request(`http://localhost:5173/api/v1/runs/${runId}/artifacts/report.html`, {
      headers: { host: 'localhost:5173', 'x-forwarded-host': 'evil.example', 'x-forwarded-proto': 'https' },
    });
    expect(res.status).toBe(200);
    const csp = res.headers.get('content-security-policy') ?? '';
    expect(csp).toContain(`img-src data: blob: http://localhost:5173/api/v1/runs/${runId}/artifacts/`);
    expect(csp).not.toContain('evil.example');
  });

  it('serves the no-CDN CSP when CEZ_ARTIFACTS_CDN=0', async () => {
    process.env.CEZ_ARTIFACTS_CDN = '0';
    writeFileSync(join(dir, 'report.html'), '<p>hi</p>');
    const res = await get('/report.html');
    expect(res.headers.get('content-security-policy')).toBe(artifactCsp(false, ownBase()));
  });

  it('404s a dotfile, a dot-dot name and an absent file — only scan members are served', async () => {
    writeFileSync(join(dir, '.secret'), 'x');
    mkdirSync(join(dir, 'sub.html'));
    // A dotted name passes the regex and reaches the handler (a bare `..` is a URL dot segment).
    for (const name of ['.secret', '..x.html', 'sub.html', 'missing.html']) {
      expect((await get(`/${name}`)).status, name).toBe(404);
    }
  });

  it('refuses an encoded path separator at the validator (400)', async () => {
    const res = await get('/..%2Fruns.json');
    expect(res.status).toBe(400);
  });

  it('404s a symlink, even to a readable file outside the directory', async () => {
    writeFileSync(join(outside, 'secret.html'), '<p>secret</p>');
    symlinkSync(join(outside, 'secret.html'), join(dir, 'link.html'));
    const res = await get('/link.html');
    expect(res.status).toBe(404);
    expect(await res.text()).not.toContain('secret</p>');
    const list = runArtifactsResponseSchema.parse(await (await get('')).json());
    expect(list.artifacts.map((a) => a.name)).not.toContain('link.html');
  });

  it('serves an over-cap file download-only', async () => {
    const big = join(dir, 'huge.html');
    writeFileSync(big, '');
    truncateSync(big, MAX_ARTIFACT_BYTES + 1);
    const list = runArtifactsResponseSchema.parse(await (await get('')).json());
    expect(list.artifacts.find((a) => a.name === 'huge.html')?.kind).toBe('other');
    const res = await get('/huge.html');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="huge.html"');
    expect(res.headers.get('content-type')).toBe('application/octet-stream');
    expect(res.headers.get('content-security-policy')).not.toContain('allow-scripts');
    await res.body?.cancel();
  });

  it('serves markdown and json inert, with the image/text header set', async () => {
    writeFileSync(join(dir, 'notes.md'), '# Notes\n');
    writeFileSync(join(dir, 'review.json'), '{}');
    const md = await get('/notes.md');
    expect(md.headers.get('content-type')).toBe('text/markdown; charset=utf-8');
    expect(md.headers.get('content-security-policy')).toBe("default-src 'none'; style-src 'unsafe-inline'; sandbox");
    const json = await get('/review.json');
    expect(json.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(json.headers.get('content-disposition')).toBeNull();
  });

  it('lists the directory, newest first, with titles', async () => {
    writeFileSync(join(dir, 'a.html'), '<html><head><title> A  page </title></head></html>');
    const list = runArtifactsResponseSchema.parse(await (await get('')).json());
    expect(list.truncated).toBe(false);
    expect(list.artifacts).toEqual([
      expect.objectContaining({ name: 'a.html', kind: 'html', title: 'A page', size: expect.any(Number) }),
    ]);
  });

  it('404s an unknown run on both routes', async () => {
    expect((await apiRequest(app, '/api/v1/runs/nope/artifacts')).status).toBe(404);
    expect((await apiRequest(app, '/api/v1/runs/nope/artifacts/a.html')).status).toBe(404);
  });

  // Kept revisions (spec R4): `?v=<n>` serves `.versions/<n>/` through the same membership guard.
  it('serves a kept version with identical headers and lists the versions', async () => {
    writeFileSync(join(dir, 'impact.html'), '<title>v2</title>');
    mkdirSync(join(dir, '.versions/1'), { recursive: true });
    writeFileSync(join(dir, '.versions/1/impact.html'), '<title>v1</title>');
    writeFileSync(join(dir, '.versions/1/review.json'), '{}');
    const current = await get('/impact.html');
    const old = await get('/impact.html?v=1');
    expect(old.status).toBe(200);
    expect(await old.text()).toBe('<title>v1</title>');
    expect(await current.text()).toBe('<title>v2</title>');
    for (const header of ['content-type', 'content-security-policy', 'x-content-type-options', 'referrer-policy', 'cross-origin-resource-policy', 'cache-control']) {
      expect(old.headers.get(header), header).toBe(current.headers.get(header));
    }
    const list = runArtifactsResponseSchema.parse(await (await get('')).json());
    expect(list.versions).toEqual([{ version: 1, updatedAt: expect.any(String), files: ['impact.html', 'review.json'] }]);
    expect(list.artifacts.map((a) => a.name)).toEqual(['impact.html']);
  });

  it('404s an unknown version, 400s a malformed one, and never follows a planted .versions symlink', async () => {
    writeFileSync(join(dir, 'impact.html'), '<p>now</p>');
    expect((await get('/impact.html?v=7')).status).toBe(404);
    expect((await get('/impact.html?v=0')).status).toBe(400);
    expect((await get('/impact.html?v=..')).status).toBe(400);
    mkdirSync(join(outside, '1'));
    writeFileSync(join(outside, '1/secret.html'), '<p>secret</p>');
    symlinkSync(outside, join(dir, '.versions'));
    const res = await get('/secret.html?v=1');
    expect(res.status).toBe(404);
    expect(await res.text()).not.toContain('secret</p>');
    expect(runArtifactsResponseSchema.parse(await (await get('')).json()).versions).toBeUndefined();
  });

  // `?picker=1`: the Assets view's element picker, appended to HTML only, headers untouched.
  describe('?picker=1', () => {
    const HEADERS = ['content-type', 'content-security-policy', 'x-content-type-options', 'referrer-policy', 'cross-origin-resource-policy', 'cache-control', 'content-disposition'];

    it('appends the picker after the page, bound to the http and https origins, with the same headers', async () => {
      const page = '<!doctype html><title>R</title><p>hi</p>';
      writeFileSync(join(dir, 'report.html'), page);
      const plain = await get('/report.html');
      const picked = await get('/report.html?picker=1');
      expect(picked.status).toBe(200);
      const body = await picked.text();
      expect(body.startsWith(page)).toBe(true);
      expect(body.slice(page.length)).toBe(artifactPickerTag(['http://localhost', 'https://localhost']));
      expect(body).toContain('"parentOrigins":["http://localhost","https://localhost"]');
      expect(body.match(/<script>/g)).toHaveLength(1);
      for (const header of HEADERS) expect(picked.headers.get(header), header).toBe(plain.headers.get(header));
    });

    it('works with ?v=<n> and on the nested route', async () => {
      mkdirSync(join(dir, '.versions/1'), { recursive: true });
      writeFileSync(join(dir, 'impact.html'), '<p>v2</p>');
      writeFileSync(join(dir, '.versions/1/impact.html'), '<p>v1</p>');
      mkdirSync(join(dir, 'pages'));
      writeFileSync(join(dir, 'pages/a.html'), '<p>a</p>');
      const old = await (await get('/impact.html?v=1&picker=1')).text();
      expect(old.startsWith('<p>v1</p>\n<script>')).toBe(true);
      const nested = await (await get('/pages/a.html?picker=1')).text();
      expect(nested.startsWith('<p>a</p>\n<script>')).toBe(true);
    });

    it('leaves the bytes alone without picker=1, and for every non-html kind', async () => {
      writeFileSync(join(dir, 'report.html'), '<p>hi</p>');
      writeFileSync(join(dir, 'notes.md'), '# n\n');
      writeFileSync(join(dir, 'review.json'), '{}');
      expect(await (await get('/report.html')).text()).toBe('<p>hi</p>');
      expect(await (await get('/notes.md?picker=1')).text()).toBe('# n\n');
      const json = await get('/review.json?picker=1');
      expect(await json.text()).toBe('{}');
      expect(json.headers.get('content-type')).toBe('application/json; charset=utf-8');
    });

    it('400s any other picker value', async () => {
      writeFileSync(join(dir, 'report.html'), '<p>hi</p>');
      expect((await get('/report.html?picker=true')).status).toBe(400);
    });
  });

  it('answers an empty listing when the directory does not exist yet', async () => {
    rmSync(dir, { recursive: true, force: true });
    const body = runArtifactsResponseSchema.parse(await (await get('')).json());
    expect(body).toEqual({ artifacts: [], truncated: false, outputDirectory: dir });
  });
});

describe('the artifacts SSE frame', () => {
  it('matches the contract on both streams', () => {
    const payload = { runId: 'r1', artifacts: [], truncated: false };
    expect(runArtifactsEventSchema.parse(artifactsFrame(payload))).toEqual({ type: 'artifacts', ...payload });
    expect(runArtifactsEventSchema.parse(artifactsFrame(payload, 'proj'))).toEqual({ type: 'artifacts', ...payload, project: 'proj' });
  });

  it('reaches /api/v1/events when the store publishes a listing', async () => {
    const repoRoot = mkdtempSync(join(tmpdir(), 'cez-artifacts-sse-'));
    const store = RunStore.open(join(repoRoot, '.ai/cezar'));
    const runId = store.createRun({ title: 't', workflow: 'quick-task', task: 't', steps: [] }).id;
    const app = createApp({ repoRoot, store, manager: { isActive: () => false } as unknown as RunManager, version: '0.0.0-test' });
    const controller = new AbortController();
    const res = await apiRequest(app, '/api/v1/events', { signal: controller.signal });
    const reader = res.body!.getReader();
    const listing = { artifacts: [{ name: 'demo.html', kind: 'html' as const, size: 3, updatedAt: new Date(0).toISOString() }], truncated: false };
    setTimeout(() => store.publishArtifacts(runId, listing), 20);
    let text = '';
    const decoder = new TextDecoder();
    while (!text.includes('event: artifacts')) {
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value);
    }
    // The data line follows the event line in the same frame.
    while (!/event: artifacts\ndata: .*\n/.test(text)) text += decoder.decode((await reader.read()).value);
    controller.abort();
    await reader.cancel().catch(() => undefined);
    const data = /event: artifacts\ndata: (.*)\n/.exec(text)![1]!;
    expect(runArtifactsEventSchema.parse(JSON.parse(data))).toEqual({ type: 'artifacts', runId, ...listing });
    store.flush();
    rmSync(repoRoot, { recursive: true, force: true });
  });
});

describe('sameFileInside — win32 dev mismatch (#2359)', () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'cez-sfi-'));
    mkdirSync(join(root, 'shots'));
    writeFileSync(join(root, 'shots', 'a.png'), 'x');
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  const file = () => join(root, 'shots', 'a.png');
  // win32: path stat() reports dev 0, the handle's fstat the volume serial.
  const winStat = async () => ({ dev: 0, ino: 7, size: 1 });

  it('accepts a nested file on win32 despite dev 0 vs the volume serial', async () => {
    expect(await sameFileInside(root, file(), { dev: 3263, ino: 7, size: 1 }, 'win32', winStat)).toBe(true);
  });

  it('still refuses a swapped file on win32 (ino or size differs)', async () => {
    expect(await sameFileInside(root, file(), { dev: 3263, ino: 8, size: 1 }, 'win32', winStat)).toBe(false);
    expect(await sameFileInside(root, file(), { dev: 3263, ino: 7, size: 2 }, 'win32', winStat)).toBe(false);
  });

  it('keeps the containment guard on win32', async () => {
    mkdirSync(join(root, 'a', 'b'), { recursive: true });
    writeFileSync(join(root, 'a', 'b', 'c.png'), 'x');
    expect(await sameFileInside(root, join(root, 'a', 'b', 'c.png'), { dev: 1, ino: 7, size: 1 }, 'win32', winStat)).toBe(false);
  });

  it('keeps comparing dev on POSIX', async () => {
    expect(await sameFileInside(root, file(), { dev: 3263, ino: 7, size: 1 }, 'linux', winStat)).toBe(false);
    expect(await sameFileInside(root, file(), { dev: 0, ino: 7, size: 1 }, 'linux', winStat)).toBe(true);
  });
});

describe('the artifact picker script', () => {
  it('carries no </ that could end its inline element, and is the picker without the location reporter', () => {
    const tag = artifactPickerTag(['http://h:1', 'https://h:1']);
    const inner = tag.slice(tag.indexOf('<script>') + '<script>'.length, tag.lastIndexOf('</script>'));
    expect(inner).not.toContain('</');
    expect(inner.toLowerCase()).not.toContain('</script');
    const script = artifactPickerScript(['http://h:1']);
    expect(script).not.toContain('__cezarLocation');
    expect(script).toContain('"upstreamOrigin":""');
  });

  it('escapes a </ in the origins too', () => {
    expect(artifactPickerTag(['http://x</script><b>'])).not.toContain('</script><b>');
  });

  it('derives both schemes from the request authority, and nothing for a non-http URL', () => {
    expect(artifactPickerOrigins('https://example.test:8443/api/v1/runs/r/artifacts/a.html?picker=1')).toEqual([
      'http://example.test:8443',
      'https://example.test:8443',
    ]);
    expect(artifactPickerOrigins('not a url')).toBeUndefined();
    expect(artifactPickerOrigins('file:///tmp/a.html')).toBeUndefined();
  });
});
