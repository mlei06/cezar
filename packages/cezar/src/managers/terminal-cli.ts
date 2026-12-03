import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { lstat, readFile, realpath, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { commandPrefix, hookCommand, hasTerminalHook } from './terminal-hook.ts';
import { z } from 'zod';
import { managerAccessOf } from '@open-mercato/cezar-contract';
import { resolveCodexExecutable } from '../core/codex-app-server-transport.ts';
import { shellQuote } from '../core/shell-env.ts';
import { cezarHomeDir } from '../paths.ts';
import { localCockpitOrigin } from '../workspace/operator.ts';
import { atomicWriteJsonSync, loadWorkspaceConfig } from '../workspace/config.ts';
import { withLifecycleFileLock } from '../worktree-lifecycle/store.ts';
import { codexDaemonSocket } from './codex-terminal.ts';
import { openCodexTerminalConnection } from './codex-terminal-launch.ts';
import { managerSkillIndex, managerSkillSources } from './manager-skills.ts';
import { runManagerCommand } from './manager-cli.ts';
import { managerSystemPrompt } from './prompts.ts';
import { ProjectManagerRecords, managerRecordPointers } from './records.ts';
import { ManagerStore } from './store.ts';
import { claimTerminalOwner, liveTerminalOwner, terminalOwner, terminalRecoveryArgs } from './terminal-owner.ts';

const help = 'cezar manager terminal install | remove | open [Codex options] | shell';
const hookSettings = z.object({ hooks: z.record(z.string(), z.unknown()).optional() }).passthrough();
const hookGroup = z.object({ hooks: z.array(z.unknown()) }).passthrough();
const sessionEvent = z.object({ hook_event_name: z.literal('SessionStart'), session_id: z.string().uuid(), cwd: z.string() });
export async function terminalProject(cwd: string) {
  const root = await realpath(cwd);
  const config = await loadWorkspaceConfig();
  const projects = config.projects.filter((p) => p.root === root);
  const project = projects.length === 1 ? projects[0] : undefined;
  if (!project) return;
  const store = new ManagerStore();
  const managers = store.list().filter((m) => m.projects !== 'all' && m.projects.length === 1 && m.projects[0] === project.id);
  const manager = managers.length === 1 ? managers[0] : undefined;
  if (!manager || manager.inactive || !manager.autonomous || managerAccessOf(manager, project.id) !== 'write') return;
  return { root, config, project, manager, dir: store.dir(manager.id) };
}

/** The harness can isolate its PID namespace. Only the cockpit host can check the launcher's birth time. */
export async function terminalToolEnvironment(root: string, env: NodeJS.ProcessEnv, generation?: string) {
  if (!env.CODEX_THREAD_ID || env.CEZ_TASK_ID || env.CEZ_RUN_ID) return;
  const project = await terminalProject(root);
  if (!project) return;
  const owner = terminalOwner(project.dir);
  if (!owner || owner.endedAt || owner.root !== project.root || owner.threadId !== env.CODEX_THREAD_ID
    || (generation !== undefined && generation !== owner.generation)) return;
  const origin = await localCockpitOrigin(env);
  if (!origin) throw new Error('Start the local cockpit to use manager commands.');
  const query = new URLSearchParams({ generation: owner.generation, threadId: env.CODEX_THREAD_ID, projectId: project.project.id });
  const url = new URL(`/api/v1/workspace/managers/${encodeURIComponent(project.manager.id)}/terminal-owner`, origin);
  url.search = query.toString();
  const response = await fetch(url, { signal: AbortSignal.timeout(5000), redirect: 'error' }).catch(() => {
    throw new Error('This command needs access to the local Cezar cockpit. Check the harness network permission and cockpit address.');
  });
  if (response.status === 409 || response.status === 404) return;
  if (response.status !== 204) throw new Error(`The local cockpit could not verify terminal ownership (HTTP ${response.status}).`);
  return { ...env, CEZ_API_URL: origin, CEZ_MANAGER_ID: project.manager.id, CEZ_MANAGER_TURN: 'chat' };
}

async function configureHook(root: string, install: boolean) {
  const path = join(root, '.codex', 'hooks.json');
  const folder = await lstat(dirname(path)).catch(() => undefined);
  if (folder && !folder.isDirectory()) throw new Error('The project .codex path must be a directory');
  const command = hookCommand();
  await withLifecycleFileLock(path + '.cezar.lock', async () => {
    let raw: string;
    try {
      if (!(await lstat(path)).isFile()) throw new Error('The project hooks.json must be a regular file');
      raw = await readFile(path, 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
      if (!install) return;
      raw = '{}';
    }
    const settings = hookSettings.parse(JSON.parse(raw));
    const hooks = settings.hooks ?? {};
    const groups = z.array(hookGroup).parse(hooks.SessionStart ?? []);
    const owned = (hook: unknown) => z.object({ command: z.literal(command) }).safeParse(hook).success;
    const found = groups.some(group => group.hooks.some(owned));
    if (install === found) return;
    if (install) groups.push({ hooks: [{ type: 'command', command }] });
    else for (const group of groups) group.hooks = group.hooks.filter(hook => !owned(hook));
    const remaining = groups.filter(group => group.hooks.length);
    if (remaining.length) hooks.SessionStart = remaining;
    else delete hooks.SessionStart;
    atomicWriteJsonSync(path, { ...settings, hooks });
  });
}

async function emitContext() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const event = sessionEvent.safeParse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
  if (!event.success) return;
  const project = await terminalProject(event.data.cwd);
  if (!project) return;
  const owner = liveTerminalOwner(project.dir);
  if (!owner || owner.root !== project.root || owner.threadId !== event.data.session_id) return;
  const skills = managerSkillSources();
  if (!existsSync(join(project.root, '.ai/cezar/HARNESS'))) skills.delete('manage-harness');
  const role = managerSystemPrompt(project.manager, [project.project], '', {
    full: true, globalInstructions: project.config.systemPrompt, skillIndex: managerSkillIndex(skills, true),
  }).replaceAll('cez-manager', shellQuote(join(project.dir, 'terminal', owner.generation + '-cez-manager')));
  const records = new ProjectManagerRecords(join(project.root, '.ai', 'cezar')).list(project.manager.id);
  const pointers = managerRecordPointers(project.project.id, records);
  const brief = `To read the project brief, run ${shellQuote(join(project.dir, 'terminal', owner.generation + '-cez-manager'))} records --project ${shellQuote(project.project.id)} --brief.`;
  const additionalContext = [role, brief, ...pointers].join('\n');
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext } }));
}

