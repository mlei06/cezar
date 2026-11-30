import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { IMPROVEMENT_CHECK } from '../improvement/workflow.ts';
import { FOCUSED_TESTS_COMMAND, implementWorkflow, improveFactoryWorkflow, RECORD_TESTS_PROMPT } from './templates.ts';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function runFocused(record?: string) {
  const dir = mkdtempSync(join(tmpdir(), 'cez-focused-'));
  dirs.push(dir);
  const file = join(dir, 'tests.sh');
  if (record !== undefined) writeFileSync(file, record);
  return spawnSync('bash', ['-c', FOCUSED_TESTS_COMMAND], { env: { ...process.env, CEZ_TEST_COMMAND_FILE: file }, encoding: 'utf8' });
}

describe('implement workflow: related tests before the full validation list', () => {
  it('gates the full list behind the related tests, and every fix round re-enters there', () => {
    const graph = implementWorkflow(['npm run typecheck', 'npm test']).graph!;
    expect(graph.nodes.map((node) => node.id)).toEqual(['start', 'work', 'focused', 'check-1', 'check-2', 'pr', 'done', 'retry', 'stopped', 'fix']);
    expect(graph.edges).toEqual(expect.arrayContaining([
      { from: 'work.done', to: 'focused' },
      { from: 'focused.pass', to: 'check-1' },
      { from: 'focused.fail', to: 'retry' },
      { from: 'check-2.pass', to: 'pr' },
      { from: 'fix.done', to: 'focused' },
    ]));
    const work = graph.nodes.find((node) => node.id === 'work');
    expect(work && 'prompt' in work ? work.prompt : '').toContain(RECORD_TESTS_PROMPT);
    const fix = graph.nodes.find((node) => node.id === 'fix');
    expect(fix && 'prompt' in fix ? fix.prompt : '').toContain('{{nodes.focused.output}}');
  });

  it('adds no related-tests gate when the project has no validation list', () => {
    const graph = implementWorkflow([]).graph!;
    expect(graph.nodes.map((node) => node.id)).toEqual(['start', 'work', 'pr', 'done']);
    expect(graph.edges).toContainEqual({ from: 'work.done', to: 'pr' });
  });

  it('runs no agent-recorded command in an improvement: its scope check comes first', () => {
    const graph = improveFactoryWorkflow(['npm test']).graph!;
    expect(graph.nodes.map((node) => node.id)).not.toContain('focused');
    expect(graph.edges).toEqual(expect.arrayContaining([
      { from: 'work.done', to: IMPROVEMENT_CHECK },
      { from: 'fix.done', to: IMPROVEMENT_CHECK },
    ]));
    const work = graph.nodes.find((node) => node.id === 'work');
    expect(work && 'prompt' in work ? work.prompt : '').not.toContain(RECORD_TESTS_PROMPT);
  });

  it('passes with a note when nothing is recorded, so the full list decides', () => {
    for (const record of [undefined, '', '# only a comment\n\n']) {
      const result = runFocused(record);
      expect(result.status).toBe(0);
      expect(result.stdout).toContain('the full validation runs next');
    }
  });

  it('runs the recorded command and fails when any line fails', () => {
    expect(runFocused('echo related ok\n').stdout).toContain('related ok');
    expect(runFocused('true\n').status).toBe(0);
    expect(runFocused('true\nexit 3\n').status).not.toBe(0);
    expect(runFocused('false | cat\n').status).not.toBe(0);
  });
});
