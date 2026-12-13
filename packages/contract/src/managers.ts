import { z } from 'zod';
import { MAX_SELECTED_ARTIFACTS, publishedArtifactIdSchema } from './artifacts.ts';
import { attachmentListSchema, runBudgetSchema } from './runs.ts';
import { agentStepSecretsSchema } from './workflows.ts';
import { createProjectInputSchema, projectListEntrySchema, registerProjectResponseSchema } from './projects.ts';
import { runnerSchema } from './runners.ts';
import { questionAboutSchema, questionCardReplaces, questionClosedSchema, questionStaleSchema } from './questions.ts';

/**
 * Managers (spec `.ai/specs/2026-10-31-managers.md`): global, long-lived agents the user talks to
 * instead of visiting each repository. Workspace-level, so every route here is single-mount under
 * `/api/v1/workspace/managers` and never scope-prefixed.
 */

const managerIdSchema = z.string().regex(/^[a-z0-9-]{1,64}$/);

export const managerIdParamSchema = z.object({ id: managerIdSchema });
/** `pasted-<seq>-<nonce>.<ext>`: the engine's own names, so a path param cannot climb out. */
export const managerAttachmentParamSchema = z.object({
  id: managerIdSchema,
  file: z.string().regex(/^pasted-[a-z0-9-]+\.[a-z0-9]+$/),
});
export const managerActionParamSchema = z.object({ id: managerIdSchema, actionId: z.string().min(1).max(64) });

const boundedId = z.string().min(1).max(200);
const runnerInput = z.string().max(64);
const modelInput = z.string().max(200);

export const managerTaskAgentSchema = z.object({
  runner: runnerSchema,
  /** Absent follows the task's account default; an id pins that exact account. */
  agentProfile: z.string().min(1).max(64).optional(),
  /** Optional default model to pass when this account starts or takes over a task. */
  model: z.string().min(1).max(200).optional(),
  /** Main accounts share new tasks; Backup ones are used in order (spec 2026-11-25-manager-task-routing).
   *  Absent on every entry = the original order: the manager's own runner, then list order. */
  role: z.enum(['main', 'backup']).optional(),
});
export type ManagerTaskAgent = z.infer<typeof managerTaskAgentSchema>;
export const managerTaskAgentsSchema = z.array(managerTaskAgentSchema).min(1).max(64).refine(
  (agents) => new Set(agents.map((agent) => JSON.stringify([agent.runner, agent.agentProfile]))).size === agents.length,
  'choose each agent account only once',
);

/** Backup accounts take new tasks once every Main is out of limits, or also, when set, while every
 *  Main already runs this many tasks ("Out of limits or busy"). Absent = out of limits only. */
export const managerTaskBusyAtSchema = z.number().int().min(1).max(64);

/** A task that runs out of limits mid-way: another listed account, the same agent only, or wait. Absent = `any`. */
export const managerTaskLimitSwitchSchema = z.enum(['any', 'same-agent', 'wait']);
export type ManagerTaskLimitSwitch = z.infer<typeof managerTaskLimitSwitchSchema>;

/** `all` follows the registry: a project added later is connected without touching the manager. */
export const managerProjectsSchema = z.union([z.literal('all'), z.array(z.string().min(1).max(200)).min(1).max(200)]);
export type ManagerProjects = z.infer<typeof managerProjectsSchema>;

/** What a manager may do to a repository. `read` starts only read-only tasks and proposes nothing. */
export const managerAccessSchema = z.enum(['read', 'write']);
export type ManagerAccess = z.infer<typeof managerAccessSchema>;

export const managerProjectAccessSchema = z.record(z.string().min(1).max(200), managerAccessSchema);

/** One project's access: its own, else the manager's, else write. */
export function managerAccessOf(
  manager: { access?: ManagerAccess | undefined; projectAccess?: Record<string, ManagerAccess> | undefined },
  projectId: string,
): ManagerAccess {
  return manager.projectAccess?.[projectId] ?? manager.access ?? 'write';
}

export const managerProjectsResponseSchema = z.object({
  projects: z.array(projectListEntrySchema.pick({
    id: true, name: true, root: true, status: true, forge: true, repoUrl: true, unregistered: true,
  }).extend({
    access: managerAccessSchema.nullable(),
    supervisors: z.array(z.object({ id: z.string(), name: z.string(), access: managerAccessSchema })),
  })),
});
export type ManagerProjectsResponse = z.infer<typeof managerProjectsResponseSchema>;

export const managerEffortSchema = z.enum(['low', 'medium', 'high']);
export type ManagerEffort = z.infer<typeof managerEffortSchema>;

/** A backup in the manager's agent chain: row #2–#4 (spec 2026-11-25-manager-agent-chain). */
export const managerBackupAgentSchema = z.object({
  runner: runnerSchema,
  /** Absent follows the runner's default account. */
  agentProfile: z.string().min(1).max(64).optional(),
  model: modelInput.optional(),
  effort: managerEffortSchema.optional(),
});
export type ManagerBackupAgent = z.infer<typeof managerBackupAgentSchema>;
export const MANAGER_BACKUPS_MAX = 3;
export const managerBackupsSchema = z.array(managerBackupAgentSchema).max(MANAGER_BACKUPS_MAX);

/** After a backup took over: back to #1 once it can answer, or only when the user switches. */
export const managerFailbackSchema = z.enum(['available', 'manual']);
export type ManagerFailback = z.infer<typeof managerFailbackSchema>;

/** Why the chain moved: a backup took over, or the manager went back to #1. */
export const managerAgentSwitchReasonSchema = z.enum(['usage-limit', 'held', 'auth', 'billing', 'missing-cli', 'back', 'manual']);
export type ManagerAgentSwitchReason = z.infer<typeof managerAgentSwitchReasonSchema>;

/** One row of the chain as the chat names it: `slot` 0 is #1. */
export const managerAgentRefSchema = z.object({
  slot: z.number().int().min(0).max(MANAGER_BACKUPS_MAX),
  runner: z.string(),
  profileId: z.string(),
  /** The account's display label, when it has one. */
  label: z.string().optional(),
  model: z.string().optional(),
});
export type ManagerAgentRef = z.infer<typeof managerAgentRefSchema>;

/** The watch check's cadence ("Chron" in the design). 0 = no watching. */
export const MANAGER_CRON_MINUTES = [0, 5, 15, 30, 60, 240, 1440] as const;
export const managerCronMinutesSchema = z.union([
  z.literal(0), z.literal(5), z.literal(15), z.literal(30), z.literal(60), z.literal(240), z.literal(1440),
]);
export const MANAGER_DEFAULT_CRON_MINUTES = 15;

/** A predefined job: a saved prompt the manager runs on its own cadence. */
export const managerJobSchema = z.object({
  id: z.string().min(1).max(64),
  name: z.string().trim().min(1).max(80),
  prompt: z.string().trim().min(1).max(20_000),
  everyMinutes: z.number().int().min(5).max(10_080),
  enabled: z.boolean(),
  lastRunAt: z.string().optional(),
});
export type ManagerJob = z.infer<typeof managerJobSchema>;

export const managerJobInputSchema = managerJobSchema.omit({ id: true, lastRunAt: true }).extend({
  id: z.string().min(1).max(64).optional(),
});

// ---- connectors (spec 2026-11-12-manager-connectors) -----------------------------------------

/** The `<server>` of an MCP tool name `mcp__<server>__<tool>`, e.g. `claude_ai_Google_Calendar`. */
export const managerConnectorKeySchema = z.string().regex(/^[A-Za-z0-9_-]{1,120}$/);
/** The bare `<tool>` of `mcp__<server>__<tool>`, e.g. `list_events`. */
export const managerConnectorToolSchema = z.string().regex(/^[A-Za-z0-9_-]{1,120}$/);

/** off = denied; read = read tools callable; write = read tools callable, write tools by approval card. */
export const managerConnectorLevelSchema = z.enum(['off', 'read', 'write']);
export type ManagerConnectorLevel = z.infer<typeof managerConnectorLevelSchema>;

