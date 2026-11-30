import { expect, it, vi } from 'vitest';
import type { Browser } from 'playwright-core';
import { ProjectBrowserSessions } from './project-sessions.ts';

function fakeBrowser() {
  let currentUrl = 'about:blank';
  const page = {
    url: () => currentUrl,
    isClosed: () => false,
    goto: vi.fn(async (url: string) => { currentUrl = url; }),
    screenshot: vi.fn(async () => Buffer.from([137, 80, 78, 71])),
  };
  const close = vi.fn(async () => {});
  const browser = {
    newContext: async () => ({ newPage: async () => page, pages: () => [page] }),
    close, once: vi.fn(), isConnected: () => true,
  } as unknown as Browser;
  return { browser, page, close };
}

it('scopes named sessions to their project and closes only the selected browser', async () => {
  const first = fakeBrowser();
  const second = fakeBrowser();
  const launch = vi.fn().mockResolvedValueOnce(first.browser).mockResolvedValueOnce(second.browser);
  const sessions = new ProjectBrowserSessions(launch);
  const one = await sessions.create('/projects/one', { name: 'App', url: 'http://127.0.0.1:3333' });
  const two = await sessions.create('/projects/two', { name: 'App' });
  expect(sessions.list('/projects/one')).toEqual([one]);
  await expect(sessions.screenshot('/projects/two', one.id)).rejects.toMatchObject({ status: 404 });
  await expect(sessions.navigate('/projects/one', one.id, 'https://example.invalid')).resolves.toMatchObject({ url: 'https://example.invalid' });
  expect(await sessions.screenshot('/projects/one', one.id)).toEqual(Uint8Array.of(137, 80, 78, 71));
  await sessions.close('/projects/one', one.id);
  expect(first.close).toHaveBeenCalledOnce();
  expect(second.close).not.toHaveBeenCalled();
  expect(sessions.list('/projects/two')).toEqual([two]);
  await sessions.dispose();
  expect(second.close).toHaveBeenCalledOnce();
});

it('releases a launching browser when the owning project closes', async () => {
  const fixture = fakeBrowser();
  let resolve!: (browser: Browser) => void;
  const sessions = new ProjectBrowserSessions(() => new Promise((done) => { resolve = done; }));
  const opened = sessions.create('/project', { name: 'Fixture' });
  const closing = sessions.closeProject('/project');
  resolve(fixture.browser);
  await expect(opened).rejects.toMatchObject({ status: 409 });
  await closing;
  expect(fixture.close).toHaveBeenCalledOnce();
  expect(sessions.list('/project')).toEqual([]);
});

it('keeps tabs and page state through exclusive task-to-owner-to-task control', async () => {
  const fixture = fakeBrowser();
  const sessions = new ProjectBrowserSessions(async () => fixture.browser);
  const open = await sessions.create('/project', { name: 'Fixture' }, 'task-a');
  await expect(sessions.navigate('/project', open.id, 'https://example.invalid', 'task-b')).rejects.toMatchObject({ status: 409 });
  await expect(sessions.act('/project', open.id, { kind: 'tabs' })).resolves.toMatchObject({ tabs: [{ id: open.activeTabId }] });
  let done!: () => void;
  fixture.page.goto.mockImplementationOnce(() => new Promise<void>((resolve) => { done = resolve; }));
  const navigating = sessions.navigate('/project', open.id, 'https://example.invalid', 'task-a');
  await expect(sessions.setController('/project', open.id, null)).rejects.toMatchObject({ status: 409 });
  done();
  await navigating;
  await expect(sessions.setController('/project', open.id, null)).resolves.toMatchObject({ activeTabId: open.activeTabId, controller: null });
  await expect(sessions.navigate('/project', open.id, 'https://example.invalid', 'task-a')).rejects.toMatchObject({ status: 409 });
  await sessions.navigate('/project', open.id, 'https://example.invalid');
  await sessions.setController('/project', open.id, 'task-a');
  await expect(sessions.act('/project', open.id, { kind: 'select-tab', tabId: open.activeTabId! }, 'task-a')).resolves.toMatchObject({
    session: { activeTabId: open.activeTabId, url: 'https://example.invalid', controller: 'task-a' },
  });
  await sessions.dispose();
});
