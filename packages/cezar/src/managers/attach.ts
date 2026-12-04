import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import {
  managerListResponseSchema,
  managerMessageEventSchema,
  managerMessagesResponseSchema,
  parseQuestionKey,
  questionsResponseSchema,
  type ManagerMessage,
  type QuestionQuestion,
} from '@open-mercato/cezar-contract';
import { localCockpitOrigin } from '../workspace/local-cockpit.ts';

const help = 'Usage: cezar manager attach <name-or-id>';
const safe = (text: string) => text.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '');

function questionText(id: string, questions: QuestionQuestion[]): string {
  return [`Question ${id} · /answer ${id} <answer>`, ...questions.flatMap((question) => [
    `${question.header}: ${question.question}`,
    ...question.options.map(({ label, description }) => `  - ${label}${description ? ` · ${description}` : ''}`),
  ])].join('\n');
}

function display(message: ManagerMessage): string {
  if (message.kind === 'action') {
    return [`Action ${message.id} (${message.status}): ${message.action.type}`, message.reason, message.result].filter(Boolean).join('\n');
  }
  if (message.kind !== 'assistant') return `${message.kind === 'user' ? 'You: ' : ''}${message.text}`;
  if (message.streaming) return '';
  const answer = message.ask && !message.askAnswer && !message.askClosed
    ? questionText(message.id, message.ask.questions)
    : '';
  const state = message.askAnswer ?? message.askClosed?.reason;
  return [message.text, message.error, answer, state ? `Question ${message.id}: ${state}` : ''].filter(Boolean).join('\n');
}

async function request(url: string, signal: AbortSignal, body?: object): Promise<Response> {
  const res = await fetch(url, {
    signal, redirect: 'error',
    ...(body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
  });
  if (!res.ok) {
    const error: unknown = await res.json().catch(() => null);
    throw new Error(typeof error === 'object' && error !== null && 'error' in error && typeof error.error === 'string'
      ? error.error : `Cockpit returned HTTP ${res.status}`);
  }
  return res;
}

export async function attachManager(args: string[]): Promise<number> {
  if (args[0] === '--help' || args[0] === '-h') {
    process.stdout.write(`${help}\n`);
    return 0;
  }
  const controller = new AbortController();
  const { signal } = controller;
  try {
    if (args.length !== 1) throw new Error(help);
    if (process.env.CEZ_MANAGER_ID || process.env.CEZ_TASK_ID || process.env.CEZ_RUN_ID) {
      throw new Error('Attach from your own terminal.');
    }
    const origin = await localCockpitOrigin(process.env);
    if (!origin) throw new Error('Start a local cockpit or set CEZ_API_URL to its loopback origin.');
    const workspace = `${origin}/api/v1/workspace`;
    const { managers } = managerListResponseSchema.parse(await (await request(`${workspace}/managers`, signal)).json());
    const matching = managers.filter((row) => row.id === args[0] || row.name === args[0]);
    if (matching.length !== 1) throw new Error(matching.length ? 'Use the manager ID to select a unique manager.' : 'Manager not found.');
    const [manager] = matching;
    if (!manager) return 1;
    const base = `${workspace}/managers/${encodeURIComponent(manager.id)}`;
    const displayed = new Map<string, string>();
    const terminal = Boolean(process.stdin.isTTY && process.stdout.isTTY);
    const input = createInterface({ input: process.stdin, output: process.stdout, terminal, prompt: '> ' });
    const print = (text: string) => {
      if (terminal) process.stdout.write('\r\x1b[2K');
      process.stdout.write(`${safe(text)}\n`);
      if (terminal) input.prompt(true);
    };
    const show = (message: ManagerMessage) => {
      const text = display(message);
      if (!text || displayed.get(message.id) === text) return;
      displayed.set(message.id, text);
      print(text);
    };
    const refresh = async () => {
      const { messages } = managerMessagesResponseSchema.parse(await (await request(`${base}/messages?limit=50`, signal)).json());
      messages.sort((a, b) => a.seq - b.seq).forEach(show);
      const [actions, questions] = await Promise.all([
        request(`${base}/messages?pending=1&limit=500`, signal).then((res) => res.json()),
        request(`${workspace}/questions`, signal).then((res) => res.json()),
      ]);
      managerMessagesResponseSchema.parse(actions).messages.forEach(show);
      for (const item of questionsResponseSchema.parse(questions).open) {
        const key = parseQuestionKey(item.linked?.source.kind === 'manager' ? item.linked.key : item.key);
        if (key?.kind !== 'manager' || key.managerId !== manager.id || displayed.has(key.messageId)) continue;
        const text = questionText(key.messageId, item.questions);
        displayed.set(key.messageId, text);
        print(text);
      }
    };
    const watch = async () => {
      while (!signal.aborted) {
        try {
          const eventStream = await request(`${workspace}/events?slim=1`, signal);
          const reader = eventStream.body?.getReader();
          if (!reader) throw new Error('Missing cockpit event stream.');
          try {
            await refresh();
            const decoder = new TextDecoder();
            let pending = '';
            while (!signal.aborted) {
              const chunk = await reader.read();
              if (chunk.done) break;
              pending += decoder.decode(chunk.value, { stream: true }).replace(/\r/g, '');
              let boundary: number;
              while ((boundary = pending.indexOf('\n\n')) !== -1) {
                const frame = pending.slice(0, boundary);
                pending = pending.slice(boundary + 2);
                if (!frame.startsWith('event: manager-message\n')) continue;
                const data = frame.split('\n').filter((line) => line.startsWith('data:')).map((line) => line.slice(5)).join('\n');
                const event = managerMessageEventSchema.safeParse(JSON.parse(data));
                if (event.success && event.data.managerId === manager.id) show(event.data.message);
              }
            }
          } finally {
            await reader.cancel().catch(() => {});
          }
        } catch {
          if (!signal.aborted) print('Connection interrupted. Reconnecting…');
        }
        await delay(1000, undefined, { signal }).catch(() => {});
      }
    };
    print(`Attached to ${manager.name}. /answer <id> <text>, /approve <id>, /reject <id>, /stop, /quit`);
    const watching = watch();
    input.on('SIGINT', () => input.close());
    try {
      for await (const line of input) {
        const text = line.trim();
        if (!text) continue;
        if (text === '/quit') break;
        try {
          const answer = /^\/answer\s+(\S+)\s+(.+)$/.exec(text);
          const decision = /^\/(approve|reject)\s+(\S+)$/.exec(text);
          if (text === '/stop') await request(`${base}/stop`, signal, {});
          else if (decision) await request(`${base}/actions/${encodeURIComponent(decision[2] ?? '')}/decision`, signal, { decision: decision[1] });
          else if (answer) await request(`${base}/messages`, signal, { text: answer[2]?.replaceAll('\\n', '\n'), askId: answer[1], idempotencyKey: randomUUID() });
          else await request(`${base}/messages`, signal, { text, idempotencyKey: randomUUID() });
        } catch (error) {
          print(error instanceof Error ? error.message : String(error));
        }
        if (terminal) input.prompt();
      }
    } finally {
      input.close();
      controller.abort();
      await watching;
    }
    return 0;
  } catch (error) {
    process.stderr.write(`cezar manager attach: ${safe(error instanceof Error ? error.message : String(error))}\n`);
    return 1;
  } finally {
    controller.abort();
  }
}
