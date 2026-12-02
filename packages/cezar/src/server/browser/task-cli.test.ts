import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { runProjectBrowserCommand } from './task-cli.ts';

it('uses a loopback project capability and writes screenshot bytes to the task artifact directory', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'cez-browser-cli-'));
  const id = '22222222-2222-4222-8222-222222222222';
  const png = Uint8Array.of(137, 80, 78, 71);
  const request = vi.fn<typeof fetch>().mockResolvedValue(new Response(png));
  const io = { fetch: request, log: vi.fn(), error: vi.fn() };
  try {
    const env = { CEZ_API_URL: 'http://127.0.0.1:4321', CEZ_PROJECT_ID: 'alpha', CEZ_BROWSER_CAPABILITY: 'fixture', CEZ_ARTIFACTS_DIR: dir };
    expect(await runProjectBrowserCommand(['screenshot', id], env, io)).toBe(0);
    expect(request).toHaveBeenCalledWith(`http://127.0.0.1:4321/api/v1/p/alpha/browser-sessions/${id}/screenshot`,
      expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer fixture' }) }));
    expect(await readFile(join(dir, `browser-${id}.png`))).toEqual(Buffer.from(png));
    expect(await runProjectBrowserCommand(['list'], { ...env, CEZ_API_URL: 'https://example.invalid' }, io)).toBe(2);
    expect(request).toHaveBeenCalledOnce();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
