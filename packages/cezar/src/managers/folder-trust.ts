import { appendFileSync, closeSync, existsSync, fsyncSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { parse as parseToml } from 'smol-toml';

/**
 * A freshly started manager terminal can stop at the agent's own "trust this folder?" prompt (Claude's and Codex's
 * first run in a folder). Nothing reaches the session until someone answers it in the terminal, so the chat says so.
 */

export const FOLDER_TRUST_NOTICE = 'The terminal is asking whether to trust this folder. Open the Terminal tab and answer it so the manager can start.';

// eslint-disable-next-line no-control-regex
const CURSOR_FORWARD = /\x1b\[\d*[CG]/g;
// eslint-disable-next-line no-control-regex
const ESCAPES = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])/g;

/** Whether terminal output shows a folder-trust prompt; escape sequences and cursor moves between words are ignored. */
export function showsFolderTrustPrompt(output: string): boolean {
  const text = output.replace(CURSOR_FORWARD, ' ').replace(ESCAPES, '').replace(/\s+/g, ' ');
  return /\btrust this folder\b|\bdo you trust the (?:files|contents) (?:in|of) this (?:folder|directory)\b/i.test(text);
}

interface TerminalOutput {
  read(id: string, cursor: number): { data: string; cursor: number; exitCode: number | null } | null;
  subscribe(id: string, listener: () => void): () => void;
}

/** Watch a new terminal's opening output, calling `onPrompt` once if it asks to trust the folder. */
export function watchFolderTrust(sessions: TerminalOutput, pty: string, onPrompt: () => void, windowMs = 120_000): () => void {
  let cursor = 0;
  let tail = '';
  let done = false;
  const check = () => {
    if (done) return;
    const read = sessions.read(pty, cursor);
    if (!read) return stop();
    cursor = read.cursor;
    tail = (tail + read.data).slice(-8192);
    if (showsFolderTrustPrompt(tail)) { stop(); onPrompt(); return; }
    if (read.exitCode !== null) stop();
  };
  const release = sessions.subscribe(pty, check);
  const timer = setTimeout(() => stop(), windowMs);
  timer.unref?.();
  function stop() {
    done = true;
    release();
    clearTimeout(timer);
  }
  check();
  return stop;
}

// A test run never touches the real agent configs: it writes only under the temp folder.
function writable(path: string): boolean {
  return !process.env.VITEST || path.startsWith(tmpdir() + sep);
}

/**
 * Mark `root` trusted in Claude's state file (`.claude.json`, from `claudeStateFilePath`), the way answering "Yes, I
 * trust this folder" does, so a manager session Cezar starts there opens without the prompt. Only the one project
 * entry changes; a missing or unreadable file is left alone. Returns whether it wrote.
 */
export function trustClaudeFolder(stateFile: string, root: string): boolean {
  if (!writable(stateFile) || !existsSync(stateFile)) return false;
  const state = JSON.parse(readFileSync(stateFile, 'utf8')) as Record<string, unknown>;
  if (!state || typeof state !== 'object' || Array.isArray(state)) return false;
  const projects = (state.projects && typeof state.projects === 'object' ? state.projects : {}) as Record<string, Record<string, unknown>>;
  if (projects[root]?.hasTrustDialogAccepted === true) return false;
  const next = { ...state, projects: { ...projects, [root]: { ...projects[root], hasTrustDialogAccepted: true } } };
  const tmp = `${stateFile}.cez-${process.pid}.tmp`;
  try {
    const fd = openSync(tmp, 'w', statSync(stateFile).mode & 0o777);
    try { writeFileSync(fd, JSON.stringify(next, null, 2)); fsyncSync(fd); } finally { closeSync(fd); }
    renameSync(tmp, stateFile);
  } catch (error) { rmSync(tmp, { force: true }); throw error; }
  return true;
}

/**
 * Mark `root` trusted in Codex's `config.toml` (`[projects."<root>"] trust_level = "trusted"`). The table is appended
 * as text, so the file's comments and layout stay; a folder the file already names, trusted or not, is left as the
 * owner set it. Returns whether it wrote.
 */
export function trustCodexFolder(codexHome: string, root: string): boolean {
  const file = join(codexHome, 'config.toml');
  if (!writable(file) || !existsSync(codexHome)) return false;
  const text = existsSync(file) ? readFileSync(file, 'utf8') : '';
  const projects = (parseToml(text) as { projects?: Record<string, unknown> }).projects;
  if (projects && Object.hasOwn(projects, root)) return false;
  const lead = text === '' ? '' : text.endsWith('\n') ? '\n' : '\n\n';
  appendFileSync(file, `${lead}[projects.${JSON.stringify(root)}]\ntrust_level = "trusted"\n`, { mode: 0o600 });
  return true;
}
