import { randomUUID } from 'node:crypto';
import type { Browser, Page } from 'playwright-core';
import type { ProjectBrowserAction, ProjectBrowserSession } from '@open-mercato/cezar-contract';

const IDLE_MS = 30 * 60_000;
const NAVIGATION_TIMEOUT_MS = 15_000;
const MAX_PROJECT_SESSIONS = 4;
const MAX_WORKSPACE_SESSIONS = 8;

async function launchChromium(): Promise<Browser> {
  const { chromium } = await import('playwright-core');
  const env = Object.fromEntries(
    ['PATH', 'HOME', 'TMPDIR', 'TMP', 'TEMP', 'SystemRoot', 'WINDIR', 'USERPROFILE', 'LOCALAPPDATA', 'LD_LIBRARY_PATH']
      .flatMap((key) => process.env[key] === undefined ? [] : [[key, process.env[key]]]),
  );
  return chromium.launch({ chromiumSandbox: true, timeout: NAVIGATION_TIMEOUT_MS, env });
}

interface LiveBrowser {
  browser: Browser;
  page: Page;
}

interface Entry {
  id: string;
  name: string;
  projectRoot: string;
  startedAt: string;
  launching: Promise<LiveBrowser>;
  live?: LiveBrowser;
  idle?: ReturnType<typeof setTimeout>;
}

export class BrowserSessionError extends Error {
  constructor(message: string, readonly status: 404 | 409 | 503) {
    super(message);
  }
}

export class ProjectBrowserSessions {
  private readonly entries = new Map<string, Entry>();
  private disposed = false;

  constructor(private readonly launch: () => Promise<Browser> = launchChromium) {}

  list(projectRoot: string): ProjectBrowserSession[] {
    return [...this.entries.values()].flatMap((entry) =>
      entry.projectRoot === projectRoot && entry.live ? [this.summary(entry, entry.live)] : []);
  }

  async create(projectRoot: string, input: { name: string; url?: string }): Promise<ProjectBrowserSession> {
    if (this.disposed) throw new BrowserSessionError('Browser sessions are shutting down.', 503);
    if (this.entries.size >= MAX_WORKSPACE_SESSIONS ||
      [...this.entries.values()].filter((entry) => entry.projectRoot === projectRoot).length >= MAX_PROJECT_SESSIONS) {
      throw new BrowserSessionError('Browser session limit reached. Close a session and retry.', 409);
    }
    const id = randomUUID();
    const launching = this.open(input.url);
    const entry: Entry = { id, name: input.name, projectRoot, startedAt: new Date().toISOString(), launching };
    this.entries.set(id, entry);
    let live: LiveBrowser;
    try {
      live = await launching;
    } catch (error) {
      this.entries.delete(id);
      throw error;
    }
    if (this.entries.get(id) !== entry) throw new BrowserSessionError('The browser session was closed.', 409);
    entry.live = live;
    live.browser.once('disconnected', () => this.forget(entry));
    if (!live.browser.isConnected()) {
      this.forget(entry);
      throw new BrowserSessionError('The browser disconnected during launch.', 503);
    }
    this.touch(entry);
    return this.summary(entry, live);
  }

  async navigate(projectRoot: string, id: string, url: string): Promise<ProjectBrowserSession> {
    const entry = this.find(projectRoot, id);
    const live = await entry.launching;
    this.touch(entry);
    await this.goto(live.page, url);
    return this.summary(entry, live);
  }

  async act(projectRoot: string, id: string, action: ProjectBrowserAction) {
    const entry = this.find(projectRoot, id);
    const live = await entry.launching;
    this.touch(entry);
    try {
      if (action.kind === 'inspect') {
        const text = await live.page.locator('body').innerText({ timeout: NAVIGATION_TIMEOUT_MS });
        return { session: this.summary(entry, live), text: text.slice(0, 16_000) };
      }
      const target = live.page.locator(action.selector);
      if (action.kind === 'click') await target.click({ timeout: NAVIGATION_TIMEOUT_MS });
      else await target.fill(action.text, { timeout: NAVIGATION_TIMEOUT_MS });
      return { session: this.summary(entry, live) };
    } catch {
      throw new BrowserSessionError('The browser action could not complete on this tab.', 409);
    }
  }

  async screenshot(projectRoot: string, id: string): Promise<Uint8Array<ArrayBuffer>> {
    const entry = this.find(projectRoot, id);
    const live = await entry.launching;
    this.touch(entry);
    try {
      return Uint8Array.from(await live.page.screenshot({ timeout: NAVIGATION_TIMEOUT_MS }));
    } catch {
      throw new BrowserSessionError('Could not capture the browser tab.', 409);
    }
  }

  async close(projectRoot: string, id: string): Promise<void> {
    await this.stop(this.find(projectRoot, id));
  }

  async closeProject(projectRoot: string): Promise<void> {
    await Promise.all([...this.entries.values()].filter((entry) => entry.projectRoot === projectRoot).map((entry) => this.stop(entry)));
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    await Promise.all([...this.entries.values()].map((entry) => this.stop(entry)));
  }

  private find(projectRoot: string, id: string): Entry {
    const entry = this.entries.get(id);
    if (!entry || entry.projectRoot !== projectRoot) throw new BrowserSessionError('Browser session not found.', 404);
    return entry;
  }

  private summary(entry: Entry, live: LiveBrowser): ProjectBrowserSession {
    return { id: entry.id, name: entry.name, startedAt: entry.startedAt, url: live.page.url() };
  }

  private async open(url: string | undefined): Promise<LiveBrowser> {
    let browser: Browser;
    try {
      browser = await this.launch();
    } catch {
      throw new BrowserSessionError('Chromium could not start. Check Playwright installation and Chromium sandbox support on the host.', 503);
    }
    try {
      const context = await browser.newContext({ acceptDownloads: false });
      const page = await context.newPage();
      if (url) await this.goto(page, url);
      return { browser, page };
    } catch (error) {
      await browser.close().catch(() => {});
      if (error instanceof BrowserSessionError) throw error;
      throw new BrowserSessionError('Could not open a browser tab.', 503);
    }
  }

  private async goto(page: Page, url: string): Promise<void> {
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: NAVIGATION_TIMEOUT_MS });
    } catch {
      throw new BrowserSessionError('Could not navigate to that URL from the cockpit host.', 409);
    }
  }

  private touch(entry: Entry): void {
    clearTimeout(entry.idle);
    entry.idle = setTimeout(() => { void this.stop(entry); }, IDLE_MS);
    entry.idle.unref();
  }

  private forget(entry: Entry): void {
    clearTimeout(entry.idle);
    if (this.entries.get(entry.id) === entry) this.entries.delete(entry.id);
  }

  private async stop(entry: Entry): Promise<void> {
    this.forget(entry);
    await entry.launching.then(({ browser }) => browser.close()).catch(() => {});
  }
}
