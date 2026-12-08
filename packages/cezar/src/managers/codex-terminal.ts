import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { isAbsolute } from 'node:path';
import { promisify } from 'node:util';
import WebSocket from 'ws';
import { z } from 'zod';
import { parseUsageLimit } from '../core/usage-limit.ts';
import { classifyAgentFailure } from '../core/agent-failure-class.ts';
import { CodexAppServerRpc, resolveCodexExecutable } from '../core/codex-app-server-transport.ts';

const execute = promisify(execFile);
const metadata = z.object({
  id: z.string(), cwd: z.string(), createdAt: z.number(), originator: z.string().nullable(),
  threadSource: z.string().nullable(), parentThreadId: z.string().nullable(), forkedFromId: z.string().nullable(),
  status: z.object({ type: z.string() }).passthrough().optional(),
});
export type CodexThread = z.infer<typeof metadata>;
const loadedPage = z.object({ data: z.array(z.string()), nextCursor: z.string().nullable() });
const receipt = z.object({ queuedSubmission: z.object({ id: z.string(), clientUserMessageId: z.string() }) });
const userMessage = z.object({
  type: z.literal('userMessage'), id: z.string(), clientId: z.string().nullable(),
  content: z.array(z.object({ type: z.string(), text: z.string().optional() })),
});
const assistantMessage = z.object({
  type: z.literal('agentMessage'), id: z.string(), text: z.string(), phase: z.string().nullable(),
});
const queuedPage = z.object({
  data: z.array(z.object({ id: z.string(), clientUserMessageId: z.string() })), nextCursor: z.string().nullable(),
});
const quotaError = z.object({ codexErrorInfo: z.literal('usageLimitExceeded'), message: z.string().optional() });
/** Codex's rejected login: its own error code, or a message the shared classifier reads as one. */
const turnError = z.object({ codexErrorInfo: z.unknown().optional(), message: z.string().optional() });
const unavailableError = z.object({ codexErrorInfo: z.object({ httpConnectionFailed: z.object({ httpStatusCode: z.literal(503) }) }) });
const turnPage = z.object({
  data: z.array(z.object({ id: z.string(), status: z.string(), items: z.array(z.unknown()),
    itemsView: z.unknown().optional(), error: z.unknown().optional(),
    completedAt: z.number().int().positive().optional().catch(undefined) })),
  nextCursor: z.string().nullable(),
});

export interface CodexTerminalMessage {
  id: string;
  turnId: string;
  kind: 'user' | 'assistant';
  text: string;
  clientId?: string;
}

export async function codexDaemonSocket(command: 'version' | 'start' = 'version', env?: NodeJS.ProcessEnv): Promise<string> {
  const result = await execute(resolveCodexExecutable(), ['app-server', 'daemon', command], { timeout: command === 'start' ? 15000 : 5000, env });
  const path = z.object({ socketPath: z.string() }).parse(JSON.parse(result.stdout)).socketPath;
  if (!isAbsolute(path)) throw new Error('Codex daemon did not report a local socket');
  return path;
}

/** Connect to the daemon already serving the interactive terminal. Starting a separate app-server
 * creates another session owner. Each operation gets a bounded connection and closes only its reader. */
export async function withCodexTerminal<T>(
  operation: (terminal: CodexTerminal) => Promise<T>,
  socketPath?: string,
): Promise<T> {
  socketPath ??= await codexDaemonSocket();
  const socket = new WebSocket(`ws+unix://${socketPath}:/`, { handshakeTimeout: 5000 });
  const rpc = new CodexAppServerRpc((message) => socket.send(JSON.stringify(message)));
  const rejectPending = () => rpc.rejectPending('Codex terminal connection closed');
  socket.on('error', rejectPending);
  socket.on('close', rejectPending);
  socket.on('message', (data) => {
    try {
      rpc.dispatchResponse(JSON.parse(data.toString()));
    } catch {
      rpc.rejectPending('Invalid response from the Codex terminal');
      socket.terminate();
    }
  });
  const timeout = setTimeout(() => socket.terminate(), 15_000);
  timeout.unref();
  try {
    await once(socket, 'open');
    await rpc.initialize();
    return await operation(new CodexTerminal(rpc));
  } finally {
    clearTimeout(timeout);
    socket.close();
  }
}

export class CodexTerminal {
  constructor(private readonly rpc: Pick<CodexAppServerRpc, 'request'>) {}

  /** The persisted thread list omits an empty terminal. Read live IDs and compare metadata only. */
  async projectSessions(projectRoot: string): Promise<string[]> {
    return (await this.projectThreads(projectRoot)).map((thread) => thread.id);
  }

  /** The user's own TUI threads loaded in `projectRoot`, oldest first. */
  async projectThreads(projectRoot: string): Promise<CodexThread[]> {
    const candidates = [];
    let cursor: string | null = null;
    do {
      const page = loadedPage.parse(await this.rpc.request('thread/loaded/list', { cursor, limit: 100 }));
      for (const id of page.data) {
        const thread = await this.userThread(id, projectRoot);
        if (thread) candidates.push(thread);
      }
      cursor = page.nextCursor;
    } while (cursor);
    return candidates.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
  }

  /** The thread, when it is a user's own TUI conversation in `projectRoot`: not a fork, a subagent or a background session. */
  async userThread(threadId: string, projectRoot: string) {
    const info = await this.rpc.request('thread/read', { threadId, includeTurns: false });
    const thread = metadata.parse(info.thread);
    return thread.cwd === projectRoot && thread.originator === 'codex-tui' && thread.threadSource === 'user'
      && thread.parentThreadId === null && thread.forkedFromId === null ? thread : undefined;
  }

