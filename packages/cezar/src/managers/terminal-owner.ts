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

const ownerSchema = z.object({
  generation: z.string().uuid(), projectId: z.string(), root: z.string(), socket: z.string(),
  pid: z.number().int().positive(), processBirth: z.string(), startedAt: z.string(),
  threads: z.array(z.string().uuid()), threadId: z.string().uuid().optional(), endedAt: z.string().optional(),
});
export type TerminalOwner = z.infer<typeof ownerSchema>;

// /proc starttime is monotonic within a boot. A reused PID or reboot cannot revive a claim.
function processBirth(pid: number): string | undefined {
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

export function claimTerminalOwner(dir: string, projectId: string, root: string, socket: string, onLost: () => void) {
  const birth = processBirth(process.pid);
  if (!birth) throw new Error('Cannot establish terminal process identity on this host');
  let valid = true;
  const release = takeManagerLease(dir, () => { valid = false; onLost(); });
  const owner: TerminalOwner = {
    generation: randomUUID(), projectId, root, socket, pid: process.pid, processBirth: birth,
    startedAt: new Date().toISOString(), threads: [],
  };
  const persist = () => atomicWriteJsonSync(generationFile(dir, owner.generation), owner);
  try {
    persist();
    atomicWriteJsonSync(join(dir, 'terminal', 'current.json'), owner.generation);
  } catch (error) {
    release();
    throw error;
  }
  return {
    generation: owner.generation,
    /** Only the launcher that holds this connection writes this generation's file. */
    bind(threadId: string | undefined) {
      if (!valid) throw new Error('Terminal ownership expired');
      if (threadId !== undefined) {
        z.string().uuid().parse(threadId);
        if (!owner.threads.includes(threadId)) owner.threads.push(threadId);
      }
      owner.threadId = threadId;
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
  };
}