/** One tool's effective permission: deny, an approval card per call, or callable without asking. */
export const managerConnectorToolModeSchema = z.enum(['deny', 'ask', 'allow']);
export type ManagerConnectorToolMode = z.infer<typeof managerConnectorToolModeSchema>;

export const managerConnectorGrantSchema = z.object({
  level: managerConnectorLevelSchema,
  /** Per-tool overrides by bare tool name; they win over the level's default for that tool. */
  tools: z.record(managerConnectorToolSchema, managerConnectorToolModeSchema).optional(),
});
export type ManagerConnectorGrant = z.infer<typeof managerConnectorGrantSchema>;

/** Keyed by connector; a connector it does not name is off. */
export const managerConnectorsSchema = z.record(managerConnectorKeySchema, managerConnectorGrantSchema);
export type ManagerConnectors = z.infer<typeof managerConnectorsSchema>;

// No `query`/`resolve`/`check` (they write: SQL `query`, `resolve_error`) and no `fetch` (an
// outbound HTTP request is an egress channel for connector data).
const READ_TOOL = /^(get|list|search|read|find|describe|download|lookup|view|show|count|suggest)(_|$)/i;

/** By name only: an unknown verb counts as write, so it is never callable without a grant that says so. */
export function managerConnectorToolKind(tool: string): 'read' | 'write' {
  return READ_TOOL.test(tool) ? 'read' : 'write';
}

/** The override if any, else off → deny; read → read tools allow; write → read allow, write ask. */
export function managerConnectorToolMode(grant: ManagerConnectorGrant | undefined, tool: string): ManagerConnectorToolMode {
  if (!grant || grant.level === 'off') return 'deny';
  const override = grant.tools?.[tool];
  if (override) return override;
  if (managerConnectorToolKind(tool) === 'read') return 'allow';
  return grant.level === 'write' ? 'ask' : 'deny';
}

/** A connector as the manager's last Claude session reported it (`system/init`). */
export const managerConnectorInfoSchema = z.object({
  key: managerConnectorKeySchema,
  /** Claude's own server name, e.g. `claude.ai Google Calendar`. */
  name: z.string(),
  /** Claude's status string: `connected`, `pending`, `failed`, `needs-auth`, … */
  status: z.string(),
  tools: z.array(z.object({
    name: managerConnectorToolSchema,
    /** By name: `get_*`/`list_*`/`search_*`/`read_*`… read; everything else write. */
    kind: z.enum(['read', 'write']),
    /** What this manager's grants make of it right now. */
    mode: managerConnectorToolModeSchema,
  })),
});
export type ManagerConnectorInfo = z.infer<typeof managerConnectorInfoSchema>;

export const managerConnectorsResponseSchema = z.object({
  /** False when the manager's runner cannot carry connectors (only Claude Code can). */
  available: z.boolean(),
  reason: z.string().optional(),
  /** When `servers` was last observed; absent = never (refresh to discover). */
  observedAt: z.string().optional(),
  servers: z.array(managerConnectorInfoSchema),
});
export type ManagerConnectorsResponse = z.infer<typeof managerConnectorsResponseSchema>;
/** A chip above the chat composer that sends its prompt. Only the user's own: there are no defaults. */
export const managerQuickPromptSchema = z.object({
  label: z.string().trim().min(1).max(24),
  prompt: z.string().trim().min(1).max(2_000),
});
export type ManagerQuickPrompt = z.infer<typeof managerQuickPromptSchema>;
export const MANAGER_QUICK_PROMPTS_MAX = 6;

/** Stable visual identities, independent of a manager's instructions and permissions. */
export const managerMascotSchema = z.enum([
  'base', 'builder', 'analyst', 'guardian', 'dispatcher', 'reviewer', 'automator', 'planner', 'scout',
]);
export type ManagerMascot = z.infer<typeof managerMascotSchema>;

/**
 * Settings → Manager (mobile spec, Confirmation setting): `false` drops the cockpit's confirmation
 * step for that action type. Absent means confirm. Never an autonomy setting: the card and its tap
 * remain, and the `decision` route is unchanged.
 */
const managerConfirmShape = {
  'merge-pr': z.boolean().optional(),
  'enable-automation': z.boolean().optional(),
  'add-job': z.boolean().optional(),
  'connector-call': z.boolean().optional(),
};
export const managerConfirmSchema = z.looseObject(managerConfirmShape);
export type ManagerConfirm = z.infer<typeof managerConfirmSchema>;
/** A manager's own answers: a plain object, so the route's wire type stays exact. */
export const managerOwnConfirmSchema = z.object(managerConfirmShape);

/** A user-allowed read-only shell pattern, `gh <group> <verb>`; the engine vets the verb. */
export const managerBashPatternSchema = z.string().regex(/^gh [a-z][a-z0-9-]{0,39} [a-z][a-z0-9-]{0,39}$/);
export const MANAGER_BASH_ALLOW_MAX = 32;

/** A Bash command the manager's policy refused, newest first in the summary. */
export const managerBashDenialSchema = z.object({
  command: z.string(),
  reason: z.string(),
  at: z.string(),
  count: z.number().int().min(1),
  /** The `gh <group> <verb>` pattern that would allow it, when the user may allow one. */
  suggestion: z.string().optional(),
});
export type ManagerBashDenial = z.infer<typeof managerBashDenialSchema>;