async function runCodex(args: string[], signal?: AbortSignal) {
  const child = spawn(resolveCodexExecutable(), args, { stdio: 'inherit', signal });
  const [code, exitSignal] = await once(child, 'exit') as [number | null, NodeJS.Signals | null];
  return code ?? (exitSignal === 'SIGINT' ? 130 : 1);
}

export async function runTerminalCommand(args: string[]): Promise<number> {
  const [command, ...rest] = args;
  if (command === 'context') { await emitContext(); return 0; }
  if (command === 'tool') {
    const [root, generation, ...words] = rest;
    const env = root && generation && await terminalToolEnvironment(root, process.env, generation);
    if (!env) throw new Error('This terminal does not own the project.');
    return runManagerCommand(words, env);
  }
  if (command === 'shell') {
    const launcher = commandPrefix().map(shellQuote).join(' ');
    console.log(`codex() {
  if [ -f .codex/hooks.json ]; then
    case "\${1-}" in
      ''|-s|--sandbox|-a|--ask-for-approval|-m|--model|-p|--profile|-c)
        ${launcher} manager terminal auto "$@"
        return "$?"
        ;;
    esac
  fi
  command codex "$@"
}`);
    return 0;
  }
  if (!command || command === '--help') { console.log(help); return 0; }
  if (command === 'auto' && !terminalRecoveryArgs(rest)) return runCodex(rest);
  const insideAgent = process.env.CEZ_TASK_ID || process.env.CEZ_RUN_ID || process.env.CEZ_MANAGER_ID || process.env.CODEX_THREAD_ID || process.env.CLAUDECODE;
  const project = !insideAgent && process.platform === 'linux' ? await terminalProject(process.cwd()) : undefined;
  if (command === 'install' || command === 'remove') {
    if (rest.length) throw new Error(help);
    // Removal also works after deactivation or unregistering.
    if (command === 'install' && !project) throw new Error('Open the registered root of an active autonomous project manager');
    await configureHook(await realpath(process.cwd()), command === 'install');
    return 0;
  }
  const recover = command === 'recover';
  if (command !== 'open' && command !== 'auto' && !recover) throw new Error(help);
  if (recover && (!project || rest.length !== 1 || !z.string().uuid().safeParse(rest[0]).success)) return 1;
  if ((command === 'auto' || recover) && project) {
    if (!hasTerminalHook(project.root)) return recover ? 1 : runCodex(rest);
  }
  if (!project) return runCodex(rest);
  const socket = await codexDaemonSocket();
  const prior = recover ? terminalOwner(project.dir) : undefined;
  if (recover && (!prior?.recovery || prior.generation !== rest[0] || prior.root !== project.root
    || prior.projectId !== project.project.id || socket !== prior.socket || !terminalRecoveryArgs(prior.recovery.args))) return 1;
  const options = prior?.recovery?.args ?? rest;
  const resume = prior?.threadId ?? prior?.recovery?.resume;
  const savedArgs = terminalRecoveryArgs(options);
  const controller = new AbortController();
  let connection: Awaited<ReturnType<typeof openCodexTerminalConnection>> | undefined;
  let claim: ReturnType<typeof claimTerminalOwner>;
  try {
    claim = claimTerminalOwner(project.dir, project.project.id, project.root, socket, () => controller.abort(new Error('The project manager lost its terminal lease.')),
      savedArgs && { args: savedArgs, resume, policy: prior?.recovery?.policy }, prior?.generation);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ELOCKED') return recover ? 0 : runCodex(rest);
    throw error;
  }
  try {
    if (!recover) await configureHook(project.root, true);
    const origin = await localCockpitOrigin(process.env);
    const toolPath = join(project.dir, 'terminal', claim.generation + '-cez-manager');
    const prefix = commandPrefix().map(shellQuote).join(' ');
    await writeFile(toolPath, `#!/bin/sh\nexport CEZ_HOME=${shellQuote(cezarHomeDir())}\n${origin ? `export CEZ_API_URL=${shellQuote(origin)}\n` : ''}exec ${prefix} manager terminal tool ${shellQuote(project.root)} ${shellQuote(claim.generation)} "$@"\n`, { flag: 'wx', mode: 0o700 });
    let verifyResume = !!resume;
    connection = await openCodexTerminalConnection(socket, project.root, (id, policy) => {
      if (verifyResume && (id !== resume || !policy || policy !== prior?.recovery?.policy)) {
        controller.abort(new Error('Codex resumed with different permissions or a different thread.'));
        return;
      }
      verifyResume = false;
      claim.bind(id, policy);
    });
    return await runCodex(['--remote', 'unix://' + connection.path, '-C', project.root, ...(resume ? ['resume', resume] : options)], controller.signal);
  } finally {
    try { await connection?.close(); } finally { claim.close(); }
  }
}
