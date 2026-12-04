import { readdir } from 'node:fs/promises';
import { isLoopbackHostHeader } from '../server/capabilities.ts';

export function localOrigin(value: string | undefined): string | undefined {
  try {
    const url = new URL(value ?? '');
    if (!['http:', 'https:'].includes(url.protocol) || !isLoopbackHostHeader(url.host)
      || url.username || url.password || url.pathname !== '/' || url.search || url.hash) return;
    return url.origin;
  } catch {
    return undefined;
  }
}

export async function localCockpitRuntimes(env: NodeJS.ProcessEnv, selectedSlot?: string) {
  const { cockpitRuntimeRoot, inspectCockpitRuntime } = await import('../runtime/cockpit-runtime.ts');
  const slots = selectedSlot ? [selectedSlot] : await readdir(cockpitRuntimeRoot(env)).catch(() => []);
  const probes = await Promise.all(slots.map(slot => inspectCockpitRuntime(slot, { env }).catch(() => undefined)));
  return probes.flatMap(probe => {
    if (probe?.kind !== 'verified') return [];
    const origin = localOrigin(probe.runtime.origin);
    return origin ? [{ origin, runtimeId: probe.runtime.runtimeId, pid: probe.runtime.owner.pid }] : [];
  });
}

export async function findHostedManagerTerminal(id: string, peers: Awaited<ReturnType<typeof localCockpitRuntimes>>) {
  const { z } = await import('zod');
  const results = await Promise.all(peers.map(async peer => {
    try {
      const url = new URL(`/api/v1/workspace/managers/${encodeURIComponent(id)}/native-terminal`, peer.origin);
      const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(1500) });
      if (!response.ok) return;
      const state = z.object({ runtimeId: z.literal(peer.runtimeId), projectSessionId: z.string().min(1) }).safeParse(await response.json());
      if (state.success) return { origin: peer.origin, sessionId: state.data.projectSessionId };
    } catch { /* A cockpit that closed during discovery cannot host this viewer. */ }
  }));
  const hosts = results.filter(peer => peer !== undefined);
  return hosts.length === 1 ? hosts[0] : undefined;
}

export async function localCockpitOrigin(env: NodeJS.ProcessEnv, managerToJoin?: string): Promise<string | undefined> {
  if (env.CEZ_API_URL) return localOrigin(env.CEZ_API_URL);
  const slot = env.CEZ_INSTANCE_ID && (await import('../runtime/cockpit-runtime.ts')).instanceCockpitSlot(env.CEZ_INSTANCE_ID);
  const runtimes = await localCockpitRuntimes(env, slot);
  const origins = new Set(runtimes.map(entry => entry.origin));
  if (origins.size === 1) return [...origins][0];
  if (origins.size > 1 && managerToJoin) return (await findHostedManagerTerminal(managerToJoin, runtimes))?.origin;
}