/** The user-owned definition, persisted in `~/.cezar/managers.json`. */
export const managerSchema = z.object({
  id: managerIdSchema,
  name: z.string().trim().min(1).max(80),
  /** What the manager is for. Becomes part of its system prompt. */
  instructions: z.string().max(20_000),
  /** Index into the cockpit's avatar set; stable across renames. */
  avatar: z.number().int().min(0).max(63),
  /** Absent on legacy managers, which retain their original avatar. */
  mascot: managerMascotSchema.optional(),
  projects: managerProjectsSchema,
  /** The Workspace manager: its home is the workspace folder, not a project. Absent = a project manager. */
  workspace: z.boolean().optional(),
  /** Every connected project's access unless `projectAccess` names it. Absent = write. */
  access: managerAccessSchema.optional(),
  projectAccess: managerProjectAccessSchema.optional(),
  runner: z.string().optional(),
  taskRunner: runnerSchema.optional(),
  taskAgents: managerTaskAgentsSchema.optional(),
  taskBusyAt: managerTaskBusyAtSchema.optional(),
  taskLimitSwitch: managerTaskLimitSwitchSchema.optional(),
  model: z.string().optional(),
  effort: managerEffortSchema.optional(),
  /** Agent account id ("Account" in the design); absent = the runner's default. */
  agentProfile: z.string().max(64).optional(),
  /** Rows #2–#4 of the agent chain; `runner`/`agentProfile`/`model`/`effort` above are #1. Absent = no failover. */
  backups: managerBackupsSchema.optional(),
  /** Absent = `available`. */
  failback: managerFailbackSchema.optional(),
  cronMinutes: managerCronMinutesSchema,
  /** false silences system notifications; the chat and unread dot stay. Absent = on. */
  notify: z.boolean().optional(),
  /** false: a followed task's status card still posts, but no turn follows it up. Absent = on. */
  followUp: z.boolean().optional(),
  /** claude.ai connectors and other MCP servers this manager may use. Absent = all off. */
  connectors: managerConnectorsSchema.optional(),
  /** Which approvals open a summary first; a type it does not name falls back to the global `managerConfirm`. */
  confirm: managerOwnConfirmSchema.optional(),
  /** Absent or empty: no chip row at all. */
  quickPrompts: z.array(managerQuickPromptSchema).max(MANAGER_QUICK_PROMPTS_MAX).optional(),
  /** `task cancel` and `task switch` may act on other tasks in connected write projects. Absent = own only. */
  cancelAnyTask: z.boolean().optional(),
  /** Autonomous mode: its merges, automation enables, jobs and connector calls run at once instead of
   *  waiting on an approval card, and its chat turns get the full toolset (no Bash policy, Edit and
   *  Write anywhere, permission prompts skipped on Claude). Scheduled checks stay read-only. Absent = off. */
  autonomous: z.boolean().optional(),
  /** Read-only `gh` patterns the user allowed beyond the built-in policy. Absent = none. */
  bashAllow: z.array(managerBashPatternSchema).max(MANAGER_BASH_ALLOW_MAX).optional(),
  jobs: z.array(managerJobSchema).max(32),
  /** Deactivated by the user (spec 2026-11-19-manager-deactivate): no checks, jobs, follow-ups or
   *  model calls until reactivated. Absent = active. */
  inactive: z.object({ since: z.string() }).optional(),
  /** The last reactivation: the floor every check and job due time counts from, so nothing overdue fires at once. */
  activeSince: z.string().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Manager = z.infer<typeof managerSchema>;

export const managerStatusSchema = z.enum(['idle', 'working', 'error', 'unknown']);
export type ManagerStatus = z.infer<typeof managerStatusSchema>;

/** A manager plus what the sidebar row and the chat header show. */
export const managerSummarySchema = managerSchema.extend({
  status: managerStatusSchema,
  turnControl: z.literal('terminal').optional(),
  /** The registered projects `projects` resolves to right now — `all` included. */
  connectedProjectIds: z.array(z.string()),
  lastActivityAt: z.string().optional(),
  /** One plain-text line for the sidebar row. */
  preview: z.string().optional(),
  /** Messages the manager produced since the user last opened this chat. */
  unread: z.number().int().min(0),
  /** Those of them it judged worth interrupting the user for. */
  important: z.number().int().min(0),
  /** The newest important message's one line, for a browser notification. */
  headline: z.string().optional(),
  pendingActions: z.number().int().min(0),
  /** Question cards still waiting for an answer. */
  pendingQuestions: z.number().int().min(0),
  /** Items held for the manager's session: delivered when one is open (spec 2026-12-08-terminal-only-managers). */
  waiting: z.number().int().optional(),
  /** The pinned model its agent cannot run, e.g. `Model gpt-6.2-sol isn't available on Claude`. */
  modelIssue: z.string().optional(),
  /** The manager's home folder: its main project's root, or the Workspace manager's folder. Absent without one. */
  home: z.string().optional(),
  /** The session holding the manager: a **Start** session in the cockpit's terminal, or one the owner started in their own
   *  terminal (`pid` its process). Absent when no session is open (spec 2026-12-08-terminal-only-managers rule 6). */
  session: z.object({ where: z.enum(['cockpit', 'external']), pid: z.number().int().positive().optional() }).optional(),
  /** `GET /workspace/managers` only: its approvals and questions Now still lists, after dismissals, snoozes
   *  and Probably done; Notify off keeps them (spec 2026-11-23-needs-you-triage). The notch reads this. */
  needsYou: z.object({ approvals: z.number().int().min(0), questions: z.number().int().min(0) }).optional(),
  lastCheckAt: z.string().optional(),
  /** Absent when `cronMinutes` is 0. */
  nextCheckAt: z.string().optional(),
  /** Spend across this manager's own turns. Excludes tasks it started: they bill to the task. */
  costUsd: z.number().min(0),
  /** `<projectId>/<runId>` of every task it started or follows, newest first (the Tasks table's manager facet). */
  followedTasks: z.array(z.string()),
  /** Recently refused Bash commands; absent when there are none. */
  bashDenials: z.array(managerBashDenialSchema).optional(),
  /** A backup is answering instead of #1. Absent = #1 (or no backups). */
  activeAgent: z.object({
    agent: managerAgentRefSchema,
    /** A `managerAgentSwitchReasonSchema` value. A plain string here: the summary rides every manager
     *  route, and the API type sits at the compiler's serialization limit. #1 is the manager's own fields. */
    reason: z.string(),
    since: z.string(),
    /** When #1 is expected to answer again: its usage-limit reset, or the next retry. */
    primaryBackAt: z.string().optional(),
  }).optional(),
});
export type ManagerSummary = z.infer<typeof managerSummarySchema>;

export const createManagerInputSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  instructions: z.string().max(20_000),
  projects: managerProjectsSchema,
  access: managerAccessSchema.optional(),
  projectAccess: managerProjectAccessSchema.optional(),
  runner: runnerInput.optional(),
  taskRunner: runnerSchema.optional(),
  taskAgents: managerTaskAgentsSchema.optional(),
  taskBusyAt: managerTaskBusyAtSchema.optional(),
  taskLimitSwitch: managerTaskLimitSwitchSchema.optional(),
  model: modelInput.optional(),
  effort: managerEffortSchema.optional(),
  agentProfile: z.string().max(64).optional(),
  backups: managerBackupsSchema.optional(),
  failback: managerFailbackSchema.optional(),
  cronMinutes: managerCronMinutesSchema.optional(),
  avatar: z.number().int().min(0).max(63).optional(),
  mascot: managerMascotSchema.optional(),
  connectors: managerConnectorsSchema.optional(),
  autonomous: z.boolean().optional(),
  cancelAnyTask: z.boolean().optional(),
});
export type CreateManagerInput = z.infer<typeof createManagerInputSchema>;

/** `null` clears an optional key back to its default. */
export const updateManagerInputSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  instructions: z.string().max(20_000).optional(),
  projects: managerProjectsSchema.optional(),
  access: managerAccessSchema.optional(),
  /** Replaces the whole map. */
  projectAccess: managerProjectAccessSchema.optional(),
  runner: runnerInput.nullable().optional(),
  taskRunner: runnerSchema.nullable().optional(),
  taskAgents: managerTaskAgentsSchema.nullable().optional(),
  taskBusyAt: managerTaskBusyAtSchema.nullable().optional(),
  /** `any` is the default; there is no `null` for it. */
  taskLimitSwitch: managerTaskLimitSwitchSchema.optional(),
  model: modelInput.nullable().optional(),
  effort: managerEffortSchema.nullable().optional(),
  agentProfile: z.string().max(64).nullable().optional(),
  /** Replaces the whole list; `null` or `[]` removes every backup. */
  backups: managerBackupsSchema.nullable().optional(),
  failback: managerFailbackSchema.nullable().optional(),
  /** Answer with #1 again from the next turn ("Switch back now"). */
  switchToPrimary: z.literal(true).optional(),
  cronMinutes: managerCronMinutesSchema.optional(),
  avatar: z.number().int().min(0).max(63).optional(),
  mascot: managerMascotSchema.optional(),
  notify: z.boolean().optional(),
  followUp: z.boolean().optional(),
  /** Replaces the whole map; applies from the next turn. */
  connectors: managerConnectorsSchema.optional(),
  /** Replaces the whole map. */
  confirm: managerOwnConfirmSchema.optional(),
  /** Replaces the whole list; `[]` removes every chip. */
  quickPrompts: z.array(managerQuickPromptSchema).max(MANAGER_QUICK_PROMPTS_MAX).optional(),
  cancelAnyTask: z.boolean().optional(),
  autonomous: z.boolean().optional(),
  /** Replaces the whole list; `[]` removes every pattern. */
  bashAllow: z.array(managerBashPatternSchema).max(MANAGER_BASH_ALLOW_MAX).optional(),
  /** Forget the refused-command log. */
  clearBashDenials: z.literal(true).optional(),
  jobs: z.array(managerJobInputSchema).max(32).optional(),
  /** false deactivates, true reactivates (spec 2026-11-19-manager-deactivate). */
  active: z.boolean().optional(),
  /** With `active: true`: run one forced check on reactivation (one model call). */
  catchUp: z.literal(true).optional(),
});
export type UpdateManagerInput = z.infer<typeof updateManagerInputSchema>;

export const managerListResponseSchema = z.object({ managers: z.array(managerSummarySchema) });
export type ManagerListResponse = z.infer<typeof managerListResponseSchema>;

// ---- chat ------------------------------------------------------------------

/** Why a turn ran. Only `chat` and `job` may act or propose; `watch` only reads. */
export const managerTurnKindSchema = z.enum(['chat', 'watch', 'job']);
export type ManagerTurnKind = z.infer<typeof managerTurnKindSchema>;

