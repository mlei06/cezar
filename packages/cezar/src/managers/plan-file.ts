// Parsers for the manager's plan and note markdown files (spec 2026-12-05, sections 4 and 5).
// Pure text in, record fields out; Cezar never writes these files.

export type PlanFileStatus = 'draft' | 'approved' | 'done' | 'withdrawn';
export interface PlanFileStep { id: string; title: string; checked: boolean }
export interface ParsedPlanFile {
  id: string; title: string; status: PlanFileStatus; approval?: string; goal: string;
  prerequisites: string[]; steps: PlanFileStep[]; decisions: string[]; finishInFlight: boolean;
}
export interface ParsedNoteFile { id: string; title: string; body: string; planId?: string }

export const FILE_ID = /^[a-z0-9][a-z0-9-]{0,79}$/;
const STATUSES: readonly string[] = ['draft', 'approved', 'done', 'withdrawn'];
// Same limits as the records schema (packages/contract/src/manager-records.ts), so a parsed file always derives.
const TITLE_MAX = 300;
const TEXT_MAX = 12_000;
const LIST_MAX = 100;

const lines = (text: string): string[] => text.replace(/^﻿/, '').split(/\r?\n/);
const cap = (value: string, max: number): string => value.slice(0, max).trim();

function idFromFileName(fileName: string): { id: string } | { error: string } {
  const base = fileName.split(/[\\/]/).pop() ?? fileName;
  const id = base.endsWith('.md') ? base.slice(0, -3) : undefined;
  return id !== undefined && FILE_ID.test(id)
    ? { id }
    : { error: `${fileName}: the file name must be <id>.md with an id of lowercase letters, digits and hyphens` };
}

// Level-1 title line: `# Title`; `## ` and deeper are not titles.
function titleOf(all: string[]): { title: string; index: number } | undefined {
  const index = all.findIndex((line) => /^#(\s|$)/.test(line));
  return index < 0 ? undefined : { title: (all[index] ?? '').slice(1).trim(), index };
}

function sections(all: string[]): { preamble: string[]; byHeading: Map<string, { line: number; text: string }[]> } {
  const preamble: string[] = [];
  const byHeading = new Map<string, { line: number; text: string }[]>();
  let current: { line: number; text: string }[] | undefined;
  all.forEach((text, index) => {
    const heading = /^##\s+(.*?)\s*$/.exec(text);
    if (heading) {
      current = [];
      byHeading.set((heading[1] ?? '').toLowerCase(), current);
    } else if (current) current.push({ line: index + 1, text });
    else preamble.push(text);
  });
  return { preamble, byHeading };
}

const paragraph = (rows: { text: string }[] | undefined): string =>
  (rows ?? []).map((row) => row.text).join('\n').trim();
const bullets = (rows: { text: string }[] | undefined): string[] =>
  (rows ?? []).flatMap((row) => {
    const match = /^\s*[-*]\s+(.*\S)\s*$/.exec(row.text);
    return match?.[1] ? [cap(match[1], TEXT_MAX)] : [];
  }).slice(0, LIST_MAX);

// The step title ends at the first "Needs:" or "Done when:", minus a trailing period.
function stepTitle(rest: string): string {
  const stop = /(?:^|\s)(?:Needs|Done when):/.exec(rest);
  return (stop ? rest.slice(0, stop.index) : rest).trim().replace(/\.$/, '').trim();
}

export function parsePlanFile(text: string, fileName: string): ParsedPlanFile | { error: string } {
  const named = idFromFileName(fileName);
  if ('error' in named) return named;
  const all = lines(text);
  const heading = titleOf(all);
  if (!heading?.title) return { error: 'the plan needs a "# " title line with a title' };
  const { preamble, byHeading } = sections(all);

  const statusAt = preamble.findIndex((line) => /^status\s*:/i.test(line));
  if (statusAt < 0) return { error: 'the plan has no "Status:" line before its first "## " heading' };
  const status = (preamble[statusAt] ?? '').replace(/^status\s*:/i, '').trim().toLowerCase();
  if (!STATUSES.includes(status)) {
    return { error: `line ${statusAt + 1}: unknown status "${status}" (use draft, approved, done or withdrawn)` };
  }

  const goal = cap(paragraph(byHeading.get('goal and success')), TEXT_MAX);
  if (!goal) return { error: 'the "## Goal and success" section is empty' };

  const steps: PlanFileStep[] = [];
  const seen = new Set<string>();
  for (const { line, text: row } of byHeading.get('steps') ?? []) {
    if (!/^\s*[-*]\s+\[[ xX]\]/.test(row)) continue;
    const match = /^\s*[-*]\s+\[([ xX])\]\s+([^:\s]+)\s*:\s*(.*)$/.exec(row);
    if (!match) return { error: `line ${line}: a step reads "- [ ] <id>: <title>"` };
    const [, mark = ' ', id = '', rest = ''] = match;
    if (!FILE_ID.test(id)) {
      return { error: `line ${line}: step ID "${id}" must be lowercase letters, digits and hyphens, with no "."` };
    }
    if (seen.has(id)) return { error: `line ${line}: duplicate step ID "${id}"` };
    seen.add(id);
    const title = cap(stepTitle(rest), TITLE_MAX);
    if (!title) return { error: `line ${line}: step "${id}" has no title` };
    steps.push({ id, title, checked: mark !== ' ' });
  }
  if (steps.length === 0) return { error: 'the "## Steps" section has no step lines' };
  if (steps.length > LIST_MAX) return { error: `the plan has ${steps.length} steps; the limit is ${LIST_MAX}` };

  const approval = cap(paragraph(byHeading.get('approval')), TEXT_MAX);
  const finishing = preamble.some((line) => /^finish running work\s*:\s*yes\s*$/i.test(line.trim()));
  return {
    id: named.id,
    title: cap(heading.title, TITLE_MAX),
    status: status as PlanFileStatus,
    ...(approval ? { approval } : {}),
    goal,
    prerequisites: bullets(byHeading.get('prerequisites')),
    steps,
    decisions: bullets(byHeading.get('decisions')),
    finishInFlight: status === 'withdrawn' && finishing,
  };
}

export function parseNoteFile(text: string, fileName: string): ParsedNoteFile | { error: string } {
  const named = idFromFileName(fileName);
  if ('error' in named) return named;
  const all = lines(text);
  const heading = titleOf(all);
  if (!heading?.title) return { error: 'the note needs a "# " title line with a title' };
  let planId: string | undefined;
  const body: string[] = [];
  for (const [index, row] of all.entries()) {
    if (index === heading.index) continue;
    const plan = /^plan\s*:\s*(.*?)\s*$/i.exec(row);
    if (!plan) { body.push(row); continue; }
    if (!FILE_ID.test(plan[1] ?? '')) return { error: `line ${index + 1}: "${plan[1]}" is not a plan ID` };
    planId ??= plan[1];
  }
  const joined = cap(body.join('\n').trim(), TEXT_MAX);
  if (!joined) return { error: 'the note has no body under its title' };
  return { id: named.id, title: cap(heading.title, TITLE_MAX), body: joined, ...(planId ? { planId } : {}) };
}
