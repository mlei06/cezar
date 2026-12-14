import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import lockfile from 'proper-lockfile';
import { z } from 'zod';
import { assertCezarHomeWriteIsSandboxed } from '../paths.ts';
import { atomicWriteJsonSync } from '../workspace/config.ts';

export const MANAGER_LEASE_STALE_MS = 30_000;

/** The same lock excludes cockpit turns, a saved-session handoff and a project-root owner. */
export function takeManagerLease(dir: string, onCompromised: () => void): () => void {
  assertCezarHomeWriteIsSandboxed(dir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return lockfile.lockSync(join(dir, 'lease'), {
    realpath: false, stale: MANAGER_LEASE_STALE_MS, update: 10_000, onCompromised,
  });
}

/** Whether a live process holds the manager's lease; a stopped cockpit's goes stale. */
export function managerLeaseHeld(dir: string): boolean {
  try { return lockfile.checkSync(join(dir, 'lease'), { realpath: false, stale: MANAGER_LEASE_STALE_MS }); } catch { return false; }
}

const ownerSchema = z.object({
  generation: z.string().uuid(), projectId: z.string(), root: z.string(), socket: z.string(),
  pid: z.number().int().positive(), processBirth: z.string(), startedAt: z.string(),
  recovery: z.object({ args: z.array(z.string()), policy: z.string().optional(), resume: z.string().uuid().optional() }).optional(),
  activeTurnId: z.string().optional(),
  threads: z.array(z.string().uuid()), threadId: z.string().uuid().optional(), endedAt: z.string().optional(),
  /** A plain `codex` the cockpit adopted: `pid` is its TUI, and the cockpit holds the lease for it. */
  plain: z.literal(true).optional(),
});
export type TerminalOwner = z.infer<typeof ownerSchema>;

// /proc starttime is monotonic within a boot. A reused PID or reboot cannot revive a claim.
export function processBirth(pid: number): string | undefined {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    if (!fields[19] || fields[0] === 'Z') return;
    return `${readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim()}/${fields[19]}`;
  } catch {
    return;
  }
}

function generationFile(dir: string, generation: string): string {
  return join(dir, 'terminal', generation + '.json');
}

export function terminalOwner(dir: string): TerminalOwner | undefined {
  try {
    const current = z.string().uuid().parse(JSON.parse(readFileSync(join(dir, 'terminal', 'current.json'), 'utf8')));
    return ownerSchema.parse(JSON.parse(readFileSync(generationFile(dir, current), 'utf8')));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
}

export function liveTerminalOwner(dir: string): TerminalOwner | undefined {
  const owner = terminalOwner(dir);
  return owner && !owner.endedAt && processBirth(owner.pid) === owner.processBirth ? owner : undefined;
}

/** A session generation recorded on disk whose process ended: messages queued for it reach nobody. */
export function endedTerminalGeneration(dir: string, generation: string): boolean {
  let owner: TerminalOwner;
  try { owner = ownerSchema.parse(JSON.parse(readFileSync(generationFile(dir, generation), 'utf8'))); } catch { return false; }
  return !!owner.endedAt || processBirth(owner.pid) !== owner.processBirth;
}

export { terminalRecoveryArgs } from './terminal-options.ts';

/** A plain session's TUI, which the claiming cockpit stands in for. A re-adoption keeps its generation and threads. */
export type PlainSession = { pid: number; birth: string; generation?: string; threads?: string[] };

export function claimTerminalOwner(dir: string, projectId: string, root: string, socket: string | (() => Promise<string>), onLost: () => void,
  recovery?: TerminalOwner['recovery'], expectedGeneration?: string, plain?: PlainSession) {
  const birth = plain?.birth ?? processBirth(process.pid);
  if (!birth) throw new Error('Cannot establish terminal process identity on this host');
  let valid = true;

  let endpoint: string | undefined;
  const owner: Omit<TerminalOwner, 'socket'> = {
    generation: plain?.generation ?? randomUUID(), projectId, root, pid: plain?.pid ?? process.pid, processBirth: birth,
    startedAt: new Date().toISOString(), threads: [...plain?.threads ?? []], recovery, ...(plain ? { plain: true as const } : {}),
  };
  // Keep the last confirmed owner available for recovery while a new daemon starts.
  const persist = () => {
    if (endpoint) atomicWriteJsonSync(generationFile(dir, owner.generation), { ...owner, socket: endpoint } satisfies TerminalOwner);
  };
  const publish = (path: string) => {
    if (!valid) throw new Error('Terminal ownership expired');
    endpoint = path;
    persist();
    atomicWriteJsonSync(join(dir, 'terminal', 'current.json'), owner.generation);
    return path;
  };
  const release = takeManagerLease(dir, () => {
    valid = false;
    owner.endedAt = new Date().toISOString();
    try { persist(); } finally { onLost(); }
  });
  let ready: Promise<string>;
  try {
    if (expectedGeneration && terminalOwner(dir)?.generation !== expectedGeneration) {
      throw new Error('Another terminal has already taken ownership.');
    }
    ready = typeof socket === 'string' ? Promise.resolve(publish(socket)) : socket().then(publish);
    void ready.catch(() => { if (valid) onLost(); });
  } catch (error) {
    release();
    throw error;
  }
  return {
    generation: owner.generation, ready,
    /** Only the launcher that holds this connection writes this generation's file. */
    bind(threadId: string | undefined, policy?: string) {
      if (!valid) throw new Error('Terminal ownership expired');
      if (threadId !== undefined) {
        z.string().uuid().parse(threadId);
        if (!owner.threads.includes(threadId)) owner.threads.push(threadId);
      }
      if (owner.recovery && threadId) owner.recovery.policy = policy;
      if (owner.threadId !== threadId) delete owner.activeTurnId;
      owner.threadId = threadId;
      persist();
    },
    observeTurn(threadId: string, turnId: string, started: boolean) {
      if (!valid || owner.threadId !== threadId) return;
      if (started) owner.activeTurnId = turnId;
      else if (owner.activeTurnId === turnId) delete owner.activeTurnId;
      else return;
      persist();
    },
    close() {
      if (!valid) return;
      valid = false;
      try {
        owner.endedAt = new Date().toISOString();
        persist();
      } finally {
        release();
      }
    },
    /** A stopping cockpit lets go of a plain session it stood in for; the session stays the manager on disk. */
    detach() {
      if (!valid) return;
      valid = false;
      release();
    },
  };
}