  async enqueue(threadId: string, clientId: string, text: string): Promise<string> {
    const result = receipt.parse(await this.rpc.request('thread/queue/add', {
      threadId, clientUserMessageId: clientId, input: [{ type: 'text', text, text_elements: [] }],
    }));
    if (result.queuedSubmission.clientUserMessageId !== clientId) throw new Error('Codex returned a receipt for another input');
    return result.queuedSubmission.id;
  }

  /** An interrupted Codex turn can leave its native queue paused. Resume only its first item by native ID. */
  async startQueuedHead(threadId: string, ownedReceipts: ReadonlyMap<string, string>, mayStart: (clientId: string) => boolean) {
    const page = queuedPage.parse(await this.rpc.request('thread/queue/list', { threadId, limit: 1 }));
    const head = page.data[0];
    if (head && ownedReceipts.get(head.clientUserMessageId) === head.id && mayStart(head.clientUserMessageId)) {
      await this.rpc.request('thread/queue/start', { threadId, queuedSubmissionId: head.id });
    }
  }

  async deleteQueued(threadId: string, receiptId: string): Promise<boolean> {
    return z.object({ deleted: z.boolean() }).parse(await this.rpc.request('thread/queue/delete', {
      threadId, queuedSubmissionId: receiptId,
    })).deleted;
  }

  async queuedReceipt(threadId: string, clientId: string): Promise<string | undefined> {
    let cursor: string | null = null;
    do {
      const page = queuedPage.parse(await this.rpc.request('thread/queue/list', { threadId, cursor, limit: 100 }));
      const item = page.data.find((entry) => entry.clientUserMessageId === clientId);
      if (item) return item.id;
      cursor = page.nextCursor;
    } while (cursor);
    return undefined;
  }

  async messages(threadId: string, cursor: string | null = null, sortDirection: 'asc' | 'desc' = 'asc') {
    const response = await this.rpc.request('thread/turns/list', {
      threadId, cursor, limit: 10, sortDirection, itemsView: 'full',
    }).catch(async (error: unknown) => {
      // On the first live turn 0.172 can expose thread/read before the paginated log is ready.
      if (error instanceof Error && error.message.includes('list_turns is not supported yet')) {
        const result = await this.rpc.request('thread/read', { threadId, includeTurns: true });
        const { turns } = z.object({ turns: turnPage.shape.data }).parse(result.thread);
        return { data: sortDirection === 'desc' ? turns.reverse() : turns, nextCursor: null };
      }
      if (error instanceof Error && error.message.includes('unavailable before first user message')) {
        return { data: [], nextCursor: null };
      }
      throw error;
    });
    const page = turnPage.parse(response);
    const messages: CodexTerminalMessage[] = [];
    for (const turn of page.data) {
      for (const item of turn.items) {
        const user = userMessage.safeParse(item);
        if (user.success) {
          const { id, clientId, content } = user.data;
          messages.push({ id, turnId: turn.id, kind: 'user', ...(clientId ? { clientId } : {}),
            text: content.filter((part) => part.type === 'text').map((part) => part.text).join('\n') });
          continue;
        }
        const assistant = assistantMessage.safeParse(item);
        if (assistant.success && assistant.data.phase !== 'commentary') {
          messages.push({ id: assistant.data.id, turnId: turn.id, kind: 'assistant', text: assistant.data.text });
        }
      }
    }
    return {
      messages, nextCursor: page.nextCursor, latestStatus: page.data[0]?.status,
      activeTurns: page.data.filter(turn => turn.status === 'inProgress').map(turn => turn.id),
      completedTurns: page.data.filter(turn => turn.status === 'completed').map(turn => turn.id),
      failedTurns: page.data.filter(turn => turn.status === 'failed').map(turn => {
        const quota = quotaError.safeParse(turn.error);
        const unavailable = unavailableError.safeParse(turn.error).success;
        const input = turn.itemsView === 'full' && turn.items.length === 1 ? userMessage.safeParse(turn.items[0]) : undefined;
        const failedAt = turn.completedAt === undefined ? undefined : turn.completedAt * 1000;
        const reset = failedAt && quota.success ? parseUsageLimit(quota.data.message, failedAt)?.resetAt.getTime() : undefined;
        // Only a turn with a single identified user input can prove there was no assistant or tool activity.
        const resetInFuture = reset !== undefined && failedAt !== undefined && reset > failedAt;
        const retryAt = resetInFuture ? reset : unavailable ? failedAt : undefined;
        const retry = input?.success && input.data.clientId && retryAt ? { clientId: input.data.clientId, at: retryAt } : undefined;
        const error = turnError.safeParse(turn.error);
        const auth = error.success && (error.data.codexErrorInfo === 'unauthorized' || classifyAgentFailure(error.data.message) === 'auth');
        const until = quota.success ? parseUsageLimit(quota.data.message, failedAt)?.resetAt.getTime() : undefined;
        // The manager's own agent is out of usage or signed out: the chat offers Restart on another agent.
        const limit = quota.success ? { reason: 'usage-limit' as const, ...(until !== undefined ? { until } : {}) } : auth ? { reason: 'auth' as const } : undefined;
        return { id: turn.id, usageLimited: quota.success, unavailable, retry, ...(limit ? { limit } : {}) };
      }),
      turnIds: page.data.map(turn => turn.id),
    };
  }
}
