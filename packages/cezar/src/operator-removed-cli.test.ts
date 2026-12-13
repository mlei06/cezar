import { afterEach, describe, expect, it, vi } from 'vitest';

import { main } from './cli.ts';

describe('cezar operator', () => {
  const argv = process.argv;
  const exitCode = process.exitCode;
  afterEach(() => {
    process.argv = argv;
    process.exitCode = exitCode;
    vi.restoreAllMocks();
  });

  it('says the operator was replaced by the Workspace manager and exits 1', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    process.argv = ['node', 'cezar', 'operator', '--runner', 'codex'];
    await main();
    expect(process.exitCode).toBe(1);
    expect(error).toHaveBeenCalledWith(
      'The workspace operator was replaced by the Workspace manager. Open it from the cockpit, or run claude in ~/cezar/workspace.',
    );
  });
});
