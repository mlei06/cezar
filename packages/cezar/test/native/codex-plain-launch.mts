/**
 * Gate probe: can Cezar find and address a `codex` the user typed by hand, with no `--remote` and no wrapper?
 * Plain `codex` (0.172+) starts or joins Codex's managed local daemon, so its thread is visible there.
 *
 * Run from packages/cezar (tmux and a signed-in `codex` on PATH are required):
 *   node --import tsx test/native/codex-plain-launch.mts <scratch-parent-dir>
 *
 * Creates a disposable git repo with today's Cezar `.codex/hooks.json` (pointing at a scratch CEZ_HOME),
 * opens a plain `codex` there in a tmux pty using the owner's normal Codex home, and then, from outside:
 *   1. fresh idle session: thread/loaded/list + thread/read (cwd match) -> thread/queue/add with a caller ID
 *   2. idle again after that turn ended
 *   3. after typing /clear in the TUI (a new thread must be found and addressed)
 * Success = the user item carrying the caller-supplied clientId lands in the thread and is shown in the TUI.
 * A model reply is not required (a usage-limit failure is accepted and reported).
 * ~/.codex/config.toml is restored byte-for-byte afterwards (the folder-trust prompt writes to it).
 * The managed daemon that plain `codex` starts is left running: `codex app-server daemon stop` if it was not before.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { codexDaemonSocket, withCodexTerminal } from '../../src/managers/codex-terminal.ts';

const parent = process.argv[2];
if (!parent) throw new Error('Usage: codex-plain-launch.mts <scratch-parent-dir>');
const root = realpathSync(mkdtempSync(join(parent, 'cezar-codex-plain-')));
const scratchHome = join(root, '..', root.split('/').pop() + '-cez-home');
mkdirSync(scratchHome, { recursive: true });
process.env.CEZ_HOME = scratchHome;
const { terminalHookGroups } = await import('../../src/managers/terminal-hook.ts');

execFileSync('git', ['init', '-q', root]);
execFileSync('git', ['-C', root, 'commit', '-q', '--allow-empty', '-m', 'init']);
mkdirSync(join(root, '.codex'));
// Same shape enrollment writes: each event holds a list of hook groups.
const hooks = Object.fromEntries(Object.entries(terminalHookGroups()).map(([event, group]) => [event, [group]]));
writeFileSync(join(root, '.codex/hooks.json'), JSON.stringify({ hooks }, null, 2));

const config = join(homedir(), '.codex', 'config.toml');
const configBackup = join(scratchHome, 'config.toml.bak');
copyFileSync(config, configBackup);
const tmux = (...args: string[]) => execFileSync('tmux', ['-L', 'cez-plain-probe', ...args], { encoding: 'utf8' });
const screen = () => tmux('capture-pane', '-p', '-J', '-t', 'plain');
const log: string[] = [];
const note = (line: string) => { log.push(line); console.error(line); };

async function waitFor<T>(what: string, check: () => Promise<T | undefined> | T | undefined, ms = 60_000): Promise<T> {
  for (const deadline = Date.now() + ms; ; await delay(500)) {
    const value = await check();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`Timed out: ${what}\n--- screen ---\n${screen()}`);
  }
}

async function deliver(label: string, threadId: string) {
  const clientId = randomUUID();
  const text = `cezar plain-launch probe ${label} ${clientId.slice(0, 8)}: reply OK`;
  const queueId = await withCodexTerminal(t => t.enqueue(threadId, clientId, text));
  note(`${label}: thread/queue/add threadId=${threadId} clientUserMessageId=${clientId} -> queuedSubmission.id=${queueId}`);
  const user = await waitFor(`${label} user item`, async () => {
    const page = await withCodexTerminal(t => t.messages(threadId, null, 'desc'));
    const found = page.messages.filter(m => m.kind === 'user' && m.clientId === clientId);
    assert(found.length <= 1, 'One submitted message appeared twice');
    return found[0];
  });
  assert.equal(user.text, text);
  note(`${label}: thread/turns/list shows userMessage id=${user.id} clientId=${user.clientId} turnId=${user.turnId}`);
  // Wait for the turn to end (completed, or failed on the owner's usage limit) so the TUI is idle again.
  const outcome = await waitFor(`${label} turn end`, async () => {
    const page = await withCodexTerminal(t => t.messages(threadId, null, 'desc'));
    if (page.completedTurns.includes(user.turnId)) {
      const reply = page.messages.find(m => m.turnId === user.turnId && m.kind === 'assistant');
      return `completed${reply ? ` reply=${JSON.stringify(reply.text.slice(0, 80))}` : ''}`;
    }
    const failed = page.failedTurns.find(turn => turn.id === user.turnId);
    if (failed) return `failed usageLimited=${failed.usageLimited} unavailable=${failed.unavailable}`;
    return undefined;
  }, 180_000);
  const visible = await waitFor(`${label} text in TUI`, () => screen().replace(/\s+/g, ' ').includes(text) || undefined, 10_000);
  note(`${label}: turn ${outcome}; message visible in TUI=${visible}`);
  return { label, threadId, clientId, queueId, userItemId: user.id, turnId: user.turnId, outcome };
}

const evidence: unknown[] = [];
try {
  const socket = await codexDaemonSocket();
  note(`codex app-server daemon version -> socketPath=${socket}`);
  note(execFileSync('codex', ['--version'], { encoding: 'utf8' }).trim());
  tmux('new-session', '-d', '-s', 'plain', '-x', '200', '-y', '50', '-c', root, 'codex');
  // Ordinary first-run prompts in a new folder: folder trust, then project hook review (if shown).
  // The composer can paint before the trust prompt does, so it must stay up for a few seconds.
  let composerSince = 0;
  await waitFor('composer', async () => {
    const s = screen();
    const hooks = /Hooks need review/.test(s) && /Trust all and continue/.test(s);
    if (/Trust this folder/.test(s) || hooks) {
      note(`first-run prompt, choosing "${hooks ? 'Trust all and continue' : 'Trust and continue'}":\n` + s.replace(/\n\s*\n/g, '\n').trim());
      await delay(1000);
      if (hooks) tmux('send-keys', '-t', 'plain', 'Down');
      tmux('send-keys', '-t', 'plain', 'Enter');
      await delay(2000);
      return undefined;
    }
    if (!/\? for shortcuts/.test(s)) { composerSince = 0; return undefined; }
    composerSince ||= Date.now();
    return Date.now() - composerSince > 4000 ? true : undefined;
  });
  const findSessions = () => withCodexTerminal(t => t.projectSessions(root));
  const [first] = await waitFor('thread in daemon', async () => {
    const ids = await findSessions();
    return ids.length === 1 ? ids : undefined;
  });
  note(`thread/loaded/list + thread/read(includeTurns:false): cwd=${root} originator=codex-tui -> threadId=${first}`);
  evidence.push(await deliver('fresh', first!));
  evidence.push(await deliver('idle', first!));
  // Type /clear like a user: wait for its command popup before pressing Enter.
  await waitFor('/clear popup', async () => {
    if (/clear the terminal and start a new chat/.test(screen())) return true;
    // The usage limit opens a "Switch to <model>?" picker; keep the current model (Esc) like a user would.
    if (/Approaching rate limits/.test(screen())) { note('dismissing the rate-limit model picker (Esc)'); tmux('send-keys', '-t', 'plain', 'Escape'); await delay(800); }
    tmux('send-keys', '-t', 'plain', 'C-u');
    tmux('send-keys', '-t', 'plain', '-l', '/clear');
    await delay(1500);
    return /clear the terminal and start a new chat/.test(screen()) || undefined;
  });
  tmux('send-keys', '-t', 'plain', 'Enter');
  const cleared = await waitFor('new thread after /clear', async () => {
    const ids = (await findSessions()).filter(id => id !== first);
    return ids.length === 1 ? ids[0] : undefined;
  });
  note(`after /clear: new threadId=${cleared} (old ${first} still loaded=${(await findSessions()).includes(first!)})`);
  evidence.push(await deliver('after-clear', cleared!));
  console.log(JSON.stringify({ verdict: 'PASS', root, evidence }, null, 2));
} finally {
  writeFileSync(join(scratchHome, 'probe.log'), log.join('\n') + '\n--- final screen ---\n' + (() => { try { return screen(); } catch { return ''; } })());
  try { tmux('kill-server'); } catch { /* already gone */ }
  copyFileSync(configBackup, config);
  assert(readFileSync(config).equals(readFileSync(configBackup)), '~/.codex/config.toml was not restored');
}
