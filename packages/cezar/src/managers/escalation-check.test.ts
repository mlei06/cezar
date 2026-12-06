// Cases adapted from Firstmate tests/fm-turnend-guard.test.sh (commit 23e5584714e6765cc223a1740d385d0e85f8ad8e, MIT).
import { mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ESCALATION_MESSAGE, questionCheck, turnEndCheck, waitsOnClient } from './escalation-check.ts';
import { modeLine, readPlanMode } from './plan-mode.ts';

const managerId = 'shop-manager';
let root: string;
let dataDir: string;
let stateDir: string;

const writePlan = (id: string, status: string) => {
  mkdirSync(join(dataDir, 'plans'), { recursive: true });
  writeFileSync(
    join(dataDir, 'plans', `${id}.md`),
    `# Weekly sales report\nStatus: ${status}\n\n## Approval\nClient said go.\n\n## Goal and success\nThe client gets a weekly report.\n\n## Steps\n- [ ] build: Build the report. Done when: it renders.\n`,
  );
};
const input = (turnKey: string) => ({ dataDir, managerId, stateDir, turnKey });
const deliveringReason = () => `${modeLine(readPlanMode(dataDir, managerId))}\n\n${ESCALATION_MESSAGE}`;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'cezar-escalation-'));
  dataDir = join(root, '.ai', 'cezar');
  stateDir = join(root, 'state');
  mkdirSync(dataDir, { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('questionCheck', () => {
  it('planning allows questions', () => {
    expect(questionCheck(input('turn-1'))).toEqual({ allow: true });
    writePlan('weekly-report', 'draft');
    expect(questionCheck(input('turn-1'))).toEqual({ allow: true });
  });

  it("delivery denies the first question with the owner's message, then allows the repeat", () => {
    writePlan('weekly-report', 'approved');
    const first = questionCheck(input('turn-1'));
    expect(first).toEqual({ allow: false, reason: deliveringReason() });
    expect((first as { reason: string }).reason).toContain('Plans `weekly-report` are approved.');
    expect((first as { reason: string }).reason).toContain('load `escalate-to-client`.');
    expect(questionCheck(input('turn-1'))).toEqual({ allow: true });
    expect(questionCheck(input('turn-1'))).toEqual({ allow: true });
  });

  it('a new turn gets one more push back', () => {
    writePlan('weekly-report', 'approved');
    expect(questionCheck(input('turn-1')).allow).toBe(false);
    expect(questionCheck(input('turn-1')).allow).toBe(true);
    expect(questionCheck(input('turn-2')).allow).toBe(false);
    expect(questionCheck(input('turn-2')).allow).toBe(true);
    expect(questionCheck(input('turn-1')).allow).toBe(true);
  });

  it('keys the state file by the sha256 of the turn key', () => {
    writePlan('weekly-report', 'approved');
    questionCheck(input('turn-1'));
    const files = readdirSync(stateDir);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/^escalation-[0-9a-f]{64}\.json$/);
  });
});

describe('turnEndCheck', () => {
  const waiting = 'Should I proceed?';

  it('pushes back once, allows the second stop, and allows when continued', () => {
    writePlan('weekly-report', 'approved');
    expect(turnEndCheck({ ...input('turn-1'), lastMessage: waiting })).toEqual({ allow: false, reason: deliveringReason() });
    expect(turnEndCheck({ ...input('turn-1'), lastMessage: waiting })).toEqual({ allow: true });
    expect(turnEndCheck({ ...input('turn-2'), lastMessage: waiting, continued: true })).toEqual({ allow: true });
    // A continued stop does not spend the budget of its turn.
    expect(turnEndCheck({ ...input('turn-2'), lastMessage: waiting }).allow).toBe(false);
  });

  it('a later turn can be blocked again', () => {
    writePlan('weekly-report', 'approved');
    expect(turnEndCheck({ ...input('turn-1'), lastMessage: waiting }).allow).toBe(false);
    expect(turnEndCheck({ ...input('turn-2'), lastMessage: waiting }).allow).toBe(false);
  });

  it('planning allows a waiting message', () => {
    expect(turnEndCheck({ ...input('turn-1'), lastMessage: waiting })).toEqual({ allow: true });
  });

  it('a final report that waits on nothing passes without spending the budget', () => {
    writePlan('weekly-report', 'approved');
    expect(turnEndCheck({ ...input('turn-1'), lastMessage: 'Deployed and verified at 14:02.' })).toEqual({ allow: true });
    expect(turnEndCheck({ ...input('turn-1'), lastMessage: undefined })).toEqual({ allow: true });
    expect(turnEndCheck({ ...input('turn-1'), lastMessage: waiting }).allow).toBe(false);
  });

  it('keeps question and turn-end budgets separate', () => {
    writePlan('weekly-report', 'approved');
    expect(questionCheck(input('turn-1')).allow).toBe(false);
    expect(turnEndCheck({ ...input('turn-1'), lastMessage: waiting }).allow).toBe(false);
    expect(questionCheck(input('turn-1')).allow).toBe(true);
    expect(turnEndCheck({ ...input('turn-1'), lastMessage: waiting }).allow).toBe(true);
  });
});

describe('failing open', () => {
  it('one push back per turn even when the same question is reworded', () => {
    writePlan('weekly-report', 'approved');
    expect(questionCheck(input('turn-1')).allow).toBe(false);
    expect(questionCheck(input('turn-1')).allow).toBe(true);
    expect(turnEndCheck({ ...input('turn-1'), lastMessage: 'Which region do you want?' }).allow).toBe(false);
    expect(turnEndCheck({ ...input('turn-1'), lastMessage: 'Tell me the region please. Which one?' }).allow).toBe(true);
  });

  it('a state dir that cannot exist allows', () => {
    writePlan('weekly-report', 'approved');
    const blocker = join(root, 'blocker');
    writeFileSync(blocker, 'a file, not a directory');
    const bad = { ...input('turn-1'), stateDir: join(blocker, 'state') };
    expect(questionCheck(bad)).toEqual({ allow: true });
    expect(turnEndCheck({ ...bad, lastMessage: 'Should I proceed?' })).toEqual({ allow: true });
  });

  it('a missing state dir is created and still pushes back once', () => {
    writePlan('weekly-report', 'approved');
    expect(questionCheck(input('turn-1')).allow).toBe(false);
    expect(questionCheck(input('turn-1')).allow).toBe(true);
  });

  it('a corrupt state record allows', () => {
    writePlan('weekly-report', 'approved');
    expect(questionCheck(input('turn-1')).allow).toBe(false);
    const file = join(stateDir, readdirSync(stateDir)[0]!);
    writeFileSync(file, '{not json');
    expect(questionCheck(input('turn-1'))).toEqual({ allow: true });
    expect(turnEndCheck({ ...input('turn-1'), lastMessage: 'Should I proceed?' })).toEqual({ allow: true });
  });

  it('corrupt records.json and unreadable plan files still decide from what is readable', () => {
    mkdirSync(join(dataDir, 'manager-records'), { recursive: true });
    writeFileSync(join(dataDir, 'manager-records', 'records.json'), '{broken');
    expect(questionCheck(input('turn-1'))).toEqual({ allow: true });
    mkdirSync(join(dataDir, 'plans', 'directory-not-file.md'), { recursive: true });
    expect(questionCheck(input('turn-1'))).toEqual({ allow: true });
    writePlan('weekly-report', 'approved');
    expect(questionCheck(input('turn-1')).allow).toBe(false);
  });

  it('a data dir that does not exist allows', () => {
    expect(questionCheck({ ...input('turn-1'), dataDir: join(root, 'no', 'such', 'dir') })).toEqual({ allow: true });
  });

  it('prunes state files older than a day and leaves other files alone', () => {
    writePlan('weekly-report', 'approved');
    mkdirSync(stateDir, { recursive: true });
    const old = join(stateDir, 'escalation-old.json');
    const fresh = join(stateDir, 'escalation-fresh.json');
    const other = join(stateDir, 'other.json');
    for (const file of [old, fresh, other]) writeFileSync(file, '{}');
    const twoDaysAgo = new Date(Date.now() - 48 * 3600 * 1000);
    utimesSync(old, twoDaysAgo, twoDaysAgo);
    utimesSync(other, twoDaysAgo, twoDaysAgo);
    questionCheck(input('turn-1'));
    const left = readdirSync(stateDir);
    expect(left).not.toContain('escalation-old.json');
    expect(left).toContain('escalation-fresh.json');
    expect(left).toContain('other.json');
  });
});

describe('waitsOnClient', () => {
  it.each([
    ['Should I proceed?', true],
    ['Could you confirm the region before I continue.', true],
    ['Deployed and verified at 14:02.', false],
    ['Which region do you want to deploy to?', true],
    ['Done.\n\nPlease approve the plan so I can start.', true],
    ['I need you to provide the production API key.', true],
    ['Let me know which option you prefer.', true],
    ['Should I proceed?\n\nDeployed and verified at 14:02.', false],
    ['Deployed and verified at 14:02.\n\n  \n', false],
    ['I confirmed the region and chose eu-west-1.', false],
    ['Fixed the `?` operator handling in the parser.', false],
    ['Let me know if you want anything else.', false],
    ['Done. Let me know if you need further changes.', false],
    ['The parser now uses the `?`', false],
    ['Let me know whether to use eu-west-1 or us-east-1.', true],
    // Live Claude run 2026-12-06: the question sat above the options and the last paragraph asked for a reply.
    ['Should I use the offline or online migration for 2.3?\n\n- **Offline:** pauses 2 minutes.\n\nThe plan is approved. Production is still on 2.2. Reply "offline" or "online" and I\'ll run the upgrade and check it.', true],
    ['Reply "yes" and I will deploy.', true],
    ['Backup verified. Tell me which window to use.', true],
    ['Answer with the region and I start.', true],
    ['Tell me if you need anything else.', false],
    ['Take your time.\n\nWhen you\'ve decided, reply "offline" or "online" and I\'ll run it. Offline is my pick: a pause of about 2 minutes.', true],
    ['Production stays on 2.2 until you tell me which one.', true],
    ['Nothing runs until you choose a window.', true],
    ['I\'m holding. I\'ll run the 2.3 upgrade as soon as you say "offline" or "online".', true],
    ['Once you\'ve decided, I start the migration.', true],
    ['The backup is ready. I\'m waiting for your choice.', true],
    ['Done. I\'m waiting for the worker to finish the second report.', false],
    ['Deployed. When you have time, the report is in docs/report.md.', false],
    ['The worker will reply when the build finishes.', false],
    ['', false],
    [undefined, false],
  ])('%j -> %s', (text, expected) => {
    expect(waitsOnClient(text)).toBe(expected);
  });
});
