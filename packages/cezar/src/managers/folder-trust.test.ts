import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { showsFolderTrustPrompt, trustClaudeFolder, trustCodexFolder, watchFolderTrust } from './folder-trust.js';

describe('showsFolderTrustPrompt', () => {
  it("sees Claude's prompt through colours and cursor moves", () => {
    expect(showsFolderTrustPrompt('\x1b[1mQuick safety check\x1b[0m\r\n  Yes,\x1b[1CI\x1b[1Ctrust\x1b[1Cthis\x1b[1Cfolder')).toBe(true);
  });

  it("sees Claude 2.1's prompt drawn with column moves", () => {
    expect(showsFolderTrustPrompt('\x1b[4GYes,\x1b[9GI\x1b[11Gtrust\x1b[17Gthis\x1b[22Gfolder\r\r\n')).toBe(true);
  });

  it("sees Codex's prompt", () => {
    expect(showsFolderTrustPrompt('Do you trust the files in this folder?')).toBe(true);
  });

  it('ignores ordinary output', () => {
    expect(showsFolderTrustPrompt('Claude Code v2.1.346\r\n> Try "fix lint errors"')).toBe(false);
  });
});

describe('watchFolderTrust', () => {
  function fakeSessions() {
    let buffer = '';
    let exitCode: number | null = null;
    const listeners = new Set<() => void>();
    return {
      sessions: {
        read: (_id: string, cursor: number) => ({ data: buffer.slice(cursor), cursor: buffer.length, exitCode }),
        subscribe: (_id: string, listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener); },
      },
      write(text: string) { buffer += text; for (const listener of [...listeners]) listener(); },
      exit() { exitCode = 0; for (const listener of [...listeners]) listener(); },
      listeners,
    };
  }

  it('calls back once when the prompt arrives across chunks, then stops listening', () => {
    const fake = fakeSessions();
    let calls = 0;
    watchFolderTrust(fake.sessions, 'pty', () => calls++);
    fake.write('Yes, I trust ');
    fake.write('this folder');
    fake.write('Yes, I trust this folder');
    expect(calls).toBe(1);
    expect(fake.listeners.size).toBe(0);
  });

  it('stops without calling back when the terminal exits first', () => {
    const fake = fakeSessions();
    let calls = 0;
    watchFolderTrust(fake.sessions, 'pty', () => calls++);
    fake.write('Claude Code ready');
    fake.exit();
    expect(calls).toBe(0);
    expect(fake.listeners.size).toBe(0);
  });
});

describe('trustClaudeFolder', () => {
  const dir = () => mkdtempSync(join(tmpdir(), 'cez-trust-'));

  it('marks the folder trusted and keeps everything else', () => {
    const file = join(dir(), '.claude.json');
    writeFileSync(file, JSON.stringify({ oauthAccount: { email: 'x' }, projects: { '/a': { allowedTools: ['Bash'] }, '/other': { hasTrustDialogAccepted: false } } }));
    expect(trustClaudeFolder(file, '/a')).toBe(true);
    const state = JSON.parse(readFileSync(file, 'utf8'));
    expect(state.oauthAccount).toEqual({ email: 'x' });
    expect(state.projects['/a']).toEqual({ allowedTools: ['Bash'], hasTrustDialogAccepted: true });
    expect(state.projects['/other']).toEqual({ hasTrustDialogAccepted: false });
    expect(trustClaudeFolder(file, '/a')).toBe(false);
  });

  it('adds the projects map when there is none, and skips a missing file', () => {
    const base = dir();
    const file = join(base, '.claude.json');
    writeFileSync(file, '{}');
    expect(trustClaudeFolder(file, '/new')).toBe(true);
    expect(JSON.parse(readFileSync(file, 'utf8')).projects).toEqual({ '/new': { hasTrustDialogAccepted: true } });
    expect(trustClaudeFolder(join(base, 'missing.json'), '/new')).toBe(false);
  });
});

describe('trustCodexFolder', () => {
  it('appends a trusted table and keeps the file text', () => {
    const home = mkdtempSync(join(tmpdir(), 'cez-codex-'));
    writeFileSync(join(home, 'config.toml'), '# mine\nmodel = "gpt-5"');
    expect(trustCodexFolder(home, '/home/u/my.project')).toBe(true);
    expect(readFileSync(join(home, 'config.toml'), 'utf8')).toBe('# mine\nmodel = "gpt-5"\n\n[projects."/home/u/my.project"]\ntrust_level = "trusted"\n');
    expect(trustCodexFolder(home, '/home/u/my.project')).toBe(false);
  });

  it("leaves a folder the owner already set, even as untrusted", () => {
    const home = mkdtempSync(join(tmpdir(), 'cez-codex-'));
    const text = '[projects."/p"]\ntrust_level = "untrusted"\n';
    writeFileSync(join(home, 'config.toml'), text);
    expect(trustCodexFolder(home, '/p')).toBe(false);
    expect(readFileSync(join(home, 'config.toml'), 'utf8')).toBe(text);
  });

  it('creates the file in an existing Codex home', () => {
    const home = mkdtempSync(join(tmpdir(), 'cez-codex-'));
    expect(trustCodexFolder(home, '/p')).toBe(true);
    expect(readFileSync(join(home, 'config.toml'), 'utf8')).toBe('[projects."/p"]\ntrust_level = "trusted"\n');
  });
});
