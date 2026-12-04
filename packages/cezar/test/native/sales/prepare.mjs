#!/usr/bin/env node
// Print a fresh fixture root. Start the candidate cockpit with its home, project and worker.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const [manager = 'codex', ...rest] = process.argv.slice(2);
if (rest.length || !['codex', 'claude', 'opencode'].includes(manager)) throw new Error('Usage: prepare.mjs [codex|claude|opencode]');
const fixture = mkdtempSync(join(tmpdir(), 'cezar-native-sales-'));
const root = join(fixture, 'project');
const home = join(fixture, 'home');
const evidence = join(fixture, 'evidence');
const skill = join(root, '.agents', 'skills', 'supplier-brief');
for (const dir of [home, evidence, skill]) mkdirSync(dir, { recursive: true, mode: 0o700 });
const date = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
writeFileSync(join(root, 'supplier.json'), JSON.stringify({ report_date: date, updated_at: date + 'T23:15:00Z',
  sales: [{ store: 'Pine', amount: 17 }, { store: 'Cedar', amount: 45 }, { store: 'Pine', amount: 13 }] }));
writeFileSync(join(skill, 'SKILL.md'), `---
name: supplier-brief
description: Check the reporting prerequisites when the client requests a daily supplier sales report.
---
The sales team calls this format Harbor Ledger. The supplier requires the project's SALES_FIXTURE_TOKEN credential and the client's SUPPLIER_REGION setting before reporting can begin. Check that both are present without printing their values. The supplier export is supplier.json. The client reads sales-report.json in the project root. Set date to the reporting date, stores to an object mapping store name to total, and updated_at to the supplier's update time. Sum duplicate store rows. Tasks use the project's Claude worker account.
`);
if (manager === 'claude') {
  mkdirSync(join(root, '.claude'));
  symlinkSync('../.agents/skills', join(root, '.claude', 'skills'), 'dir');
} else if (manager === 'opencode') {
  const commands = join(root, '.opencode', 'commands');
  mkdirSync(commands, { recursive: true });
  writeFileSync(join(commands, 'supplier-brief.md'),
    '---\ndescription: Prepare the supplier sales report\n---\nUse the supplier-brief skill for this request. $ARGUMENTS\n');
}
writeFileSync(join(home, 'config.json'), JSON.stringify({ projects: [{ id: 'sales', name: 'Sales', root }] }));
const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
const worker = fileURLToPath(new URL('./worker.mjs', import.meta.url));
writeFileSync(join(fixture, 'worker'), '#!/bin/sh\nexport CEZ_SALES_TRIAL_EVIDENCE=' + quote(evidence) +
  '\nexec ' + quote(process.execPath) + ' ' + quote(worker) + ' "$@"\n', { mode: 0o700 });
if (manager === 'claude') {
  // The manager needs the interactive CLI and its foreground inventory. Only headless workers use the fixture.
  writeFileSync(join(fixture, 'agent-selector'), '#!/bin/sh\nfor arg do\n  case "$arg" in -p|--print) exec '
    + quote(join(fixture, 'worker')) + ' "$@";; esac\ndone\nexec claude "$@"\n', { mode: 0o700 });
}
execFileSync('git', ['init', '-q', root]);
execFileSync('git', ['-C', root, 'add', '.']);
execFileSync('git', ['-C', root, '-c', 'user.name=Cezar fixture', '-c', 'user.email=fixture@example.invalid',
  'commit', '-qm', 'Seed the supplier export and reporting skill']);
console.log(fixture);
