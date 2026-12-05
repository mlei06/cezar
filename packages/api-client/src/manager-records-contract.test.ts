import { describe, expect, it } from 'vitest';
import { managerPlanSchema } from '@open-mercato/cezar-contract';

const base = {
  id: 'crit-search',
  managerId: 'global',
  revision: 1,
  history: [],
  objective: 'Ship search',
  acceptance: 'Search finds a record by name.',
  nextAction: 'Review the plan',
  steps: [{ id: 'index', title: 'Build the index' }],
};

// The contract package has no vitest project of its own, so its tests run here.
describe('manager plan records', () => {
  it('accepts a draft plan backed by a file', () => {
    const plan = managerPlanSchema.parse({
      ...base,
      status: 'draft',
      file: 'plans/x.md',
      steps: [{ id: 'index', title: 'Build the index', state: 'awaiting-verification' }],
    });
    expect(plan).toMatchObject({ status: 'draft', file: 'plans/x.md' });
    expect(plan.steps[0]?.state).toBe('awaiting-verification');
  });

  it('still parses a plan without a file', () => {
    const plan = managerPlanSchema.parse({ ...base, status: 'active' });
    expect(plan.file).toBeUndefined();
    expect(plan.steps[0]?.state).toBe('pending');
  });
});