/** One tool call inside a turn — the rows behind "Ran 2 commands". */
export const managerCommandSchema = z.object({
  id: z.string(),
  tool: z.string(),
  /** A short human label, e.g. the shell command. */
  summary: z.string(),
  output: z.string().optional(),
  isError: z.boolean().optional(),
});
export type ManagerCommand = z.infer<typeof managerCommandSchema>;

/** What a manager may only PROPOSE: the user approves it in the chat, the server then does it. */
export const managerActionRequestSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('merge-pr'),
    projectId: boundedId,
    number: z.number().int().positive(),
    title: z.string().max(1000).optional(),
    method: z.enum(['merge', 'squash', 'rebase']).optional(),
    /** The reviewed head when supplied (refused if the PR moved), else stamped at proposal: a later push refuses, not merges. */
    headSha: z.string().max(200).optional(),
  }),
  z.object({
    type: z.literal('enable-automation'),
    projectId: boundedId,
    automationId: boundedId,
    name: z.string().max(1000).optional(),
    /** Stamped by the server at proposal, with what the card shows: an edit after it refuses. */
    revision: z.number().int().optional(),
    summary: z.string().max(20_000).optional(),
  }),
  z.object({
    type: z.literal('remove-artifact'),
    projectId: boundedId,
    artifactId: publishedArtifactIdSchema,
    label: z.string().max(200).optional(),
  }),
  z.object({
    type: z.literal('attach-project'),
    projectId: boundedId,
    access: managerAccessSchema.default('read'),
  }),
  z.object({
    type: z.literal('detach-project'),
    projectId: boundedId,
  }),
  z.object({
    type: z.literal('add-project'),
    target: z.string().trim().min(1).max(4096),
  }),
  /** A job runs unattended, so one the agent asks for waits for the user too. */
  z.object({
    type: z.literal('add-job'),
    name: z.string().trim().min(1).max(80),
    prompt: z.string().trim().min(1).max(20_000),
    everyMinutes: z.number().int().min(5).max(10_080),
  }),
  /** One connector write call; on approval the server runs exactly this call, nothing else. */
  z.object({
    type: z.literal('connector-call'),
    connector: managerConnectorKeySchema,
    tool: managerConnectorToolSchema,
    /** `any`, not `unknown`: hono serializes `unknown` to its own JSON type, so parity could never be exact (see transfer.ts). */
    args: z.record(z.string(), z.any()).refine((args) => JSON.stringify(args).length <= 50_000, 'args exceed 50000 characters of JSON'),
    /** Stamped by the server: Claude's server name, for the card. */
    connectorName: z.string().max(200).optional(),
  }),
]);
export type ManagerActionRequest = z.infer<typeof managerActionRequestSchema>;


/** `dismissed`: closed without a decision, by the user or because its PR is no longer open. */
export const managerActionStatusSchema = z.enum(['pending', 'running', 'done', 'rejected', 'failed', 'dismissed']);
export type ManagerActionStatus = z.infer<typeof managerActionStatusSchema>;

/** The questions of a `CEZ:ASK` line, the same shape a task's ask card shows. */
export const managerAskSchema = z.object({
  /** The card's stable name; re-asking with it replaces the older card (Questions inbox spec). */
  id: z.string().optional(),
  about: questionAboutSchema.optional(),
  questions: z.array(z.object({
    id: z.string().optional(),
    header: z.string(),
    question: z.string(),
    multiSelect: z.boolean().optional(),
    options: z.array(z.object({ label: z.string(), description: z.string().optional() })),
  })),
});
export type ManagerAsk = z.infer<typeof managerAskSchema>;

/** A file the user sent, served by `GET …/attachments/:file`. */
export const managerAttachmentSchema = z.object({
  file: z.string(),
  mediaType: z.string(),
  /** The user's own filename; a pasted screenshot has none. */
  name: z.string().optional(),
});
export type ManagerAttachment = z.infer<typeof managerAttachmentSchema>;

/** What a followed task's status card reports. */
export const managerTaskReportStateSchema = z.enum(['done', 'review', 'failed', 'needs-you', 'cancelled', 'budget']);
export type ManagerTaskReportState = z.infer<typeof managerTaskReportStateSchema>;

export const managerTaskSourceSchema = z.object({
  projectId: z.string(),
  runId: z.string(),
});
export type ManagerTaskSource = z.infer<typeof managerTaskSourceSchema>;

const managerMessageBase = {
  id: z.string(), seq: z.number().int().min(0), at: z.string(),
  /** Task context carried by the turn, independent of the model's wording. */
  sourceTasks: z.array(managerTaskSourceSchema).optional(),
};

/** What a deactivate or reactivate line carries; `reactivated` counts what happened while inactive. */
export const managerActivityNoticeSchema = z.object({
  change: z.enum(['deactivated', 'reactivated']),
  since: z.string().optional(),
  taskUpdates: z.number().int().min(0).optional(),
  automationReports: z.number().int().min(0).optional(),
  checksSkipped: z.number().int().min(0).optional(),
  jobRunsSkipped: z.number().int().min(0).optional(),
  catchUp: z.boolean().optional(),
});
export type ManagerActivityNotice = z.infer<typeof managerActivityNoticeSchema>;

/** One **Restart on <agent>** button: the agent and account a fresh session starts on. */
export const managerRestartOptionSchema = z.object({
  runner: z.enum(['claude', 'codex']),
  agentProfile: z.string().min(1).max(64).optional(),
  label: z.string(),
});
export type ManagerRestartOption = z.infer<typeof managerRestartOptionSchema>;

export const managerAgentLimitSchema = z.object({
  runner: z.enum(['claude', 'codex']),
  reason: z.enum(['usage-limit', 'auth']),
  /** When the usage limit resets, if the agent said. */
  until: z.string().optional(),
  options: z.array(managerRestartOptionSchema),
  /** The session runs in the owner's own terminal, which only they can close. */
  external: z.boolean().optional(),
});
export type ManagerAgentLimit = z.infer<typeof managerAgentLimitSchema>;

// ---- messages between managers (spec 2026-12-08-terminal-only-managers § Messages between managers) ----

/** Who sent a message between managers. The server sets it from the verified caller, never from the request. */
export const managerOriginSchema = z.object({
  managerId: z.string(),
  name: z.string(),
  /** The Workspace manager, acting for the client. */
  workspace: z.boolean(),
  /** Old messages carry how deep their chain was; nothing limits or sets it now. */
  hop: z.number().int().min(1).optional(),
});
export type ManagerOrigin = z.infer<typeof managerOriginSchema>;

export const MANAGER_WORKSPACE_PREFIX = 'From the Workspace manager, acting for the client:';

/** The fixed line a message between managers starts with. A name can never spell the Workspace prefix. */
export function managerOriginPrefix(origin: Pick<ManagerOrigin, 'name' | 'workspace'>): string {
  if (origin.workspace) return MANAGER_WORKSPACE_PREFIX;
  const name = origin.name.replace(/\s+/g, ' ').replace(/acting for the client/gi, '…').trim();
  return `From the ${name} manager (not the client):`;
}

/** A message between managers as the sender wrote it: its text without the prefix the server put first. */
export function managerOriginBody(text: string, origin: Pick<ManagerOrigin, 'name' | 'workspace'>): string {
  const prefix = `${managerOriginPrefix(origin)}\n\n`;
  return text.startsWith(prefix) ? text.slice(prefix.length) : text;
}

