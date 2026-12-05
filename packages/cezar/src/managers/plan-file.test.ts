import { describe, expect, it } from 'vitest';
import { parseNoteFile, parsePlanFile, type ParsedPlanFile } from './plan-file.ts';

const SPEC_PLAN = `# Monthly sales report for the client
Status: draft

## Approval
The client said "go ahead" on 2026-12-01.

## Goal and success
The client gets a monthly sales report in their inbox, and the numbers match the ledger.

## Prerequisites
- Ledger vault - verified by reading the entry list
- Mail access - verified with a test message

## Steps
- [ ] build-report: Build the report. Needs: ledger export. Done when: totals match.
- [x] publish: Publish it. Needs: mail access. Done when: the client confirms.

## Final check
A worker drives the result in a browser step by step and saves a screenshot of each step as task files for the manager.

## Decisions
- 2026-12-02: send on the first of the month, by the manager
`;

const plan = (text: string, name = 'crit-search.md') => parsePlanFile(text, name);
const ok = (result: ReturnType<typeof parsePlanFile>): ParsedPlanFile => {
  if ('error' in result) throw new Error(result.error);
  return result;
};
const withStatus = (status: string, extra = '') => SPEC_PLAN.replace('Status: draft', `Status: ${status}${extra}`);

describe('parsePlanFile', () => {
  it("parses the spec's plan shape", () => {
    const parsed = ok(plan(SPEC_PLAN));
    expect(parsed.id).toBe('crit-search');
    expect(parsed.title).toBe('Monthly sales report for the client');
    expect(parsed.status).toBe('draft');
    expect(parsed.approval).toBe('The client said "go ahead" on 2026-12-01.');
    expect(parsed.goal).toContain('monthly sales report');
    expect(parsed.prerequisites).toEqual([
      'Ledger vault - verified by reading the entry list',
      'Mail access - verified with a test message',
    ]);
    expect(parsed.steps.map((s) => s.id)).toEqual(['build-report', 'publish']);
    expect(parsed.steps.map((s) => s.title)).toEqual(['Build the report', 'Publish it']);
    expect(parsed.steps.map((s) => s.checked)).toEqual([false, true]);
    expect(parsed.decisions).toEqual(['2026-12-02: send on the first of the month, by the manager']);
    expect(parsed.finishInFlight).toBe(false);
  });

  it('keeps a step title that has no Needs clause', () => {
    const parsed = ok(plan(SPEC_PLAN.replace(/- \[ \] build-report.*/, '- [ ] build-report: Build the report.')));
    expect(parsed.steps[0]?.title).toBe('Build the report');
  });

  it('rejects a missing or unknown status, naming the line', () => {
    expect(plan(SPEC_PLAN.replace('Status: draft\n', ''))).toEqual({ error: expect.stringContaining('Status') });
    const unknown = plan(withStatus('paused'));
    expect(unknown).toEqual({ error: expect.stringMatching(/line 2.*paused/) });
  });

  it('rejects duplicate or dotted step IDs', () => {
    const dup = plan(SPEC_PLAN.replace('- [x] publish:', '- [x] build-report:'));
    expect(dup).toEqual({ error: expect.stringMatching(/line 16.*duplicate.*build-report/i) });
    const dotted = plan(SPEC_PLAN.replace('- [x] publish:', '- [x] pub.lish:'));
    expect(dotted).toEqual({ error: expect.stringMatching(/line 16.*pub\.lish/) });
  });

  it('rejects an empty goal or title', () => {
    expect(plan(SPEC_PLAN.replace(/The client gets a monthly.*\n/, ''))).toEqual({ error: expect.stringMatching(/goal/i) });
    expect(plan(SPEC_PLAN.replace('# Monthly sales report for the client', '# '))).toEqual({ error: expect.stringMatching(/title/i) });
    expect(plan(SPEC_PLAN.replace('# Monthly sales report for the client\n', ''))).toEqual({ error: expect.stringMatching(/title/i) });
  });

  it('rejects a plan with no steps or a step without a title', () => {
    expect(plan(SPEC_PLAN.replace(/- \[.\] .*\n/g, ''))).toEqual({ error: expect.stringMatching(/step/i) });
    expect(plan(SPEC_PLAN.replace('- [x] publish: Publish it.', '- [x] publish:'))).toEqual({ error: expect.stringMatching(/line 16.*title/i) });
  });

  it('reads withdrawal finishing', () => {
    expect(ok(plan(withStatus('withdrawn', '\nFinish running work: yes'))).finishInFlight).toBe(true);
    expect(ok(plan(withStatus('withdrawn', '\nFinish running work: no'))).finishInFlight).toBe(false);
    expect(ok(plan(withStatus('withdrawn'))).finishInFlight).toBe(false);
    expect(ok(plan(withStatus('approved', '\nFinish running work: yes'))).finishInFlight).toBe(false);
  });

  it('caps the title and goal at the records schema lengths', () => {
    const long = 'x'.repeat(13_000);
    const parsed = ok(plan(
      SPEC_PLAN.replace('# Monthly sales report for the client', `# ${long}`)
        .replace(/The client gets a monthly.*\n/, `${long}\n`)
        .replace('Build the report.', long),
    ));
    expect(parsed.title).toHaveLength(300);
    expect(parsed.goal).toHaveLength(12_000);
    expect(parsed.steps[0]?.title).toHaveLength(300);
  });

  it('takes the ID from the file name', () => {
    expect(ok(plan(SPEC_PLAN, 'a-1.md')).id).toBe('a-1');
    expect(plan(SPEC_PLAN, 'Crit Search.md')).toEqual({ error: expect.stringContaining('Crit Search') });
    expect(plan(SPEC_PLAN, 'crit-search.txt')).toEqual({ error: expect.stringContaining('crit-search.txt') });
    expect(plan(SPEC_PLAN, `${'a'.repeat(81)}.md`)).toHaveProperty('error');
  });

  it('reads CRLF files', () => {
    expect(ok(plan(SPEC_PLAN.replace(/\n/g, '\r\n'))).steps.map((s) => s.id)).toEqual(['build-report', 'publish']);
  });
});

describe('parseNoteFile', () => {
  it('parses a note', () => {
    const parsed = parseNoteFile('# Report slips a day\n\nThe vault was locked, so the report ships Tuesday.\n\nPlan: crit-search\n', 'report-slips.md');
    expect(parsed).toEqual({
      id: 'report-slips',
      title: 'Report slips a day',
      body: 'The vault was locked, so the report ships Tuesday.',
      planId: 'crit-search',
    });
  });

  it('leaves planId off when there is no Plan line', () => {
    const parsed = parseNoteFile('# T\nBody.\n', 'n1.md');
    expect(parsed).toEqual({ id: 'n1', title: 'T', body: 'Body.' });
  });

  it('rejects an empty title, body, or a bad plan ID or file name', () => {
    expect(parseNoteFile('Body only.\n', 'n1.md')).toEqual({ error: expect.stringMatching(/title/i) });
    expect(parseNoteFile('# T\n', 'n1.md')).toEqual({ error: expect.stringMatching(/body/i) });
    expect(parseNoteFile('# T\nBody.\nPlan: Not An Id\n', 'n1.md')).toEqual({ error: expect.stringMatching(/line 3/) });
    expect(parseNoteFile('# T\nBody.\n', 'N 1.md')).toHaveProperty('error');
  });
});
