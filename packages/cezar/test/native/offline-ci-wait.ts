import { join } from 'node:path';
import { ManagerStore } from '../../src/managers/store.ts';
import { RunStore } from '../../src/runs/store.ts';
import { graphRailSteps, graphToSteps, type WorkflowGraph } from '../../src/workflows/graph.ts';

const [root, projectId, managerId, headSha] = process.argv.slice(2);
if (!root || !projectId || !managerId || !headSha) throw new Error('Expected project, manager and fixture commit.');
const runs = RunStore.open(join(root, '.ai', 'cezar'));
const graph: WorkflowGraph = {
  nodes: [{ id: 'start', type: 'start' }, { id: 'ci', type: 'github.wait-ci', timeoutMs: 240_000, pollMs: 10_000 }],
  edges: [{ from: 'start', to: 'ci' }],
};
const task = runs.createRun({ title: 'JUNIPER-431', task: 'Wait for checks', workflow: 'ci-monitor', steps: graphRailSteps(graph) });
const ciWait = { nodeId: 'ci', headSha, pr: 12, deadline: Date.now() + 240_000, transitionCount: 0 };
const managers = new ManagerStore();
managers.updateState(managerId, state => ({ ...state, follows: {
  ...state.follows, [projectId + '/' + task.id]: { at: new Date().toISOString() },
} }));
runs.updateRun(task.id, {
  status: 'running', activity: 'monitoring', worktree: false, ciWait,
  workflowDef: { name: 'ci-monitor', source: 'file', steps: graphToSteps(graph), graph },
  graphState: { loops: {}, taken: [], cursor: 'ci' }, pullRequestUrl: 'https://github.com/fixture/orders/pull/12',
});
runs.flush({ throwOnError: true });
process.stdout.write(JSON.stringify({ id: task.id, ciWait }));