/** Messages are replaced in place by `id`, newest write wins; `seq` orders the chat. */
export const managerMessageSchema = z.discriminatedUnion('kind', [
  z.object({ ...managerMessageBase, kind: z.literal('user'), text: z.string(), attachments: z.array(managerAttachmentSchema).optional(),
    /** Sent by another manager (`cez manager say`), not typed by the client. `text` starts with its fixed prefix. */
    from: managerOriginSchema.optional(),
    /** With `from`: the recipient's reply that answered it, the last settled one of the turn that carried it. */
    answeredBy: z.string().optional(),
    terminalDelivery: z.object({
      status: z.enum(['queued', 'submitting', 'accepted', 'delivered', 'uncertain']),
      /** Absent while the message waits for a session (spec 2026-12-08-terminal-only-managers). */
      generation: z.string().optional(), threadId: z.string().optional(), receiptId: z.string().optional(),
    }).optional(),
  }),
  z.object({
    ...managerMessageBase,
    kind: z.literal('assistant'),
    nativeReplyHash: z.string().length(64).optional(),
    /** Markdown. `[[task:<projectId>/<runId>]]` and `[[pr:<projectId>/<number>]]` render as cards. */
    text: z.string(),
    turn: managerTurnKindSchema,
    jobName: z.string().optional(),
    streaming: z.boolean(),
    /** The chain row that wrote it; absent on replies from before the chain existed. */
    agent: managerAgentRefSchema.optional(),
    /** A usage limit or a rejected login ended it and a backup took the turn over. */
    cutOff: z.boolean().optional(),
    /** The manager's own judgement that this should interrupt the user. */
    important: z.boolean().optional(),
    headline: z.string().optional(),
    ask: managerAskSchema.optional(),
    nativeQuestion: z.literal(true).optional(),
    /** What the user answered; the next message they send answers an open card. */
    askAnswer: z.string().optional(),
    /** Closed without a card answer: dismissed, replaced, withdrawn, expired, or answered on its linked copy. */
    askClosed: questionClosedSchema.optional(),
    /** Suspected out of date: still open and counted, with the reason shown on the card. */
    askStale: questionStaleSchema.optional(),
    commands: z.array(managerCommandSchema),
    stopped: z.boolean().optional(),
    error: z.string().optional(),
    /** The turn failed because this agent account's login was rejected (spec 2026-11-18-inline-account-reconnect):
     *  the chat renders the reconnect card. Dropped once the turn is resumed. */
    authFailure: z.object({ provider: runnerSchema, profileId: z.string() }).optional(),
    /** Set when a reconnect re-ran this failed turn. */
    reconnectedAt: z.string().optional(),
    /** The account whose reconnect re-ran it (`authFailure` before the resume). */
    reconnectedFrom: z.object({ provider: runnerSchema, profileId: z.string() }).optional(),
    /** A provider usage limit ended this turn); the manager resumes it at this instant. Dropped once it does, or is cancelled. */
    resumeAt: z.string().optional(),
    costUsd: z.number().optional(),
    /** Posted by the server for a linked automation's run, with no model turn (`turn: 'job'`,
     *  `jobName` = the automation's name, so an older cockpit still renders it). */
    automationReport: z.object({
      projectId: z.string(),
      automationId: z.string(),
      runId: z.string(),
      outcome: z.enum(['success', 'failure']),
    }).optional(),
    /** Posted by the server when a task this manager follows settles or needs the user, with no
     *  model turn (`turn: 'watch'`, the card in `text`, so an older cockpit still renders it). */
    taskReport: z.object({
      projectId: z.string(),
      runId: z.string(),
      state: managerTaskReportStateSchema,
      /** Set when the run is a dispatched child: the followed root it belongs to. */
      rootRunId: z.string().optional(),
    }).optional(),
  }),
  z.object({
    ...managerMessageBase,
    kind: z.literal('action'),
    action: managerActionRequestSchema,
    /** The manager's reason, shown on the approval card. */
    reason: z.string().optional(),
    status: managerActionStatusSchema,
    /** The outcome sentence once it left `pending`. */
    result: z.string().optional(),
    /** Another manager decided it (the Workspace manager); absent when the client did. */
    decidedBy: z.object({ managerId: z.string(), name: z.string() }).optional(),
  }),
  /** A quiet system line: "Connected to meblohand", "Merged #12". */
  z.object({
    ...managerMessageBase,
    kind: z.literal('notice'),
    text: z.string(),
    /** Set on the deactivate and reactivate lines (spec 2026-11-19-manager-deactivate); `text` says the same for older cockpits. */
    activity: managerActivityNoticeSchema.optional(),
    /** Set when the agent chain moved; `text` says the same for older cockpits. */
    agentSwitch: z.object({
      from: managerAgentRefSchema,
      to: managerAgentRefSchema,
      reason: managerAgentSwitchReasonSchema,
      /** #1's usage-limit reset, when the provider named one. */
      until: z.string().optional(),
      /** What the new agent cannot do here: connectors and file writes are Claude-only. */
      lost: z.array(z.enum(['connectors', 'write'])).optional(),
      /** The account to reconnect when a rejected login caused it. */
      reconnect: z.object({ provider: runnerSchema, profileId: z.string() }).optional(),
    }).optional(),
    /** The manager's own agent hit a usage limit or lost its login (spec 2026-12-08-terminal-only-managers § Usage limit
     *  on the manager's own agent): one **Restart on <agent>** button per option. `text` says the same for older cockpits. */
    agentLimit: managerAgentLimitSchema.optional(),
  }),
]);
export type ManagerMessage = z.infer<typeof managerMessageSchema>;

/** Close rule "replaced" for manager cards; the one definition lives in `questions.ts`. */
export const askReplaces = (newer: ManagerAsk, older: ManagerAsk): boolean => questionCardReplaces(newer, older);

/** Unanswered, still-open question cards a later card replaces (`askReplaces`). Covers history written before
 *  the engine persisted `askClosed: replaced` (#2307). */
export function supersededAskIds(messages: readonly ManagerMessage[]): ReadonlySet<string> {
  const superseded = new Set<string>();
  const cards = [...messages]
    .filter((message): message is Extract<ManagerMessage, { kind: 'assistant' }> & { ask: ManagerAsk } => message.kind === 'assistant' && message.ask !== undefined)
    .sort((a, b) => a.seq - b.seq);
  cards.forEach((older, index) => {
    if (older.askAnswer !== undefined || older.askClosed !== undefined) return;
    if (cards.slice(index + 1).some((newer) => askReplaces(newer.ask, older.ask))) superseded.add(older.id);
  });
  return superseded;
}

export const managerMessagesQuerySchema = z.object({
  /** Page older history: only messages with a lower `seq`. */
  before: z.coerce.number().int().min(0).optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
  /** `1` keeps only `action` messages still waiting for the user; `before` and `limit` still apply. */
  pending: z.literal('1').optional(),
  /** `user` keeps only the user's own messages (the "your messages" list); `before` and `limit` still apply. */
  kind: z.literal('user').optional(),
});
export const managerMessagesResponseSchema = z.object({
  messages: z.array(managerMessageSchema),
  hasMore: z.boolean(),
});
export type ManagerMessagesResponse = z.infer<typeof managerMessagesResponseSchema>;

export const sendManagerMessageInputSchema = z
  .strictObject({
    text: z.string().trim().max(100_000),
    images: attachmentListSchema.optional(),
    // Sent from one question card: closes that card alone (absent, from the composer: every open card).
    askId: z.string().min(1).max(200).optional(),
    // A resend of a send that already landed answers the first result (relay incident 2026-11-15).
    idempotencyKey: z.string().uuid().optional(),
    // An inactive manager takes a message only when the user confirmed reactivating it (spec 2026-11-19-manager-deactivate).
    reactivate: z.literal(true).optional(),
  })
  .refine((input) => input.text !== '' || (input.images?.length ?? 0) > 0, {
    message: 'write a message or attach a file',
    path: ['text'],
  });
export type SendManagerMessageInput = z.input<typeof sendManagerMessageInputSchema>;

export const managerActionDecisionInputSchema = z.object({
  decision: z.enum(['approve', 'reject', 'dismiss']),
  /** With `dismiss`: only when the card's pull request is no longer open, else `409`. */
  onlyIfStale: z.boolean().optional(),
});
export type ManagerActionDecisionInput = z.infer<typeof managerActionDecisionInputSchema>;

export const managerOkResponseSchema = z.object({ ok: z.literal(true) });

/** `POST /workspace/managers/activity`: deactivate or reactivate every manager at once. */
export const managerActivityInputSchema = z.strictObject({ active: z.boolean() });
export type ManagerActivityInput = z.infer<typeof managerActivityInputSchema>;
/** The managers whose state changed; one already in that state is left alone. */
export const managerActivityResponseSchema = z.object({ ok: z.literal(true), changed: z.array(managerIdSchema) });
export type ManagerActivityResponse = z.infer<typeof managerActivityResponseSchema>;

