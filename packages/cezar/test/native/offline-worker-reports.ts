import { join } from 'node:path';
import { ManagerStore } from '../../src/managers/store.ts';
import { RunStore } from '../../src/runs/store.ts';

// Called by the native fixtures while their disposable cockpit is stopped. On boot,
// the cockpit must recover the task transitions from the project without a saved wake.
const [projectRoot, projectId, managerId] = process.argv.slice(2);
if (!projectRoot || !projectId || !managerId) throw new Error('Expected the fixture project root, project ID and manager ID.');
const store = RunStore.open(join(projectRoot, '.ai', 'cezar'));
const managers = new ManagerStore();
const reports: Record<string, string> = {};
const followedAt = new Date().toISOString();
for (let number = 1; number <= 21; number++) {
  const title = 'CEDAR-' + String(number).padStart(3, '0');
  const run = store.createRun({ title, task: title, workflow: 'quick-task', steps: [] });
  reports[run.id] = title;
}
managers.updateState(managerId, state => ({
  ...state, follows: { ...state.follows, ...Object.fromEntries(Object.keys(reports).map(id => [projectId + '/' + id, { at: followedAt }])) },
}));
managers.update(managerId, manager => ({ ...manager, jobs: [...manager.jobs, {
  id: 'order-check', name: 'Order check', prompt: 'Check order OAK-634.', enabled: true,
  everyMinutes: 60, lastRunAt: '2000-01-01T00:00:00Z',
}] }));
for (const id of Object.keys(reports)) store.updateRun(id, { status: 'done', finishedAt: new Date().toISOString() });
store.flush({ throwOnError: true });
process.stdout.write(JSON.stringify(reports));
