import { availableParallelism } from 'node:os'
import { defineConfig } from 'vitest/config'

/** `CEZ_TEST_WORKERS=<n>` raises the worker count for a machine that runs nothing else (a held
 *  release, an idle factory); unset or invalid keeps the default of 2. Never above the core count. */
function maxWorkers(env: NodeJS.ProcessEnv = process.env): number {
  const requested = Number(env.CEZ_TEST_WORKERS)
  const workers = Number.isInteger(requested) && requested > 0 ? requested : 2
  return Math.min(workers, availableParallelism())
}

// Package suites, one `npm test`. Each owns its own vitest config — this file only names
// them, so `npm test -w <pkg>` and the whole-repo run execute the identical setup:
//   - packages/cezar     Node ESM (NodeNext, `.js` relative imports)
//   - packages/api-client the Node-free contract package between the two
//   - packages/web        DOM code, resolved exactly as Vite bundles it
//   - packages/desktop    desktop release helpers, without making it an npm workspace
export default defineConfig({
  test: {
    // Git and subprocess fixtures share host resources. Bound concurrency so their
    // liveness checks can meet the existing deadlines on a busy development machine.
    maxWorkers: maxWorkers(),
    // The suites are still being grown; a project that currently matches no file must not
    // fail the validation gate. Root-level only — vitest rejects this inside a project.
    passWithNoTests: true,
    projects: [
      './packages/cezar/vitest.config.ts',
      './packages/api-client/vitest.config.ts',
      './packages/web/vitest.config.ts',
      './packages/desktop/vitest.config.ts',
    ],
  },
})