// ---- Codex terminal questions (mirrored by the terminal proxy) ----------------

/** The terminal's native request ID: the tool call's item ID, or the JSON-RPC ID as text. */
export const managerTerminalRequestIdSchema = z.string().regex(/^[A-Za-z0-9._:-]{1,200}$/);
export const managerTerminalQuestionParamSchema = z.object({ id: managerIdSchema, requestId: managerTerminalRequestIdSchema });
export const managerTerminalQuestionQuerySchema = z.object({ generation: z.string().uuid() });
/** `POST /workspace/managers/:id/terminal-questions`. */
export const managerTerminalQuestionInputSchema = z.object({
  generation: z.string().uuid(),
  threadId: z.string().uuid(),
  requestId: managerTerminalRequestIdSchema,
  questions: managerAskSchema.shape.questions.min(1).max(20),
});
export type ManagerTerminalQuestionInput = z.infer<typeof managerTerminalQuestionInputSchema>;
export const managerTerminalQuestionResponseSchema = z.object({ cardId: z.string() });
/** Codex's `request_user_input` answers, keyed by question ID. */
export const managerTerminalAnswersSchema = z.record(z.string(), z.object({ answers: z.array(z.string()) }));
export type ManagerTerminalAnswers = z.infer<typeof managerTerminalAnswersSchema>;
/** `GET …/terminal-questions/:requestId/answer`: 200 with this, 204 while open, 410 once closed. */
export const managerTerminalAnswerResponseSchema = z.object({ answers: managerTerminalAnswersSchema });

/** `attachments` is what the server kept: the client's proof that nothing was dropped on the way. */
export const managerSendResponseSchema = z.object({ ok: z.literal(true), attachments: z.number().int().min(0) });

// ---- what the manager sees --------------------------------------------------

export const managerAttentionKindSchema = z.enum([
  'task-needs-you',
  'task-failed',
  'task-review',
  'task-finished',
  'task-stalled',
  'pr-ready',
  'pr-checks-failing',
  'pr-conflict',
  'pr-review-requested',
  'automation-failing',
]);
export type ManagerAttentionKind = z.infer<typeof managerAttentionKindSchema>;

export const managerAttentionItemSchema = z.object({
  /** Stable identity: the watch check speaks only about keys it has not reported yet. */
  key: z.string(),
  kind: managerAttentionKindSchema,
  projectId: z.string(),
  title: z.string(),
  detail: z.string().optional(),
  runId: z.string().optional(),
  number: z.number().int().optional(),
  url: z.string().optional(),
  since: z.string().optional(),
});
export type ManagerAttentionItem = z.infer<typeof managerAttentionItemSchema>;

export const managerSnapshotTaskSchema = z.object({
  runId: z.string(),
  title: z.string(),
  status: z.string(),
  workflow: z.string(),
  branch: z.string().optional(),
  parentRunId: z.string().optional(),
  /** Direct dispatched children; a big tree reads as its root. */
  childCount: z.number().int().min(0),
  additions: z.number().int().optional(),
  deletions: z.number().int().optional(),
  costUsd: z.number().optional(),
  lastActivityAt: z.string().optional(),
  /** `manager` when a manager's `task create` started it, else `user` (the cockpit, an automation, a parent task). */
  startedBy: z.enum(['manager', 'user']),
  /** The manager that started it. */
  startedByManager: z.string().optional(),
  runner: z.string().optional(),
  /** The model the run uses: the resolved identity when known, else what was asked for. */
  model: z.string().optional(),
  /** The model the agent reported actually running — what "auto" or an alias resolved to. */
  actualModel: z.string().optional(),
  effort: z.string().optional(),
  /** The pull request the task opened, else the one it declared it is about. */
  prNumber: z.number().int().optional(),
  prUrl: z.string().optional(),
  /** Why it was cancelled, and by whom, when `task cancel` said so. */
  cancelReason: z.string().optional(),
  cancelledBy: z.string().optional(),
  agentSwitch: z.string().optional(),
});
export type ManagerSnapshotTask = z.infer<typeof managerSnapshotTaskSchema>;

export const managerSnapshotPrSchema = z.object({
  number: z.number().int(),
  title: z.string(),
  author: z.string().optional(),
  url: z.string().optional(),
  draft: z.boolean().optional(),
  status: z.string().optional(),
  mergeable: z.boolean().optional(),
});
export type ManagerSnapshotPr = z.infer<typeof managerSnapshotPrSchema>;

export const managerSnapshotProjectSchema = z.object({
  projectId: z.string(),
  name: z.string(),
  available: z.boolean(),
  /** Why GitHub facts are absent; the rest of the project is still reported. */
  prsUnavailable: z.string().optional(),
  tasks: z.array(managerSnapshotTaskSchema),
  prs: z.array(managerSnapshotPrSchema),
});
export type ManagerSnapshotProject = z.infer<typeof managerSnapshotProjectSchema>;

/** An agent account this manager may start tasks on, with its usage-limit state. */
export const managerAccountStateSchema = z.object({
  runner: z.string(),
  /** Absent: the project's automatic account. */
  agentProfile: z.string().optional(),
  /** The resolved account id the limit is keyed on. */
  account: z.string(),
  label: z.string(),
  /** Set while the account waits out a usage limit, until this instant. */
  outOfLimitsUntil: z.string().optional(),
});
export type ManagerAccountState = z.infer<typeof managerAccountStateSchema>;
export const managerAgentsQuerySchema = z.object({ projectId: z.string().min(1).max(256) });
export const managerAgentsResponseSchema = z.object({ accounts: z.array(managerAccountStateSchema) });
export type ManagerAgentsResponse = z.infer<typeof managerAgentsResponseSchema>;

export const managerSnapshotSchema = z.object({
  generatedAt: z.string(),
  projects: z.array(managerSnapshotProjectSchema),
  attention: z.array(managerAttentionItemSchema),
  /** The accounts new tasks may use and whether each has capacity now. */
  accounts: z.array(managerAccountStateSchema).optional(),
});
export type ManagerSnapshot = z.infer<typeof managerSnapshotSchema>;

// ---- the tools a manager's agent calls (`cez manager …`) -----------------------

/**
 * A user's chat message the server copies into a task verbatim, so a long paste never travels
 * through the agent's shell or its output: `last` is the newest one of the turn, else its id.
 */
export const managerForwardRefSchema = z.union([z.literal('last'), z.string().min(1).max(64)]);

const forwardFields = {
  fromMessage: managerForwardRefSchema.optional(),
  /** The text really means a marker the placeholder guard refuses (`[transcript here]`, `PASTE`). */
  allowPlaceholder: z.boolean().optional(),
};

/** What a forward carried; `skipped` names attachments too large to travel with it. */
export const managerForwardedSchema = z.object({
  messageId: z.string(),
  chars: z.number().int().min(0),
  attachments: z.number().int().min(0),
  skipped: z.array(z.string()).optional(),
});
export type ManagerForwarded = z.infer<typeof managerForwardedSchema>;

/** A task's reasoning effort; the engine checks it against what the runner and model accept. */
export const managerTaskEffortSchema = z.enum(['low', 'medium', 'high', 'max']);
export type ManagerTaskEffort = z.infer<typeof managerTaskEffortSchema>;

export const managerCreateTaskInputSchema = z.object({
  projectId: boundedId,
  requestId: boundedId.optional(),
  /** Optional only when `fromMessage` carries the content. */
  task: z.string().trim().max(100_000).optional(),
  title: z.string().trim().min(1).max(200).optional(),
  workflow: boundedId.optional(),
  runner: runnerInput.optional(),
  agentProfile: z.string().min(1).max(64).optional(),
  model: modelInput.optional(),
  effort: managerTaskEffortSchema.optional(),
  dispatch: z.boolean().optional(),
  secrets: agentStepSecretsSchema.optional(),
  budget: runBudgetSchema.optional(),
  artifactIds: z.array(publishedArtifactIdSchema).max(MAX_SELECTED_ARTIFACTS).optional(),
  ...forwardFields,
}).refine((input) => Boolean(input.task) || input.fromMessage !== undefined, {
  message: 'write an objective or forward a message (fromMessage)',
  path: ['task'],
});
export type ManagerCreateTaskInput = z.infer<typeof managerCreateTaskInputSchema>;

