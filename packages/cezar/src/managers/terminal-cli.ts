import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { lstat, mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { managerCodexPermissions } from './terminal-options.ts';
import { codexToolRule, codexToolRulesFile, commandPrefix, hasTerminalHook, terminalHookGroups, terminalOptOutFile } from './terminal-hook.ts';
import { z } from 'zod';
import { DEFAULT_AGENT_ACCOUNT_ID, managerAccessOf } from '@open-mercato/cezar-contract';
import { agentModelsLocked } from '../core/agent-model-policy.ts';
import { resolveCodexExecutable } from '../core/codex-app-server-transport.ts';
import { shellQuote } from '../core/shell-env.ts';
import { cezarHomeDir } from '../paths.ts';
import { loadConfig } from '../config.ts';
import { shouldRegisterProject } from '../workspace/projects.ts';
import { localCockpitOrigin } from '../workspace/local-cockpit.ts';
import { atomicWriteJsonSync, loadWorkspaceConfig } from '../workspace/config.ts';
import { withLifecycleFileLock } from '../worktree-lifecycle/store.ts';
import { codexDaemonSocket } from './codex-terminal.ts';
import { attachProjectTerminal } from './terminal-attach.ts';
import { openCodexTerminalConnection } from './codex-terminal-launch.ts';
import { cockpitQuestionMirror } from './terminal-questions.ts';
import { managerSkillIndex, managerSkillSources, ownLink, projectManagerSkills, provisionManagerSkills, unlinkManagerSkills } from './manager-skills.ts';
import { excludeFromGit, unexcludeFromGit } from '../skills-remote.ts';
import { readPlanMode, modeLine } from './plan-mode.ts';
import { managerRecordsDir } from './plan-files.ts';
import { questionCheck, turnEndCheck, type CheckDecision } from './escalation-check.ts';
import { hookAdapter, type HookReply } from './harness-adapter.ts';
import { managerRole, type RoleOptions } from './recap.ts';
import { ProjectManagerRecords, boundedManagerRecords, managerRecordPointers } from './records.ts';
import { ManagerStore } from './store.ts';
import { managerForHome, managerHome } from './home.ts';
import { claimTerminalOwner, liveTerminalOwner, managerLeaseHeld, terminalOwner, terminalRecoveryArgs } from './terminal-owner.ts';

const help = [
  'cezar manager terminal open [Codex options]   Open or join the project manager from its registered root.',
  'cezar manager terminal shell                 Print the Bash or Zsh integration for codex, claude and opencode.',
  'cezar manager terminal install | remove      Enable or disable terminal enrollment for this project.',
  'cezar manager terminal rollback              Return a paused manager’s pending work to the previous engine.',
].join('\n');
const hookSettings = z.object({ hooks: z.record(z.string(), z.unknown()).optional() }).passthrough();
const hookGroup = z.object({ hooks: z.array(z.unknown()) }).passthrough();
const sessionEvent = z.object({ hook_event_name: z.literal('SessionStart'), session_id: z.string().uuid(), cwd: z.string(), source: z.string().max(40).optional() });
/** The manager whose home is `cwd` (spec 2026-12-08-terminal-only-managers, Home folder). */
export async function terminalProject(cwd: string, mode?: 'rollback') {
  const root = await realpath(cwd);
  const config = await loadWorkspaceConfig();
  // Two registry rows on one root leave the home ambiguous.
  if (config.projects.filter((p) => p.root === root).length > 1 || !await shouldRegisterProject(root)) return;
  const store = new ManagerStore();
  // Rollback reaches a paused manager too.
  const candidates = store.list().map((m) => (mode === 'rollback' ? { ...m, inactive: undefined } : m));
  const found = managerForHome(root, candidates, config.projects);
  const manager = found && store.get(found.id);
  const home = manager && managerHome(manager, config.projects);
  if (!manager || !home) return;
  const project = home.projectId === undefined ? undefined : config.projects.find((p) => p.id === home.projectId);
  if (home.projectId !== undefined && (await lstat(join(root, '.git')).catch(() => undefined))?.isFile()) {
    const probe = await promisify(execFile)('git', ['rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir'], { cwd: root }).catch(() => undefined);
    const [gitDir, commonDir] = probe?.stdout.trimEnd().split('\n') ?? [];
    if (!gitDir || gitDir !== commonDir) return;
  }
  if (!manager.autonomous || (project && managerAccessOf(manager, project.id) !== 'write')) return;
  const resolved = { root, config, manager, dir: store.dir(manager.id), home };
  return project ? { ...resolved, project } : { ...resolved, project: undefined };
}

/** A home that is a registered project; the launch paths below still need one. */
export type ProjectTerminal = NonNullable<Awaited<ReturnType<typeof terminalProject>>>;

/** The harness can isolate its PID namespace. Only the cockpit host can check the launcher's birth time. */
export async function terminalToolEnvironment(root: string, env: NodeJS.ProcessEnv, generation?: string) {
  const openCode = generation && env.OPENCODE_SESSION_ID;
  const threadId = openCode || env.CODEX_THREAD_ID;
  if (!threadId || env.CEZ_TASK_ID || env.CEZ_RUN_ID) return;
  const project = await terminalProject(root);
  if (!project?.project) return;
  if (!openCode) {
    const owner = terminalOwner(project.dir);
    if (!owner || owner.endedAt || owner.root !== project.root || owner.threadId !== threadId
      || (generation !== undefined && generation !== owner.generation)) return;
    generation = owner.generation;
  }
  if (!generation) return;
  const origin = await localCockpitOrigin(env);
  if (!origin) throw new Error('Start the local cockpit to use manager commands.');
  const query = new URLSearchParams({ generation, threadId, projectId: project.project.id });
  const url = new URL(`/api/v1/workspace/managers/${encodeURIComponent(project.manager.id)}/terminal-owner`, origin);
  url.search = query.toString();
  const response = await fetch(url, { signal: AbortSignal.timeout(5000), redirect: 'error' }).catch(() => {
    throw new Error('This command needs access to the local Cezar cockpit. Check the harness network permission and cockpit address.');
  });
  if (response.status === 409 || response.status === 404) return;
  if (response.status !== 204) throw new Error(`The local cockpit could not verify terminal ownership (HTTP ${response.status}).`);
  return { ...env, CEZ_API_URL: origin, CEZ_MANAGER_ID: project.manager.id, CEZ_MANAGER_TURN: 'chat' };
}

export async function configureTerminalHook(root: string, action: 'auto' | 'install' | 'remove'): Promise<boolean> {
  const install = action !== 'remove';
  const disabled = terminalOptOutFile(root);
  if (action === 'auto' && existsSync(disabled)) return false;
  const path = join(root, '.codex', 'hooks.json');
  const folder = await lstat(dirname(path)).catch(() => undefined);
  if (folder && !folder.isDirectory()) throw new Error('The project .codex path must be a directory');
  return withLifecycleFileLock(enrollmentLock(root), async () => {
    if (action === 'auto' && existsSync(disabled)) return false;
    if (action === 'remove') atomicWriteJsonSync(disabled, { root });
    // A blocked skills folder costs the manager its playbooks, not its enrollment.
    await syncProjectSkills(root, install).catch((error: unknown) => {
      console.warn(`[cezar] manager skills: ${error instanceof Error ? error.message : String(error)}`);
    });
    let raw: string;
    try {
      if (!(await lstat(path)).isFile()) throw new Error('The project hooks.json must be a regular file');
      raw = await readFile(path, 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
      if (!install) return false;
      raw = '{}';
    }
    const settings = hookSettings.parse(JSON.parse(raw));
    const hooks = settings.hooks ?? {};
    let changed = false;
    // Each event is checked on its own, so `auto` also upgrades an install that predates a group.
    for (const [event, group] of Object.entries(terminalHookGroups())) {
      const command = group.hooks[0].command;
      const groups = z.array(hookGroup).parse(hooks[event] ?? []);
      const owned = (hook: unknown) => z.object({ command: z.literal(command) }).safeParse(hook).success;
      if (install === groups.some(entry => entry.hooks.some(owned))) continue;
      changed = true;
      if (install) groups.push(structuredClone(group));
      else for (const entry of groups) entry.hooks = entry.hooks.filter(hook => !owned(hook));
      const remaining = groups.filter(entry => entry.hooks.length);
      if (remaining.length) hooks[event] = remaining;
      else delete hooks[event];
    }
    if (changed) atomicWriteJsonSync(path, { ...settings, hooks });
    if (action === 'remove') await rm(codexToolRulesFile(root), { force: true });
    if (action === 'install') await rm(disabled, { force: true });
    return install;
  });
}

// Codex enrollment and an OpenCode screen both change the skill links and git excludes; one lock keeps them consistent.
const enrollmentLock = (root: string) => join(root, '.codex', 'hooks.json.cezar.lock');

/** Link (or drop) the manager skills for an OpenCode manager, which has no Codex hook to enroll. Never throws. */
export async function syncOpenCodeManagerSkills(root: string, install: boolean): Promise<void> {
  await withLifecycleFileLock(enrollmentLock(root), () => syncProjectSkills(root, install)).catch((error: unknown) => {
    console.warn(`[cezar] manager skills: ${error instanceof Error ? error.message : String(error)}`);
  });
}

// Only .agents/skills: Claude reads a project's .claude/skills even from a worker worktree, so Claude managers get a plugin.
async function syncProjectSkills(root: string, install: boolean) {
  const sources = projectManagerSkills(root);
  if (install) provisionManagerSkills(root, sources, ['.agents/skills']);
  else unlinkManagerSkills(root);
  const probe = await promisify(execFile)('git', ['rev-parse', '--show-prefix'], { cwd: root }).catch(() => undefined);
  if (!probe) return;
  // info/exclude patterns are relative to the repository top, and the project may sit in a subfolder.
  const prefix = probe.stdout.trim().replace(/[*?[\\]/g, '\\$&');
  for (const name of managerSkillSources().keys()) {
    const path = join(root, '.agents', 'skills', name);
    const pattern = `/${prefix}.agents/skills/${name}`;
    if (install && sources.has(name) && ownLink(path) === sources.get(name)) await excludeFromGit(root, pattern);
    else await unexcludeFromGit(root, pattern);
  }
}

export function terminalRole(project: ProjectTerminal, toolPath: string) {
  const { role, context } = terminalSession(project, toolPath);
  return `${managerRole(project.manager, project.config.projects, role)}\n\n${context}`;
}

/** The terminal session's part of the role: its tool, skills and global instructions, then its plan and records lines.
 *  The Workspace manager keeps its plan and note files in its own records folder, which holds no project's records. */
export function terminalSession(project: ProjectTerminal, toolPath: string): { role: RoleOptions; context: string } {
  const role = { terminalTool: shellQuote(toolPath), globalInstructions: project.config.systemPrompt, skillIndex: managerSkillIndex(projectManagerSkills(project.root)) };
  const dataDir = homeRecordsDir(project);
  const mode = readPlanMode(dataDir, project.manager.id);
  const filed = mode.approved.filter((id) => !mode.jsonOnly.includes(id));
  const shown = project.project ? '.ai/cezar' : dataDir;
  const session = [...(project.project ? ['The project charter is .ai/project.md.'] : []), modeLine(mode),
    ...filed.map((id) => `Plan \`${id}\` is at ${join(dataDir, 'plans', `${id}.md`)}.`),
    ...(mode.jsonOnly.length ? [`Plans ${mode.jsonOnly.map((id) => `\`${id}\``).join(', ')} have no file yet. Write each one to ${shown}/plans/<plan-id>.md.`] : []),
    ...mode.problems.map((problem) => `Fix ${shown}/${problem.file}: ${problem.error}.`)].join('\n');
  if (!project.project) return { role, context: session };
  // File-backed records are read from their files; only JSON-only ones need the brief.
  const records = new ProjectManagerRecords(dataDir).list(project.manager.id);
  const pointers = managerRecordPointers(project.project.id, {
    plans: records.plans.filter((plan) => plan.file === undefined), notes: records.notes.filter((note) => note.file === undefined),
  });
  if (!pointers.length) return { role, context: session };
  const brief = `To recover the commitments below, use records --project ${shellQuote(project.project.id)} --brief.`;
  const { included, omitted } = boundedManagerRecords(pointers);
  return { role, context: [session, brief, ...included, ...(omitted ? [`${omitted} more records in the project brief.`] : [])].join('\n') };
}

/** The data dir holding the home's plan and note files. */
function homeRecordsDir(project: { root: string; manager: { id: string; workspace?: boolean } }): string {
  const projectDir = join(project.root, '.ai', 'cezar');
  return managerRecordsDir(project.manager, projectDir) ?? projectDir;
}

export async function writeTerminalTool(project: ProjectTerminal, generation: string) {
  const origin = await localCockpitOrigin(process.env);
  const directory = join(project.dir, 'terminal');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const toolPath = join(directory, generation + '-cez-manager');
  const prefix = commandPrefix().map(shellQuote).join(' ');
  await writeFile(toolPath, `#!/bin/sh\nexport CEZ_HOME=${shellQuote(cezarHomeDir())}\n${origin ? `export CEZ_API_URL=${shellQuote(origin)}\n` : ''}exec ${prefix} manager terminal tool ${shellQuote(project.root)} ${shellQuote(generation)} "$@"\n`, { flag: 'wx', mode: 0o700 });
  return toolPath;
}

export async function writeCodexToolRule(root: string, toolPath: string) {
  const path = codexToolRulesFile(root);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path + '.tmp', codexToolRule(toolPath));
  await rename(path + '.tmp', path);
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

/** `manager terminal pretool | stop`. Any failure allows, so a broken check never traps the manager. */
async function checkHook(kind: 'pretool' | 'stop'): Promise<HookReply> {
  const allow = { exitCode: 0 };
  try {
    const payload: unknown = JSON.parse(await readStdin());
    const event = z.object({ session_id: z.string(), cwd: z.string() }).safeParse(payload);
    if (!event.success) return allow;
    const project = await terminalProject(event.data.cwd);
    if (!project) return allow;
    // A second Codex session in the same root is an ordinary session, not the manager.
    const owner = liveTerminalOwner(project.dir);
    if (!owner || owner.root !== project.root || owner.threadId !== event.data.session_id) return allow;
    // A restarted cockpit takes back the lease of the plain session it adopted (spec rule 5b).
    if (owner.plain && !managerLeaseHeld(project.dir)) {
      await (await import('./codex-adopt.ts')).readoptCodexSession(project.manager.id, event.data.session_id, project.root);
    }
    const adapter = hookAdapter('codex');
    if (kind === 'pretool') {
      const turnKey = adapter.questionTurnKey(payload);
      return turnKey ? adapter.reply(await managerHookCheck(project, { kind: 'question', turnKey })) : allow;
    }
    const turn = adapter.turnEnd(payload);
    return turn ? adapter.reply(await managerHookCheck(project, { kind: 'turnEnd', ...turn })) : allow;
  } catch {
    return allow;
  }
}

type HookCheck = { kind: 'question'; turnKey: string } | { kind: 'turnEnd'; turnKey: string; lastMessage?: string; continued?: boolean };

/** The question or turn-end check for a manager terminal, from local files. Every harness shares one budget per turn.
 *  Inside the cockpit, `syncPlans` is the engine's sync, which also stops a file-withdrawn plan's workers. */
export async function managerHookCheck(project: { root: string; dir: string; manager: { id: string; workspace?: boolean } }, check: HookCheck,
  syncPlans?: () => Promise<unknown>): Promise<CheckDecision> {
  try {
    const dataDir = homeRecordsDir(project);
    await (syncPlans ?? (() => new ProjectManagerRecords(dataDir).syncFiles()))().catch(() => undefined);
    const input = { dataDir, managerId: project.manager.id, stateDir: join(project.dir, 'terminal', 'escalation'), turnKey: check.turnKey };
    return check.kind === 'question' ? questionCheck(input) : turnEndCheck({ ...input, lastMessage: check.lastMessage, continued: check.continued });
  } catch {
    return { allow: true };
  }
}

/** SessionStart: any Codex session in the home, a plain launch or a Start, asks the cockpit to adopt it. */
async function emitContext(): Promise<number> {
  const event = sessionEvent.safeParse(JSON.parse(await readStdin()));
  if (!event.success) return 0;
  const project = await terminalProject(event.data.cwd).catch(() => undefined);
  // Bring records.json up to date with the plan files; a failed sync still leaves the files readable.
  if (project?.project) await new ProjectManagerRecords(join(project.root, '.ai', 'cezar')).syncFiles().catch(() => undefined);
  return (await import('./codex-adopt.ts')).codexSessionStart(event.data);
}

const terminalExecutables = {
  codex: resolveCodexExecutable,
  claude: async () => (await import('../core/claude-cli-runner.ts')).resolveClaudeExecutable(),
  opencode: () => 'opencode',
};

async function runHarness(runner: keyof typeof terminalExecutables, args: string[], signal?: AbortSignal, env?: NodeJS.ProcessEnv) {
  const executable = await terminalExecutables[runner]();
  const child = spawn(executable, args, { stdio: 'inherit', signal, env });
  const [code, exitSignal] = await once(child, 'exit') as [number | null, NodeJS.Signals | null];
  return code ?? (exitSignal === 'SIGINT' ? 130 : 1);
}

export async function runTerminalCommand(args: string[]): Promise<number> {
  const [command, ...rest] = args;
  if (command === 'ordinary-codex') return runHarness('codex', rest);
  if (command === 'claude-bridge') return (await import('./claude-bridge.ts')).runClaudeBridge(rest);
  if (command === 'context') return emitContext();
  if (command === 'pretool' || command === 'stop') {
    const reply = await checkHook(command);
    if (reply.stdout) process.stdout.write(reply.stdout);
    if (reply.stderr) process.stderr.write(reply.stderr);
    return reply.exitCode;
  }
  if (command === 'tool') {
    const [root, generation, ...words] = rest;
    const env = root && generation && await terminalToolEnvironment(root, process.env, generation);
    if (!env) throw new Error('This terminal does not own the project.');
    const { runManagerCommand } = await import('./manager-cli.ts');
    return runManagerCommand(words, env);
  }
  if (command === 'shell') {
    const launcher = commandPrefix().map(shellQuote).join(' ');
    const bare = (runner: Exclude<keyof typeof terminalExecutables, 'codex'>) => `${runner}() {
  if [ "$#" -eq 0 ] && [ -t 0 ] && [ -t 1 ]; then
    ${launcher} manager terminal auto-${runner}
    return "$?"
  fi
  command ${runner} "$@"
}`;
    console.log(`codex() {
  if [ -t 0 ] && [ -t 1 ]; then
    case "\${1-}" in
      ''|--no-alt-screen|-s|--sandbox|--sandbox=*|-a|--ask-for-approval|--ask-for-approval=*|-m|--model|--model=*|-p|--profile|--profile=*|-c|--config|--config=*)
        ${launcher} manager terminal auto "$@"
        return "$?"
        ;;
    esac
  fi
  command codex "$@"
}
${bare('opencode')}
${bare('claude')}`);
    return 0;
  }
  if (!command || command === '--help') { console.log(help); return 0; }
  if (command === 'auto' && (!process.stdin.isTTY || !process.stdout.isTTY || !terminalRecoveryArgs(rest))) return runHarness('codex', rest);
  const insideAgent = process.env.CEZ_TASK_ID || process.env.CEZ_RUN_ID || process.env.CEZ_MANAGER_ID || process.env.CODEX_THREAD_ID || process.env.CLAUDECODE || process.env.OPENCODE_SESSION_ID;
  const found = !insideAgent && process.platform === 'linux' ? await terminalProject(process.cwd(), command === 'rollback' ? 'rollback' : undefined) : undefined;
  const project = found?.project ? found : undefined;
  if (command === 'auto-opencode' || command === 'auto-claude') {
    const runner = command === 'auto-claude' ? 'claude' : 'opencode';
    if (project && !rest.length && process.stdin.isTTY && process.stdout.isTTY
      && (project.manager.runner ?? (await loadConfig(project.root)).defaultRunner) === runner) {
      const origin = await localCockpitOrigin(process.env);
      const result = origin && await attachProjectTerminal(origin, project.manager.id, { shellRunner: runner }, false);
      if (typeof result === 'number') return result;
    }
    return runHarness(runner, rest);
  }
  if (command === 'rollback') {
    if (!project || rest.length) throw new Error('Run manager terminal rollback from its registered project root.');
    const { rollbackTerminal } = await import('./terminal-rollback.ts');
    await rollbackTerminal(project.manager.id, project.root, async () => {
      await configureTerminalHook(project.root, 'remove');
      await (await import('./opencode-reset.ts')).removeOpenCodeHook(project.root, join(project.dir, 'terminal'));
    });
    return 0;
  }
  if (command === 'install' || command === 'remove') {
    if (rest.length) throw new Error(help);
    // Removal also works after deactivation or unregistering.
    if (command === 'install' && !project) throw new Error('Open the registered root of an active autonomous project manager');
    const root = await realpath(process.cwd());
    const runner = project && (project.manager.runner ?? (await loadConfig(root)).defaultRunner);
    if (runner && runner !== 'codex' && (command === 'install' || !hasTerminalHook(root))) {
      const marker = terminalOptOutFile(root);
      if (command === 'install') await rm(marker, { force: true });
      else atomicWriteJsonSync(marker, { root });
      if (runner === 'opencode' || command === 'remove') await syncOpenCodeManagerSkills(root, command === 'install');
    } else {
      await configureTerminalHook(root, command);
    }
    if (command === 'remove') await (await import('./opencode-reset.ts')).removeOpenCodeHook(root);
    return 0;
  }
  const screen = command === 'screen';
  if (screen && (!project || project.manager.id !== rest[0] || !terminalRecoveryArgs(rest.slice(1)))) return 1;
  const recover = command === 'recover';
  if (command !== 'open' && command !== 'auto' && !screen && !recover) throw new Error(help);
  if (recover && (!project || rest.length !== 1 || !z.string().uuid().safeParse(rest[0]).success)) return 1;
  if (!project) return runHarness('codex', rest);
  const runner = project.manager.runner ?? (await loadConfig(project.root)).defaultRunner;
  if (runner !== 'codex') {
    if (command === 'auto') return runHarness('codex', rest);
    if (command !== 'open') return 1;
    if (rest.length) throw new Error('Codex launch options apply only to a Codex project manager.');
    if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('Open the project manager from an interactive terminal.');
    const origin = await localCockpitOrigin(process.env, project.manager.id);
    const result = origin && await attachProjectTerminal(origin, project.manager.id, runner === 'claude' ? { shellRunner: runner } : undefined, true);
    if (typeof result === 'number') return result;
    throw new Error(`Open Manager terminal in the local cockpit to see the available options for this ${runner} manager.`);
  }
  if (recover && !hasTerminalHook(project.root)) return 1;
  if ((command === 'auto' || screen) && !await configureTerminalHook(project.root, 'auto')) return screen ? 1 : runHarness('codex', rest);
  if ((command === 'auto' || command === 'open') && process.stdin.isTTY && process.stdout.isTTY && terminalRecoveryArgs(rest)) {
    if (command === 'auto' && liveTerminalOwner(project.dir)) return runHarness('codex', rest);
    if (command === 'open') await configureTerminalHook(project.root, 'install');
    const origin = await localCockpitOrigin(process.env, command === 'open' ? project.manager.id : undefined);
    if (origin) {
      const result = await attachProjectTerminal(origin, project.manager.id, { codexArgs: rest }, command === 'open');
      if (result === 'ordinary') return runHarness('codex', rest);
      if (result !== undefined) return result;
    }
  }
  let harnessEnv: NodeJS.ProcessEnv | undefined;
  const accountId = project.manager.agentProfile;
  if (accountId && accountId !== DEFAULT_AGENT_ACCOUNT_ID) {
    const { resolveProfileEnvForRoot } = await import('../workspace/agent-profiles.ts');
    const account = await resolveProfileEnvForRoot(undefined, 'codex', accountId);
    if (account.profile.id !== accountId) throw new Error('The Codex account selected for this manager is unavailable.');
    harnessEnv = { ...process.env, ...account.env };
  }
  const prior = recover ? terminalOwner(project.dir) : undefined;
  if (recover && (!prior?.recovery || prior.generation !== rest[0] || prior.root !== project.root
    || prior.projectId !== project.project.id || !terminalRecoveryArgs(prior.recovery.args))) return 1;
  if (command === 'open') await configureTerminalHook(project.root, 'install');
  const controller = new AbortController();
  const options = screen ? rest.slice(1) : rest;
  let owner;
  try {
    owner = await openCodexManager(project, options, prior, harnessEnv ?? process.env, () => controller.abort());
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ELOCKED') return recover || screen ? 0 : runHarness('codex', rest);
    throw error;
  }
  try {
    const [, exitCode] = await Promise.all([owner.ready, runHarness('codex', owner.program.args, controller.signal, harnessEnv)]);
    return exitCode;
  }
  finally { await owner.close(); }
}

export async function openCodexManager(project: ProjectTerminal,
  args: string[], prior: ReturnType<typeof terminalOwner>, env: NodeJS.ProcessEnv, onLost: () => void) {
  // A Codex manager's terminal lease names its main project; the Workspace manager has none.
  if (!project.project) throw new Error('The Workspace manager has no project terminal.');
  const projectId = project.project.id;
  if (prior && (!prior.recovery || prior.root !== project.root || prior.projectId !== projectId
    || !terminalRecoveryArgs(prior.recovery.args))) throw new Error('The saved Codex manager or account has changed.');
  const supplied = prior?.recovery?.args ?? args;
  const parsed = terminalRecoveryArgs(supplied);
  // A resumed thread keeps its saved permissions; Codex rejects them again on remote resume.
  const options = parsed && !prior ? managerCodexPermissions(parsed) : parsed ?? supplied;
  // A named native profile owns its model and effort. Explicit shell settings override manager defaults.
  if (!prior && (project.manager.model || project.manager.effort) && terminalRecoveryArgs(options)
    && !options.includes('--profile') && !options.includes('-p') && !agentModelsLocked(project.root)) {
    if (project.manager.model && !options.includes('-m') && !options.includes('--model')) options.push('--model', project.manager.model);
    if (project.manager.effort && !options.includes('-c')) options.push('-c', 'model_reasoning_effort="' + project.manager.effort + '"');
  }
  const resume = prior?.threadId ?? prior?.recovery?.resume;
  const savedArgs = terminalRecoveryArgs(options);
  const resolveSocket = async () => {
    const socket = await codexDaemonSocket('start', env);
    if (prior && socket !== prior.socket) throw new Error('The saved Codex manager or account has changed.');
    return socket;
  };
  const claim = claimTerminalOwner(project.dir, projectId, project.root, resolveSocket, onLost,
    savedArgs && { args: savedArgs, resume, policy: prior?.recovery?.policy }, prior?.generation);
  try {
    await writeCodexToolRule(project.root, await writeTerminalTool(project, claim.generation));
    let verifyResume = !!resume;
    const connection = await openCodexTerminalConnection(claim.ready, project.root, (id, policy) => {
      if (verifyResume && (id !== resume || !policy || policy !== prior?.recovery?.policy)) {
        onLost();
        return;
      }
      verifyResume = false;
      claim.bind(id, policy);
    }, claim.observeTurn, resume ? [...(prior?.threads ?? []), resume] : prior?.threads,
    cockpitQuestionMirror(() => localCockpitOrigin(process.env, project.manager.id), project.manager.id, claim.generation));
    const displayArgs = options[0] === '--no-alt-screen' ? ['--no-alt-screen'] : [];
    const launchArgs = resume ? [...displayArgs, 'resume', resume] : options;
    const program = { file: resolveCodexExecutable(env.CEZ_CODEX_BIN),
      args: ['--remote', 'unix://' + connection.path, '-C', project.root, ...launchArgs] };
    return { program, ready: claim.ready, close: async () => { try { await connection.close(); } finally { claim.close(); } } };
  } catch (error) { claim.close(); throw error; }
}

export { terminalOptOutFile } from './terminal-hook.ts';
