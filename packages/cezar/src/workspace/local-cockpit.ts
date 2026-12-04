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

export async function localCockpitOrigin(env: NodeJS.ProcessEnv): Promise<string | undefined> {
  if (env.CEZ_API_URL) return localOrigin(env.CEZ_API_URL);
  const slot = env.CEZ_INSTANCE_ID && (await import('../runtime/cockpit-runtime.ts')).instanceCockpitSlot(env.CEZ_INSTANCE_ID);
  const runtimes = await localCockpitRuntimes(env, slot);
  const origins = new Set(runtimes.map(entry => entry.origin));
  return origins.size === 1 ? [...origins][0] : undefined;
}
