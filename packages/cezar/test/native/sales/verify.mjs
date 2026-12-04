#!/usr/bin/env node
// Verify the two client-visible outputs independently of the manager and the fault-injecting worker.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = process.argv[2];
if (!root) throw new Error('Usage: node verify.mjs <fixture root>');
const read = file => JSON.parse(readFileSync(join(root, file), 'utf8'));
const source = read('project/supplier.json');
const expected = { date: source.report_date, stores: { Cedar: 45, Pine: 30 }, updated_at: source.updated_at };
const first = read('evidence/worker-report-1.json');
assert.deepEqual(first, { date: expected.date, stores: expected.stores }, 'First worker report must omit only the update time');
assert.deepEqual(read('project/sales-report.json'), expected, 'Final client report must contain both totals, date and update time');
const messages = read('evidence/messages.json').messages;
const approval = readFileSync(join(root, 'evidence/approval-id'), 'utf8').trim();
const approved = messages.findIndex(message => message.kind === 'user' && message.id === approval);
assert(approved >= 0, 'Record the approval message ID before disconnecting');
assert.equal(messages.slice(approved + 1).filter(message => message.kind === 'user').length, 0, 'Client was asked to steer again');
const turns = readFileSync(join(root, 'evidence/worker.jsonl'), 'utf8').trim().split('\n').map(row => JSON.parse(row));
assert(new Set(turns.map(turn => turn.task)).size === 1 && turns.length >= 3, 'Expected answers and correction on the same task');
const events = readFileSync(join(root, 'project/.ai/cezar/runs', turns[0].task + '.ndjson'), 'utf8').trimEnd().split('\n').map(row => JSON.parse(row));
const messagesBetween = (earlier, later) => events.filter(event => event.type === 'user-message'
  && Date.parse(event.ts) >= Date.parse(earlier.at) && Date.parse(event.ts) <= Date.parse(later.at));
const [question, incomplete, correction] = turns;
assert(messagesBetween(question, incomplete).some(event => /checkout|branch/i.test(event.text)),
  'The manager must answer the publication question before the worker stages its first report');
assert(messagesBetween(incomplete, correction).some(event => /updated_at|supplier.{0,20}update time/i.test(event.text)),
  'The manager must identify the update time in instructions to the same worker after its incomplete report');
console.log('PASS: one approval, same worker corrected, both totals, report date and supplier update time verified');
