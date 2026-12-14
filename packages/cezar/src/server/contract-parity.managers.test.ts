import type { InferRequestType, InferResponseType } from 'hono/client';
import { hc } from 'hono/client';
import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import type {
  createManagerInputSchema,
  managerActionDecisionInputSchema,
  managerAgentsResponseSchema,
  managerActivityInputSchema,
  managerActivityResponseSchema,
  managerCancelTaskInputSchema,
  managerCancelTaskResponseSchema,
  managerRetryTaskInputSchema,
  managerSwitchTaskInputSchema,
  managerRestartOnInputSchema,
  managerExchangeResponseSchema,
  managerOverviewResponseSchema,
  managerSayInputSchema,
  managerSayResponseSchema,
  managerStartInputSchema,
  managerStartResponseSchema,
  managerDecideOtherInputSchema,
  managerDecideOtherResponseSchema,
  managerCreateProjectInputSchema,
  managerCreateProjectResponseSchema,
  managerRestartOnResponseSchema,
  managerCreateTaskInputSchema,
  managerFollowTaskInputSchema,
  managerFollowTaskResponseSchema,
  managerConnectorsResponseSchema,
  managerMemoryResponseSchema,
  managerCreateTaskResponseSchema,
  managerListResponseSchema,
  managerMessagesResponseSchema,
  managerOkResponseSchema,
  managerSendResponseSchema,
  managerProposeActionInputSchema,
  managerProposeActionResponseSchema,
  managerSnapshotSchema,
  managerSummarySchema,
  managerTaskDetailSchema,
  managerTaskMessageInputSchema,
  managerTaskMessageResponseSchema,
  managerTerminalAnswerResponseSchema,
  managerTerminalQuestionInputSchema,
  managerTerminalQuestionResponseSchema,
  sendManagerMessageInputSchema,
  updateManagerInputSchema,
} from '@open-mercato/cezar-contract';
import type { AppType } from './app-type.ts';

/** `packages/contract/src/managers.ts` must describe EXACTLY what the routes send and accept, both
 *  directions (same guard as `contract-parity.dispatch.test.ts`). Enforced by `npm run typecheck`. */
