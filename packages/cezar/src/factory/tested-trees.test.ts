import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { readTestedTrees, recordTestedTree, TESTED_TREES_LIMIT, treeTested } from './tested-trees.ts';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const file = () => { const dir = mkdtempSync(join(tmpdir(), 'cez-trees-')); dirs.push(dir); return join(dir, 'factory', 'tested-trees.json'); };
const tree = (n: number) => n.toString(16).padStart(40, '0');

describe('tested trees', () => {
  it('records a pass per tree, command and Node, without duplicates', () => {
    const path = file();
    recordTestedTree({ tree: tree(1), command: 'npm test' }, { path, node: 'v24' });
    recordTestedTree({ tree: tree(1), command: 'npm test' }, { path, node: 'v24' });
    recordTestedTree({ tree: tree(1), command: 'npm run typecheck' }, { path, node: 'v24' });
    expect(readTestedTrees(path)).toHaveLength(2);
    expect(treeTested(tree(1), 'npm test', 'v24', path)).toBe(true);
    expect(treeTested(tree(1), 'npm test', 'v22', path)).toBe(false);
    expect(treeTested(tree(2), 'npm test', 'v24', path)).toBe(false);
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it('keeps only the newest entries', () => {
    const path = file();
    for (let n = 0; n < TESTED_TREES_LIMIT + 5; n++) recordTestedTree({ tree: tree(n), command: 'npm test' }, { path, node: 'v24' });
    const entries = readTestedTrees(path);
    expect(entries).toHaveLength(TESTED_TREES_LIMIT);
    expect(entries[0]!.tree).toBe(tree(5));
  });

  it('ignores a malformed file and malformed entries, and refuses a non-object-id tree', () => {
    const path = file();
    recordTestedTree({ tree: 'HEAD', command: 'npm test' }, { path });
    expect(readTestedTrees(path)).toEqual([]);
    recordTestedTree({ tree: tree(1), command: 'npm test' }, { path, node: 'v24' });
    writeFileSync(path, JSON.stringify({ entries: [{ tree: 'nope', command: 'npm test', node: 'v24', at: '' }, ...JSON.parse(readFileSync(path, 'utf8')).entries] }));
    expect(readTestedTrees(path)).toHaveLength(1);
    writeFileSync(path, '{');
    expect(readTestedTrees(path)).toEqual([]);
  });
});
