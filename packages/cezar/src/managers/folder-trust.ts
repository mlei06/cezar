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
