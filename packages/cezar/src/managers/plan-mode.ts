// Planning or delivering, from local files only: hooks run while the cockpit may be down.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { managerRecordsSchema, type ManagerRecords } from '@open-mercato/cezar-contract';
import { overlayPlanFiles, type PlanFileProblem } from './plan-files.ts';

export interface PlanMode { approved: string[]; jsonOnly: string[]; problems: PlanFileProblem[] }

// Missing, unreadable or corrupt records read as none; the plan files still count.
function readRecords(dataDir: string): ManagerRecords {
  try {
    const parsed = managerRecordsSchema.safeParse(JSON.parse(readFileSync(join(dataDir, 'manager-records', 'records.json'), 'utf8')));
    if (parsed.success) return parsed.data;
  } catch { /* nothing there */ }
  return { plans: [], notes: [] };
}

/** Never throws: any failure reads as "no plan approved". */
export function readPlanMode(dataDir: string, managerId: string): PlanMode {
  try {
    const { data, problems } = overlayPlanFiles(dataDir, managerId, readRecords(dataDir));
    const approved = data.plans.filter((plan) => plan.managerId === managerId && (plan.status === 'active' || plan.status === 'blocked'));
    const ids = (plans: typeof approved) => plans.map((plan) => plan.id).sort();
    return { approved: ids(approved), jsonOnly: ids(approved.filter((plan) => plan.file === undefined)), problems };
  } catch {
    return { approved: [], jsonOnly: [], problems: [] };
  }
}

export function modeLine(mode: PlanMode): string {
  if (mode.approved.length === 0) return 'No plan is approved. You are planning with the client.';
  const ids = mode.approved.map((id) => `\`${id}\``).join(', ');
  return `Plans ${ids} are approved. You are delivering them. New work from the client goes through intake.`;
}