export const managerCreateTaskResponseSchema = z.object({
  projectId: z.string(),
  runId: z.string(),
  forwarded: managerForwardedSchema.optional(),
  /** A flag the project's own settings overrode, said in one line (e.g. `--dispatch` in a trunk-based project). */
  notice: z.string().optional(),
  /** The agent the task runs on and why it was picked. */
  agent: z.object({
    runner: z.string(),
    agentProfile: z.string().optional(),
    account: z.string(),
    label: z.string(),
    reason: z.string(),
    /** Every allowed account is out of limits: the task waits in the queue until this instant. */
    queuedUntil: z.string().optional(),
  }).optional(),
  /** An explicit account that is out of limits, naming an allowed one with capacity. */
  warning: z.string().optional(),
});
export type ManagerCreateTaskResponse = z.infer<typeof managerCreateTaskResponseSchema>;

export const managerTaskMessageInputSchema = z.object({
  projectId: boundedId,
  runId: boundedId,
  /** Optional only when `fromMessage` carries the content. */
  text: z.string().trim().max(100_000).optional(),
  /** Only for a finished task, which the message continues on this model and effort. */
  model: modelInput.optional(),
  effort: managerTaskEffortSchema.optional(),
  /** Only for a finished task: continue it in a new session with no prior conversation. */
  freshContext: z.boolean().optional(),
  skill: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}$/).optional(),
  ...forwardFields,
}).refine((input) => Boolean(input.text) || input.fromMessage !== undefined, {
  message: 'write a message or forward one (fromMessage)',
  path: ['text'],
});
export type ManagerTaskMessageInput = z.infer<typeof managerTaskMessageInputSchema>;

export const managerTaskAnswerInputSchema = z.strictObject({
  projectId: boundedId,
  runId: boundedId,
  requestId: boundedId,
  text: z.string().trim().min(1).max(4000),
  reason: z.string().trim().min(1).max(300).optional(),
});
export type ManagerTaskAnswerInput = z.infer<typeof managerTaskAnswerInputSchema>;

/** `follow: false` unfollows. A manager hears about the tasks it created without this. */
export const managerFollowTaskInputSchema = z.object({
  projectId: boundedId,
  runId: boundedId,
  follow: z.boolean().optional(),
});
export type ManagerFollowTaskInput = z.infer<typeof managerFollowTaskInputSchema>;

export const managerFollowTaskResponseSchema = z.object({ projectId: z.string(), runId: z.string(), following: z.boolean() });
export type ManagerFollowTaskResponse = z.infer<typeof managerFollowTaskResponseSchema>;

export const managerTaskMessageResponseSchema = z.object({
  ok: z.literal(true),
  steeringId: z.string().optional(),
  forwarded: managerForwardedSchema.optional(),
  /** How a flag was applied, e.g. antigravity's `effort max -> <model>`. */
  notice: z.string().optional(),
});
export type ManagerTaskMessageResponse = z.infer<typeof managerTaskMessageResponseSchema>;

/** `cez manager task cancel`: the run and every task it dispatched. Worktree and branch stay. */
export const managerCancelTaskInputSchema = z.object({
  projectId: boundedId,
  runId: boundedId,
  reason: z.string().trim().min(1).max(2000).optional(),
});
export type ManagerCancelTaskInput = z.infer<typeof managerCancelTaskInputSchema>;

export const managerFinishTaskInputSchema = managerCancelTaskInputSchema.pick({ projectId: true, runId: true });
export type ManagerFinishTaskInput = z.infer<typeof managerFinishTaskInputSchema>;

export const managerCancelTaskResponseSchema = z.object({
  runId: z.string(),
  /** Whether the run itself was stopped; a task that already settled is left as it was. */
  cancelled: z.boolean(),
  status: z.string(),
  /** Dispatched descendants that were live and are cancelled now. */
  children: z.array(z.string()),
});
export type ManagerCancelTaskResponse = z.infer<typeof managerCancelTaskResponseSchema>;

export const managerTaskBudgetInputSchema = z.object({ projectId: boundedId, runId: boundedId, budget: runBudgetSchema });
export type ManagerTaskBudgetInput = z.infer<typeof managerTaskBudgetInputSchema>;

export const managerRetryTaskInputSchema = z.object({
  projectId: boundedId,
  runId: boundedId,
  runner: runnerInput.optional(),
  agentProfile: z.string().min(1).max(64).optional(),
  model: modelInput.optional(),
  effort: managerTaskEffortSchema.optional(),
});
export type ManagerRetryTaskInput = z.infer<typeof managerRetryTaskInputSchema>;

export const managerSwitchTaskInputSchema = managerRetryTaskInputSchema.refine(
  (input) => Boolean(input.runner || input.agentProfile || input.model || input.effort),
  { message: 'choose a runner, account, model or effort' },
);
export type ManagerSwitchTaskInput = z.infer<typeof managerSwitchTaskInputSchema>;

/**
 * `POST /workspace/managers/:id/connect-terminal`: joins the manager's open terminal, or opens one (**Start**). `fresh`
 * starts a new conversation; `resume` is **Continue last conversation**. Without either, a Codex lease left by a
 * cockpit restart is recovered, as before.
 */
export const managerConnectTerminalInputSchema = z.object({
  codexArgs: z.array(z.string().max(200)).max(32).optional(),
  shellRunner: z.enum(['opencode', 'claude']).optional(),
  experimentalClaude: z.literal(true).optional(),
  fresh: z.literal(true).optional(),
  resume: z.literal(true).optional(),
});
export type ManagerConnectTerminalInput = z.infer<typeof managerConnectTerminalInputSchema>;

/** `POST /workspace/managers/:id/restart-on`: end the session and start a fresh one on this agent through **Start**. */
export const managerRestartOnInputSchema = z.object({
  runner: z.enum(['claude', 'codex']),
  agentProfile: z.string().min(1).max(64).optional(),
});
export type ManagerRestartOnInput = z.infer<typeof managerRestartOnInputSchema>;
/** The summary after the switch. `opened: false` with `note`: the agent switched but Start opened no session. */
export const managerRestartOnResponseSchema = managerSummarySchema.extend({
  opened: z.boolean().optional(),
  note: z.string().optional(),
});
export type ManagerRestartOnResponse = z.infer<typeof managerRestartOnResponseSchema>;

/** A manager named by id, by name (any case), or as `project:<id>`: the manager whose main project it is. */
const managerTargetSchema = z.string().trim().min(1).max(200);

/** `POST /workspace/managers/:id/say`: `:id` is the sender. */
export const managerSayInputSchema = z.strictObject({
  target: managerTargetSchema,
  text: z.string().trim().min(1).max(100_000),
});
export type ManagerSayInput = z.infer<typeof managerSayInputSchema>;
/** `queued`: no session took it yet, or it waits behind an earlier message to the same manager; `note` says which. */
export const managerSayResponseSchema = z.object({ messageId: z.string(), queued: z.boolean(), note: z.string().optional() });
export type ManagerSayResponse = z.infer<typeof managerSayResponseSchema>;

/** `GET /workspace/managers/:id/messages-of`: the messages between `:id` and the target, both ways. */
export const managerTargetQuerySchema = z.object({
  target: managerTargetSchema,
  limit: z.coerce.number().int().min(1).max(200).optional(),
});
export const managerExchangeEntrySchema = z.object({
  messageId: z.string(),
  at: z.string(),
  /** Manager names. */
  from: z.string(),
  to: z.string(),
  /** The sender's own words, without the fixed prefix. */
  text: z.string(),
  /** The recipient's reply that settled a message, not a message itself. */
  reply: z.boolean(),
});
export type ManagerExchangeEntry = z.infer<typeof managerExchangeEntrySchema>;
export const managerExchangeResponseSchema = z.object({ messages: z.array(managerExchangeEntrySchema), hasMore: z.boolean() });
export type ManagerExchangeResponse = z.infer<typeof managerExchangeResponseSchema>;

