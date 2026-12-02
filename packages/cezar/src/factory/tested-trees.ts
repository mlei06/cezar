/**
 * Git trees that passed a validation command, so `scripts/harness-release.mjs` can skip re-running
 * that command on a release whose commit has the same tree (a squash merge of an up-to-date PR).
 *
 * File: `~/.cezar/factory/tested-trees.json` = `{ "entries": [{ tree, command, node, at }] }`, newest
 * last, at most `TESTED_TREES_LIMIT` entries. `harness-release.mjs` reads the same shape directly
 * (it decides before anything is built), so keep the two in step.
 *
 * Written only by cezar itself, after an implement-workflow check passed in a task worktree that was
 * clean at the start of the check. A lost concurrent update only costs a full run at release.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { cezarHomeDir } from '../paths.ts';

export interface TestedTree {
  /** `git rev-parse <commit>^{tree}` of what the command ran against. */
  tree: string;
  /** The validation command exactly as configured, e.g. `npm test`. */
  command: string;
  /** `process.version` of the run: a different Node is a different test environment. */
  node: string;
  at: string;
}

export const TESTED_TREES_LIMIT = 500;
const OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

export function testedTreesPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(cezarHomeDir(env), 'factory', 'tested-trees.json');
}

const valid = (entry: unknown): entry is TestedTree => {
  const e = entry as Partial<TestedTree> | null;
  return !!e && typeof e.tree === 'string' && OBJECT_ID.test(e.tree) && typeof e.command === 'string'
    && typeof e.node === 'string' && typeof e.at === 'string';
};

export function readTestedTrees(path: string = testedTreesPath()): TestedTree[] {
  try {
    const doc = JSON.parse(readFileSync(path, 'utf8')) as { entries?: unknown };
    return Array.isArray(doc.entries) ? doc.entries.filter(valid) : [];
  } catch {
    return [];
  }
}

export function treeTested(tree: string, command: string, node: string = process.version, path?: string): boolean {
  return readTestedTrees(path).some((entry) => entry.tree === tree && entry.command === command && entry.node === node);
}

/** Best effort: a failed write only means the release runs the command itself. */
export function recordTestedTree(
  entry: { tree: string; command: string },
  options: { path?: string; node?: string; now?: Date } = {},
): void {
  if (!OBJECT_ID.test(entry.tree) || !entry.command.trim()) return;
  const path = options.path ?? testedTreesPath();
  const node = options.node ?? process.version;
  try {
    const entries = readTestedTrees(path)
      .filter((existing) => !(existing.tree === entry.tree && existing.command === entry.command && existing.node === node));
    entries.push({ tree: entry.tree, command: entry.command, node, at: (options.now ?? new Date()).toISOString() });
    mkdirSync(dirname(path), { recursive: true });
    const temp = `${path}.${process.pid}.tmp`;
    writeFileSync(temp, `${JSON.stringify({ entries: entries.slice(-TESTED_TREES_LIMIT) }, null, 2)}\n`, { mode: 0o600 });
    renameSync(temp, path);
  } catch {
    // The cache is an optimisation; validation already passed.
  }
}
