import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { modeLine, readPlanMode } from './plan-mode.ts';

const managerId = 'shop-manager';
let dataDir: string;

const plan = (status: string) =>
  `# Weekly sales report\nStatus: ${status}\n\n## Approval\nClient said go.\n\n## Goal and success\nThe client gets a weekly report.\n\n## Steps\n- [ ] build: Build the report. Done when: it renders.\n`;
const writePlan = (id: string, text: string) => {
  mkdirSync(join(dataDir, 'plans'), { recursive: true });
  writeFileSync(join(dataDir, 'plans', `${id}.md`), text);
};
const writeRecords = (text: string) => {
  mkdirSync(join(dataDir, 'manager-records'), { recursive: true });
  writeFileSync(join(dataDir, 'manager-records', 'records.json'), text);
};
const jsonPlan = (id: string, status: string, owner = managerId) => ({
  id, managerId: owner, revision: 1, history: [], status, objective: 'Ship it', acceptance: 'It ships',
  prerequisites: [], decisions: [], nextAction: 'Build', steps: [{ id: 'build', title: 'Build', dependsOn: [], taskIds: [], state: 'pending' }],
});

beforeEach(() => {
  dataDir = join(mkdtempSync(join(tmpdir(), 'cezar-plan-mode-')), '.ai', 'cezar');
  mkdirSync(dataDir, { recursive: true });
});
afterEach(() => rmSync(join(dataDir, '..', '..'), { recursive: true, force: true }));

it('no plans means planning', () => {
  const mode = readPlanMode(dataDir, managerId);
  expect(mode).toEqual({ approved: [], jsonOnly: [], problems: [] });
  expect(modeLine(mode)).toBe('No plan is approved. You are planning with the client.');
});

it('approved files and active JSON-only plans mean delivering', () => {
  writePlan('weekly-report', plan('approved'));
  writeRecords(JSON.stringify({ plans: [jsonPlan('legacy-import', 'active'), jsonPlan('blocked-one', 'blocked')], notes: [] }));
  const mode = readPlanMode(dataDir, managerId);
  expect(mode.approved).toEqual(['blocked-one', 'legacy-import', 'weekly-report']);
  expect(mode.jsonOnly).toEqual(['blocked-one', 'legacy-import']);
  expect(modeLine(mode)).toBe(
    'Plans `blocked-one`, `legacy-import`, `weekly-report` are approved. You are delivering them. New work from the client goes through intake.',
  );
});

it('drafts do not count', () => {
  writePlan('weekly-report', plan('draft'));
  writePlan('old-one', plan('done'));
  writePlan('gone', plan('withdrawn'));
  writeRecords(JSON.stringify({ plans: [jsonPlan('theirs', 'active', 'other-manager'), jsonPlan('finished', 'done'), jsonPlan('idea', 'draft')], notes: [] }));
  expect(readPlanMode(dataDir, managerId)).toEqual({ approved: [], jsonOnly: [], problems: [] });
});

it('missing or corrupt records.json reads as no JSON plans', () => {
  expect(readPlanMode(dataDir, managerId).approved).toEqual([]);
  writeRecords('{ not json');
  expect(readPlanMode(dataDir, managerId).approved).toEqual([]);
  writeRecords(JSON.stringify({ plans: 'nope' }));
  writePlan('weekly-report', plan('approved'));
  const mode = readPlanMode(dataDir, managerId);
  expect(mode.approved).toEqual(['weekly-report']);
  expect(mode.jsonOnly).toEqual([]);
  expect(modeLine(mode)).toBe('Plans `weekly-report` are approved. You are delivering them. New work from the client goes through intake.');
});

it('reports a malformed plan file and never throws', () => {
  writePlan('broken', '# Nothing here\n');
  const mode = readPlanMode(dataDir, managerId);
  expect(mode.approved).toEqual([]);
  expect(mode.problems.map((problem) => problem.file)).toEqual(['plans/broken.md']);
});