/** `GET /workspace/managers/:id/managers`: every manager, as another manager sees it. */
export const managerOverviewEntrySchema = z.object({
  id: z.string(),
  name: z.string(),
  workspace: z.boolean(),
  /** The folder its session lives in; absent when its main project is missing. */
  home: z.string().optional(),
  mainProject: z.string().optional(),
  projects: z.array(z.string()),
  sessionOpen: z.boolean(),
  /** Items held for its session. */
  waiting: z.number().int().min(0),
  pendingCards: z.array(z.object({ actionId: z.string(), type: z.string(), summary: z.string() })),
});
export type ManagerOverviewEntry = z.infer<typeof managerOverviewEntrySchema>;
export const managerOverviewResponseSchema = z.object({ managers: z.array(managerOverviewEntrySchema) });
export type ManagerOverviewResponse = z.infer<typeof managerOverviewResponseSchema>;

export const managerProposeActionInputSchema = z.object({
  action: managerActionRequestSchema,
  reason: z.string().max(2000).optional(),
});
export type ManagerProposeActionInput = z.infer<typeof managerProposeActionInputSchema>;

export const managerProposeActionResponseSchema = z.object({
  actionId: z.string(),
  status: managerActionStatusSchema,
  /** Older waiting cards for the same PR or automation this proposal closed as `dismissed`. */
  replaced: z.array(z.string()).optional(),
  /** Other managers whose chats already wait on a card for the same PR or automation. */
  alsoWaitingIn: z.array(z.string()).optional(),
  /** An autonomous manager's action ran at once: what it did, or why it failed. */
  result: z.string().optional(),
});

export const managerTaskDetailQuerySchema = z.object({
  projectId: boundedId,
  runId: boundedId,
});
export const managerTaskDetailSchema = z.object({
  task: managerSnapshotTaskSchema,
  /** The tail of the task's assistant text — what the manager quotes back. */
  lastMessage: z.string().optional(),
  openQuestion: z.object({ requestId: z.string(), managerMayAnswer: z.boolean() }).optional(),
  waitingForCi: z.object({ pr: z.number(), headSha: z.string(), deadline: z.string() }).optional(),
  steering: z.array(z.object({
    id: z.string(),
    status: z.enum(['queued', 'delivered', 'failed']),
    reason: z.string().optional(),
  })).optional(),
  children: z.array(managerSnapshotTaskSchema),
});
export type ManagerTaskDetail = z.infer<typeof managerTaskDetailSchema>;

// ---- live events ------------------------------------------------------------

/** `manager-change` on `/workspace/events`: a row changed, or `deleted` with only the id. */
export const managerChangeEventSchema = z.object({
  id: z.string(),
  manager: managerSummarySchema.optional(),
  deleted: z.boolean().optional(),
});
export type ManagerChangeEvent = z.infer<typeof managerChangeEventSchema>;

/** `manager-message` on `/workspace/events`: one message created or replaced. */
export const managerMessageEventSchema = z.object({ managerId: z.string(), message: managerMessageSchema });
export type ManagerMessageEvent = z.infer<typeof managerMessageEventSchema>;

/**
 * `manager-delta` on `/workspace/events`: a streaming reply grew. Its text is the previous text cut
 * at `offset` plus `append`; `commands`, when present, replaces the list. A reply that changes in
 * any other way, settles, or doubles in length since the last full frame is a `manager-message`.
 */
export const managerDeltaEventSchema = z.object({
  managerId: z.string(),
  messageId: z.string(),
  offset: z.number().int().min(0),
  append: z.string(),
  commands: z.array(managerCommandSchema).optional(),
});
export type ManagerDeltaEvent = z.infer<typeof managerDeltaEventSchema>;

// ---- memory (spec 2026-11-21-manager-short-sessions-and-memory § 2.1) ----------------------

/** What every new manager session starts from: small on purpose, so a size budget, not a log. */
export const MANAGER_MEMORY_LIMITS = { entries: 40, bytes: 6144, text: 280, why: 200 } as const;
export const managerMemoryKindSchema = z.enum(['preference', 'feedback', 'decision', 'pointer']);
export type ManagerMemoryKind = z.infer<typeof managerMemoryKindSchema>;
export const managerMemoryKeySchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/, 'a key is 1–64 lowercase letters, digits or dashes');
export const managerMemoryEntrySchema = z.object({
  key: managerMemoryKeySchema,
  kind: managerMemoryKindSchema,
  text: z.string().trim().min(1).max(MANAGER_MEMORY_LIMITS.text),
  why: z.string().trim().min(1).max(MANAGER_MEMORY_LIMITS.why).optional(),
  updatedAt: z.string(),
  source: z.enum(['user', 'manager', 'import']),
});
export type ManagerMemoryEntry = z.infer<typeof managerMemoryEntrySchema>;
export const managerMemoryResponseSchema = z.object({
  entries: z.array(managerMemoryEntrySchema),
  limits: z.object({ entries: z.number().int(), bytes: z.number().int() }),
  /** Size of the block every new session's system prompt carries. */
  usedBytes: z.number().int().nonnegative(),
});
export type ManagerMemoryResponse = z.infer<typeof managerMemoryResponseSchema>;
export const managerMemoryParamSchema = z.object({ id: managerIdSchema, key: managerMemoryKeySchema });
export const putManagerMemoryInputSchema = z.object({
  kind: managerMemoryKindSchema,
  text: z.string().trim().min(1).max(MANAGER_MEMORY_LIMITS.text),
  why: z.string().trim().max(MANAGER_MEMORY_LIMITS.why).optional(),
  /** Who wrote it: the cockpit sends `user`, `cez-manager memory set` sends `manager`. Required,
   *  so a write is never credited to the user by default. */
  source: z.enum(['user', 'manager']),
});
export type PutManagerMemoryInput = z.infer<typeof putManagerMemoryInputSchema>;

/** Workspace-only commands (spec 2026-12-08-terminal-only-managers rule 9). In each, `:id` is the caller, which must be
 *  the Workspace manager; the body never names it. */
/** `POST /workspace/managers/:id/start-manager`: opens the target's session through **Start**. */
export const managerStartInputSchema = z.strictObject({ target: managerTargetSchema });
export type ManagerStartInput = z.infer<typeof managerStartInputSchema>;
/** `already-running`: a session was open, none was opened. `not-started`: Start opened none, and `note` says why. */
export const managerStartResponseSchema = z.object({
  status: z.enum(['started', 'already-running', 'not-started']),
  manager: managerSummarySchema,
  note: z.string().optional(),
});
export type ManagerStartResponse = z.infer<typeof managerStartResponseSchema>;
/** `POST /workspace/managers/:id/decide-other`: approves or rejects another manager's card through `decision`'s path. */
export const managerDecideOtherInputSchema = z.strictObject({
  managerId: managerTargetSchema,
  actionId: z.string().trim().min(1).max(200),
  decision: z.enum(['approve', 'reject']),
  /** Why it was rejected; refused with `approve`. */
  reason: z.string().trim().min(1).max(2000).optional(),
}).refine((input) => input.decision === 'reject' || input.reason === undefined, { message: '--reason goes with reject only' });
export type ManagerDecideOtherInput = z.infer<typeof managerDecideOtherInputSchema>;
export const managerDecideOtherResponseSchema = z.object({ status: managerActionStatusSchema, result: z.string().optional() });
export type ManagerDecideOtherResponse = z.infer<typeof managerDecideOtherResponseSchema>;
/** `POST /workspace/managers/:id/create-project`: `POST /projects/create`'s body, strict. */
export const managerCreateProjectInputSchema = z.strictObject(createProjectInputSchema.shape);
export type ManagerCreateProjectInput = z.infer<typeof managerCreateProjectInputSchema>;
/** The registered project, and `managerId` of the manager automatic creation gave it, when it made one. */
export const managerCreateProjectResponseSchema = registerProjectResponseSchema.extend({ managerId: z.string().optional() });
export type ManagerCreateProjectResponse = z.infer<typeof managerCreateProjectResponseSchema>;