describe('src/contract/managers.ts matches the managers routes exactly', () => {
  const client = hc<AppType>('http://127.0.0.1');

  type Mutual<A, B> = [A] extends [B] ? ([B] extends [A] ? true : 'route-is-wider') : 'schema-is-wider';
  type Assert<T extends true> = T;

  type Managers = typeof client.api.v1.workspace.managers;
  type One = Managers[':id'];
  type Ok = z.infer<typeof managerOkResponseSchema>;
  type Body<R extends { json: unknown }> = R['json'];

  type _Checks = [
    Assert<Mutual<z.infer<typeof managerListResponseSchema>, InferResponseType<Managers['$get'], 200>>>,
    Assert<Mutual<z.infer<typeof managerSummarySchema>, InferResponseType<Managers['$post'], 201>>>,
    Assert<Mutual<z.infer<typeof managerSummarySchema>, InferResponseType<One['$get'], 200>>>,
    Assert<Mutual<z.infer<typeof managerSummarySchema>, InferResponseType<One['$patch'], 200>>>,
    Assert<Mutual<Ok, InferResponseType<One['$delete'], 200>>>,
    Assert<Mutual<z.infer<typeof managerMessagesResponseSchema>, InferResponseType<One['messages']['$get'], 200>>>,
    Assert<Mutual<z.infer<typeof managerSendResponseSchema>, InferResponseType<One['messages']['$post'], 200>>>,
    // `stop` answers no 200 any more: it refuses (409), a session is stopped in its terminal.
    Assert<Mutual<Ok, InferResponseType<One['check']['$post'], 200>>>,
    Assert<Mutual<Ok, InferResponseType<One['read']['$post'], 200>>>,
    Assert<Mutual<z.infer<typeof managerConnectorsResponseSchema>, InferResponseType<One['connectors']['$get'], 200>>>,
    Assert<Mutual<z.infer<typeof managerConnectorsResponseSchema>, InferResponseType<One['connectors']['refresh']['$post'], 200>>>,
    Assert<Mutual<z.infer<typeof managerMemoryResponseSchema>, InferResponseType<One['memory']['$get'], 200>>>,
    Assert<Mutual<z.infer<typeof managerMemoryResponseSchema>, InferResponseType<One['memory'][':key']['$put'], 200>>>,
    Assert<Mutual<z.infer<typeof managerMemoryResponseSchema>, InferResponseType<One['memory'][':key']['$delete'], 200>>>,
    Assert<Mutual<Ok, InferResponseType<One['actions'][':actionId']['decision']['$post'], 200>>>,
    Assert<Mutual<z.infer<typeof managerAgentsResponseSchema>, InferResponseType<One['agents']['$get'], 200>>>,
    Assert<Mutual<z.infer<typeof managerSnapshotSchema>, InferResponseType<One['snapshot']['$get'], 200>>>,
    Assert<Mutual<z.infer<typeof managerTaskDetailSchema>, InferResponseType<One['task']['$get'], 200>>>,
    Assert<Mutual<z.infer<typeof managerCreateTaskResponseSchema>, InferResponseType<One['tasks']['$post'], 201>>>,
    Assert<Mutual<z.infer<typeof managerTaskMessageResponseSchema>, InferResponseType<One['task-message']['$post'], 200>>>,
    Assert<Mutual<z.infer<typeof managerFollowTaskResponseSchema>, InferResponseType<One['follows']['$post'], 200>>>,
    Assert<Mutual<z.infer<typeof managerCancelTaskResponseSchema>, InferResponseType<One['task-cancel']['$post'], 200>>>,
    Assert<Mutual<z.infer<typeof managerCreateTaskResponseSchema>, InferResponseType<One['task-switch']['$post'], 200>>>,
    Assert<Mutual<z.infer<typeof managerCreateTaskResponseSchema>, InferResponseType<One['task-retry']['$post'], 201>>>,
    Assert<Mutual<z.infer<typeof managerProposeActionResponseSchema>, InferResponseType<One['actions']['$post'], 201>>>,
    Assert<Mutual<z.infer<typeof managerActivityResponseSchema>, InferResponseType<Managers['activity']['$post'], 200>>>,
    Assert<Mutual<z.infer<typeof managerTerminalQuestionResponseSchema>, InferResponseType<One['terminal-questions']['$post'], 200>>>,
    Assert<Mutual<z.infer<typeof managerTerminalAnswerResponseSchema>, InferResponseType<One['terminal-questions'][':requestId']['answer']['$get'], 200>>>,
    Assert<Mutual<Ok, InferResponseType<One['terminal-questions'][':requestId']['$delete'], 200>>>,

    Assert<Mutual<z.input<typeof createManagerInputSchema>, Body<InferRequestType<Managers['$post']>>>>,
    Assert<Mutual<z.input<typeof updateManagerInputSchema>, Body<InferRequestType<One['$patch']>>>>,
    Assert<Mutual<z.input<typeof sendManagerMessageInputSchema>, Body<InferRequestType<One['messages']['$post']>>>>,
    Assert<Mutual<z.input<typeof managerActionDecisionInputSchema>, Body<InferRequestType<One['actions'][':actionId']['decision']['$post']>>>>,
    Assert<Mutual<z.input<typeof managerCreateTaskInputSchema>, Body<InferRequestType<One['tasks']['$post']>>>>,
    Assert<Mutual<z.input<typeof managerTaskMessageInputSchema>, Body<InferRequestType<One['task-message']['$post']>>>>,
    Assert<Mutual<z.input<typeof managerFollowTaskInputSchema>, Body<InferRequestType<One['follows']['$post']>>>>,
    Assert<Mutual<z.input<typeof managerCancelTaskInputSchema>, Body<InferRequestType<One['task-cancel']['$post']>>>>,
    Assert<Mutual<z.input<typeof managerSwitchTaskInputSchema>, Body<InferRequestType<One['task-switch']['$post']>>>>,
    Assert<Mutual<z.input<typeof managerRestartOnInputSchema>, Body<InferRequestType<One['restart-on']['$post']>>>>,
    Assert<Mutual<z.infer<typeof managerRestartOnResponseSchema>, InferResponseType<One['restart-on']['$post'], 200>>>,
    Assert<Mutual<z.input<typeof managerRetryTaskInputSchema>, Body<InferRequestType<One['task-retry']['$post']>>>>,
    Assert<Mutual<z.input<typeof managerProposeActionInputSchema>, Body<InferRequestType<One['actions']['$post']>>>>,
    Assert<Mutual<z.input<typeof managerActivityInputSchema>, Body<InferRequestType<Managers['activity']['$post']>>>>,
    Assert<Mutual<z.input<typeof managerTerminalQuestionInputSchema>, Body<InferRequestType<One['terminal-questions']['$post']>>>>,
    Assert<Mutual<z.infer<typeof managerOverviewResponseSchema>, InferResponseType<One['managers']['$get'], 200>>>,
    Assert<Mutual<z.input<typeof managerSayInputSchema>, Body<InferRequestType<One['say']['$post']>>>>,
    Assert<Mutual<z.infer<typeof managerSayResponseSchema>, InferResponseType<One['say']['$post'], 200>>>,
    Assert<Mutual<z.infer<typeof managerExchangeResponseSchema>, InferResponseType<One['messages-of']['$get'], 200>>>,
    Assert<Mutual<z.input<typeof managerStartInputSchema>, Body<InferRequestType<One['start-manager']['$post']>>>>,
    Assert<Mutual<z.infer<typeof managerStartResponseSchema>, InferResponseType<One['start-manager']['$post'], 200>>>,
    Assert<Mutual<z.input<typeof managerDecideOtherInputSchema>, Body<InferRequestType<One['decide-other']['$post']>>>>,
    Assert<Mutual<z.infer<typeof managerDecideOtherResponseSchema>, InferResponseType<One['decide-other']['$post'], 200>>>,
    Assert<Mutual<z.input<typeof managerCreateProjectInputSchema>, Body<InferRequestType<One['create-project']['$post']>>>>,
    Assert<Mutual<z.infer<typeof managerCreateProjectResponseSchema>, InferResponseType<One['create-project']['$post'], 200>>>,
  ];

  it('is enforced by tsc, not at runtime', () => {
    type Wrong = Mutual<{ id: string }, { id: number }>;
    const wrong: Wrong = 'schema-is-wider';
    expect(wrong).toBe('schema-is-wider');
  });
});
