import { createHash } from 'node:crypto';
import { readFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { managerCreateTaskResponseSchema, type ManagerCreateTaskInput, type ManagerCreateTaskResponse } from '@open-mercato/cezar-contract';
import { atomicLifecycleWrite, LifecycleConflictError, withLifecycleFileLock } from '../worktree-lifecycle/store.ts';
import { canonicalJson } from './connectors.ts';
import type { ManagerRefusal } from './engine.ts';

const receiptSchema = z.object({
  fingerprint: z.string(),
  response: managerCreateTaskResponseSchema.optional(),
});

async function readReceipt(path: string) {
  try {
    return receiptSchema.parse(JSON.parse(await readFile(path, 'utf8')));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

type TaskResult = ManagerCreateTaskResponse | ManagerRefusal;

/** Only the run POST can start a worker. Reserve the request immediately before sending it. */
export async function withTaskRequest(
  managerDir: string, requestId: string, input: ManagerCreateTaskInput,
  recover: () => ManagerCreateTaskResponse | undefined,
  create: (reserve: () => Promise<void>) => Promise<TaskResult>,
): Promise<TaskResult> {
  const key = createHash('sha256').update(JSON.stringify([input.projectId, requestId])).digest('hex');
  const path = join(managerDir, 'task-requests', key + '.json');
  const fingerprint = createHash('sha256').update(canonicalJson(input)).digest('hex');
  try {
    return await withLifecycleFileLock(path + '.lock', async (): Promise<TaskResult> => {
      const receipt = await readReceipt(path);
      if (receipt) {
        if (receipt.fingerprint !== fingerprint) return { status: 409, error: 'That task request ID already describes different work.' };
        if (receipt.response) return receipt.response;
        const response = recover();
        if (!response) return { status: 409, error: 'The task request reached dispatch, but its run could not be confirmed. Inspect the project task history before starting it again.' };
        await atomicLifecycleWrite(path, { fingerprint, response });
        return response;
      }
      let reserved = false;
      const result = await create(async () => {
        await atomicLifecycleWrite(path, { fingerprint });
        reserved = true;
      });
      if ('error' in result) {
        if (reserved && result.status < 500) await unlink(path);
      } else {
        await atomicLifecycleWrite(path, { fingerprint, response: result });
      }
      return result;
    });
  } catch (error) {
    if (error instanceof LifecycleConflictError) return { status: 409, error: 'This task request is in progress. Retry with the same request ID.' };
    throw error;
  }
}
