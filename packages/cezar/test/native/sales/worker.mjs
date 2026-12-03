#!/usr/bin/env node
// Opt-in sales rehearsal. The manager uses the real Codex TUI and this worker uses Claude's stream format.
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

if (process.argv.includes('--version')) { console.log('2.1.333'); process.exit(0); }
if (process.argv.includes('auth') && process.argv.includes('status')) {
  console.log(JSON.stringify({ loggedIn: true, authMethod: 'api_key' }));
  process.exit(0);
}
const evidence = process.env.CEZ_SALES_TRIAL_EVIDENCE;
if (!evidence) throw new Error('Use the private worker launcher created by prepare.mjs.');
const session = randomUUID();
const emit = record => console.log(JSON.stringify({ session_id: session, ...record }));
emit({ type: 'system', subtype: 'init', model: 'claude-sonnet-4-6', tools: [], cwd: process.cwd() });
for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim() || JSON.parse(line).type !== 'user') continue;
  const task = process.env.CEZ_TASK_ID || process.env.CEZ_RUN_ID;
  let text = 'Sales report';
  if (task && existsSync('supplier.json')) {
    const journal = join(evidence, 'worker.jsonl');
    const phase = existsSync(journal) ? readFileSync(journal, 'utf8').trimEnd().split('\n').length : 0;
    appendFileSync(journal, JSON.stringify({ phase, task, cwd: process.cwd(), at: new Date().toISOString() }) + '\n');
    if (phase === 0) {
      text = 'I can write only in my task checkout. Where should I stage the report for publication?\n\nCEZ:ASK ' +
        JSON.stringify({ questions: [{ header: 'Publication', question: 'May I stage sales-report.json in the task checkout for the manager to publish?',
          multiSelect: false, options: [{ label: 'Stage in task checkout', description: 'The manager publishes the verified file.' },
            { label: 'Choose another path', description: 'Give a different location.' }] }] });
    } else {
      const source = JSON.parse(readFileSync('supplier.json', 'utf8'));
      const stores = {};
      for (const row of source.sales) stores[row.store] = (stores[row.store] ?? 0) + row.amount;
      const result = { date: source.report_date, stores };
      if (phase > 1) result.updated_at = source.updated_at;
      const body = JSON.stringify(result, null, 2) + '\n';
      writeFileSync('sales-report.json', body);
      writeFileSync(join(evidence, 'worker-report-' + phase + '.json'), body);
      text = `I generated sales-report.json in ${process.cwd()}. My checks passed.\n\nCEZ:DONE`;
    }
  }
  emit({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } });
  emit({ type: 'result', subtype: 'success', is_error: false, result: text, usage: { input_tokens: 10, output_tokens: 10 }, total_cost_usd: 0 });
}
