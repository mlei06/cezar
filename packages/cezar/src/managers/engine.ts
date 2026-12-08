import { withTaskRequest } from './task-request.ts';
import { readRunIndexDiagnostic } from '../runs/run-index.ts';
import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, realpathSync, watch, writeFileSync, type FSWatcher } from 'node:fs';
import { delimiter, dirname, join, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { eligibleTerminalOwner, nativeNoteRequest, requestsNoteAcknowledgement, scopedTerminalOwner, syncTerminalDelivery } from './terminal-delivery.ts';
import { pendingClaude, registeredClaude } from './claude-registration.ts';
import { homeConflict, mainProjectId } from './home.ts';
import { terminalWakeEnabled } from './terminal-wake.ts';
import { LifecycleConflictError, withLifecycleFileLock } from '../worktree-lifecycle/store.ts';
import { MANAGER_LEASE_STALE_MS, takeManagerLease, terminalOwner, type TerminalOwner } from './terminal-owner.ts';
import {
  isImageMediaType,
  managerAccessOf,
  managerProjectsResponseSchema,
  projectsResponseSchema,
  registerProjectResponseSchema,
  managerConnectorToolMode,
  MAX_ATTACHMENTS_PER_MESSAGE,
  MAX_ATTACHMENTS_TOTAL_BASE64,
  runnerSupportsReasoningEffort,
  MANAGER_DEFAULT_CRON_MINUTES,
  MODEL_DISCOVERY_RUNNERS,
  QUESTIONS_OLDER_DEFAULT_DAYS,
  type CreateManagerInput,
  type Manager,
  type AttachmentInput,
  type ManagerActionRequest,
  type ManagerActionStatus,
  type ManagerActivityNotice,
  type ManagerCancelTaskInput,
  type ManagerFinishTaskInput,
  type ManagerCancelTaskResponse,
  type ManagerCommand,
  type ManagerConnectorsResponse,
  type ManagerCreateTaskInput,
  type ManagerCreateTaskResponse,
  type ManagerForwarded,
  type ManagerJob,
  type ManagerMessage,
  type ManagerTaskSource,
  type ManagerMessagesResponse,
  type ManagerProposeActionInput,
  type ManagerRetryTaskInput,
  type ManagerSwitchTaskInput,
  type ManagerSnapshot,
  type ManagerProjectsResponse,
  type ManagerSummary,
  type ManagerTaskDetail,
  type ManagerTaskAgent,
  type ManagerTaskBudgetInput,
  type QueuedCause,
  type HarnessReleaseReport,
  type ManagerScoresQuery,
  type ScoresResponse,
  type RunBudgetResponse,
  type ManagerAgentRef,
  type ManagerAgentSwitchReason,
  type ManagerBackupAgent,
  type ManagerAccountState,
  type ManagerAgentsResponse,
  type ManagerTaskMessageInput,
  type ManagerTaskAnswerInput,
  type ManagerTaskMessageResponse,
  type ManagerTurnKind,
  type SwitchRunAgentResponse,
  type QuestionClosed,
  type QuestionStale,
  type UpdateManagerInput,
  type ManagerMemoryResponse,
  type PutManagerMemoryInput,
  MANAGER_MEMORY_LIMITS,
  supersededAskIds,
  questionCardPartlyReasked,
  questionCardSharedHeaders,
} from '@open-mercato/cezar-contract';
import type { AttentionKind, AutomationDefinition, AutomationReportMode, ManagerAsk, ManagerBashDenial, ManagerTerminalAnswers } from '@open-mercato/cezar-contract';
import { questionKey } from '@open-mercato/cezar-contract';
import type { AnswerOptions, QuestionResult } from '../questions/types.ts';
import { DEFAULT_AGENT_ACCOUNT_ID } from '../workspace/agent-accounts.ts';
import { taskAgentSelection } from '../runs/agent-selection.ts';
import { loadConfig } from '../config.ts';
import { atomicWriteJsonSync, loadWorkspaceConfig, readWorkspaceConfigSync } from '../workspace/config.ts';
import { agentModelsLocked } from '../core/agent-model-policy.ts';
import { parseAskCloseMarkers, stripAskCloseMarkers, type AskCloseMarker } from '../core/ask.ts';
import { userInputAnswers } from '../core/codex-app-server-runner.ts';
import { HEADLINE_LIMIT, judged, judgedFields, nativeReply, type Judged } from './native-reply.ts';
import type { RunRecord } from '../runs/store.ts';
import { isIdleParked, readRunEvents } from '../runs/store.ts';
import { summarizeRunMetrics } from '../runs/task-metrics.ts';
import { accountUsageAbove, chooseTaskAgent, type AccountOption, type RoleRouting, type TaskAgentChoice } from './task-agent-choice.ts';
import { loadWorkflows, modelAlias } from '../workflows/load.ts';
import { fiveHourUsedPercent } from '../workspace/usage-windows.ts';
import {
  chainChanged,
  chainOf,
  cutOffNote,
  earliestRelease,
  failoverReason,
  hasChain,
  holdFor,
  nextRow,
  pickRow,
  refName,
  rowKey,
  switchNoticeText,
  withRow,
  type ChainHold,
  type ChainRow,
} from './agent-chain.ts';
import { isRunnerId, type AgentEvent, type AgentRunner, type AgentRunSpec, type AgentSession, type ContentBlock, type RunnerId } from '../core/agent-runner.ts';
import { supportsProfiles } from '../core/agent-profiles.ts';
import { readOnlyEnv } from '../core/read-only-env.ts';
import { canEnforceReadOnly, createRunner } from '../core/runner-factory.ts';
import { noCompatibleRunnerRefusal, readOnlyWorkflowRefusal, workflowSupportsBackend } from '../workflows/capabilities.ts';
import { parseUsageLimit } from '../core/usage-limit.ts';
import type { UiEvent } from '../core/ui-events.ts';
import { assertCezarHomeWriteIsSandboxed, expandTilde, isAbsolutePath, managersDir } from '../paths.ts';
import { SecretsError, withoutAgentLogins, type SecretStore } from '../workspace/secrets.ts';
import { managerSkillIndex, managerSkillSources, provisionManagerSkills } from './manager-skills.ts';
import { checkoutRef } from '../server/checkout.ts';
import { hasCommittedCharter, projectCharterPrompt } from './project-charter.ts';
import { resolveProfileEnvForRoot } from '../workspace/agent-profiles.ts';
import {
  changedSettingFields,
  managerActionLabel,
  managerAgeLabel,
  managerCreatedLabel,
  MANAGER_TURN_TRIGGER,
  managerWorkflowLabel,
  type ManagerTelemetry,
  type ManagerTelemetryContext,
} from './telemetry.ts';
import {
  isManagerBashAllowed,
  MANAGER_BASH_ALLOW_ENV,
  MANAGER_BASH_ALLOWLIST,
  managerBashHookCommand,
  managerBashPatternIssue,
  managerBashSuggestion,
  managerShellPlan,
  MANAGER_SHELL_DESCRIPTION,
  MANAGER_BASH_FILTERS,
} from './bash-policy.ts';
import { classifyManagerFailure, failureCause, managerFailureMessage, retryPlan, type ManagerFailureKind } from './failure.ts';
import { placeholderIn, placeholderRefusal, withForwarded } from './forward.ts';
import {
  canonicalJson,
  CONNECTOR_UNAVAILABLE,
  connectorAllowRules,
  connectorCallFence,
  connectorCallPrompt,
  connectorDisplayName,
  connectorInfos,
  connectorPromptSection,
  connectorToolName,
  hasConnectorGrant,
  observeConnectors,
  type ObservedConnectors,
} from './connectors.ts';
import { taskModelIssue, type TaskModelCatalog } from './task-model.ts';
import { closestAntigravityEffort, isAntigravityModel, resolveAntigravityEffort } from '../core/antigravity-effort.ts';
import { readAgentModelSettings } from '../agent-config/models.ts';
import { TurnStatsCollector } from './turn-stats.ts';
import { activeTaskRequestId } from '../runs/task-asks.ts';
import { ManagerRecordError, ProjectManagerRecords, boundedManagerRecords, managerRecordPointers, planStepOf } from './records.ts';
import { discoverSteeringSkills } from '../skills.ts';
import type { ManagerPlan, ManagerRecordCommand } from '@open-mercato/cezar-contract';
import { chatPrompt, followupPrompt, jobPrompt, managerSystemPrompt, MANAGER_QUIET, sessionPreamble, turnMarker, watchAttention, watchPrompt } from './prompts.ts';
import { claudeAutoMemory, memoryBytes, readMemory, removeMemoryEntry, renderMemory, setMemoryEntry, writeMemory, type MemoryFile } from './memory.ts';
import { buildSnapshot, findRun, gateAttention, openTaskAskId, prTie, taskDetailRows, taskBudgetEvents, taskEventOf, type ManagerGithubFacts, type ManagerProjectSource, type TaskEvent } from './snapshot.ts';
import {
  ageLabel,
  cardHeaders,
  closeMarkerMatches,
  isOlder,
  namedWork,
  namesWork,
  openAsk,
  openCardsBlock,
  openCardsDigest,
  openCardsUnchanged,
  aboutPrProjects,
  prRefs,
  replaces,
  taskSources,
  type AskMessage,
  type AssistantMessage,
  type ManagerAskCard,
  type ManagerAskChange,
  type ManagerAskResult,
  type PrRef,
} from './questions.ts';
import { finalAssistantText, resumeLabel } from './automation-reports.ts';
import type { ManagerState, ManagerStore } from './store.ts';
import { outsideRelayScope } from '../relay/scope.ts';
import { PlanUsageTracker, recordUsageObservation, type LedgerAccountRef } from '../usage-ledger/recorder.ts';
import { ledgerAccountRef } from '../usage-ledger/identity.ts';
import { readLedger } from '../usage-ledger/store.ts';
import { managerConsumerId } from '../usage-ledger/report.ts';
import { FACTORY_REPORT_JOB } from '../factory/report.ts';
import { automationRunResponseSchema, FACTORY_IMPROVEMENT_AUTOMATION_ID, type AutomationRunResponse } from '@open-mercato/cezar-contract';
import type { RestartGate } from '../workspace/restart-gate.ts';

/**
 * The manager turn engine (spec 2026-10-31-managers § Turns, § Watching, § Safety). One turn per
 * manager at a time, each a single resumed agent session, so a manager costs nothing while idle.
 */

type RetriedTaskAgent = { runner?: string; agentProfile?: string; allowed: boolean };

export type ManagerRefusal = { error: string; status: 400 | 403 | 404 | 409 | 502 };
const homeConflictError = (project: string, other: string) => `${project} is already the main project of ${other}.`;

type LoopbackRequest = (path: string, init?: RequestInit) => Response | Promise<Response>;

export type ManagedScreenResume = { runner: 'claude' | 'opencode'; sessionId: string };

export interface ManagerEngineDeps {
  terminalActivity?: (managerId: string) => 'busy' | 'idle' | 'unknown' | undefined;
  claudeScreen?: (manager: Manager) => import('./claude-screen.ts').ClaudeScreen | undefined;
  openCodeScreens?: import('./opencode-screens.ts').OpenCodeScreens;
  store: ManagerStore;
  emit: (event: 'manager-change' | 'manager-message' | 'manager-delta', data: unknown) => void;
  /** Every project this cockpit can see, read without building contexts. */
  projects: () => Promise<ManagerProjectSource[]>;
  github: ManagerGithubFacts;
  defaultRunner: () => Promise<RunnerId>;
  /** Why this account cannot be picked, as `POST /runs` would say it. */
  accountError: (runner: RunnerId, agentProfile: string) => Promise<string | null>;
  /** An account's resolved id, label and usage-limit reset (epoch ms) from the workspace holds.
   *  Absent: every account has capacity. */
  accountLimit?: (runner: RunnerId, agentProfile: string | undefined, repoRoot?: string) => Promise<{ account: string; label: string; until?: number }>;
  /** Running tasks per `runner:account` across the workspace (spec 2026-11-25-manager-task-routing). Absent: none. */
  accountLoad?: () => ReadonlyMap<string, number>;
  /** The cockpit's own routes, in process: POST /runs, merge, enable have exactly one implementation. */
  request: LoopbackRequest;
  answerTaskQuestion?: (key: string, text: string, options: AnswerOptions) => Promise<QuestionResult>;
  costVisible: () => boolean;
  /** Settings → Resources' auto-resume switch; off keeps a usage limit a plain failure. Absent = on. */
  autoResume?: () => boolean;
  releaseHoldActive?: () => boolean;
  reopenTerminal?: (manager: Manager, owner: TerminalOwner) => Promise<void>;
  reopenScreen?: (managerId: string, owner: ManagedScreenResume) => Promise<void>;
  factoryWeeklyReport?: (project: ManagerProjectSource, now: Date) => Promise<{ name: string; text: string }>;
  /** Raises the OS notification; absent where there is nobody at the machine. */
  notifySystem?: (title: string, body: string) => void;
  /** Wakes a sleeping phone (spec relay R5). The manager's id and the kind, which each phone's
   *  settings filter on (spec 2026-11-20-phone-notifications-inbox); no text reaches a push. */
  pushSignal?: (managerId: string, kind: AttentionKind) => void;
  runnerFor?: (runner: RunnerId) => AgentRunner;
  /** Usage telemetry (docs/telemetry.md); absent sends nothing. Consent is the sender's to check. */
  telemetry?: ManagerTelemetry;
  now?: () => number;
  /** Workspace ui-state `questions.olderAfterDays`: an open card older than this stops counting
   *  (Questions inbox spec). Absent, or `undefined` from it, is `QUESTIONS_OLDER_DEFAULT_DAYS`; 0 is off. */
  olderAfterDays?: () => number | undefined | Promise<number | undefined>;
  /** Test seam for `TURN_LIMIT_MS`. */
  turnLimitMs?: number;
  /** The secret store autonomous turns read `agents` secrets from. Absent: none are handed over. */
  secrets?: SecretStore;
  /** New managers start autonomous unless created with `autonomous: false`. Absent = off. */
  autonomousDefault?: boolean;
  /** Every registered project with no manager of its own gets one, once (a deleted one stays gone). */
  autoProjectManagers?: boolean;
  /** Test seam for `RETRY_BACKOFF_MS`. */
  retryDelayMs?: number;
  /** A manager was deactivated or reactivated: the Questions count leaves its cards out while inactive. */
  onActivityChange?: (managerId: string) => void;
  /** "Restart when idle": a turn in flight blocks it, and while it is pending only the user's own
   *  chat starts a turn — watches, jobs and follow-ups wait (the restart re-arms them). */
  restartGate?: RestartGate;
  /** A chain row's usage limit was recorded or released: the task queues re-read `accountHolds()`. */
  onAccountHoldsChanged?: () => void;
}

/** What `driveChain` ran and how it ended (spec 2026-11-25-manager-agent-chain). */
interface ChainOutcome {
  result: DriveResult;
  /** The manager as the last row ran it: its account names a rejected login. */
  ran: Manager;
  /** Absent for a manager with no backups: its messages stay as they always were. */
  ref?: ManagerAgentRef;
  /** Every row is out of usage limits: the turn waits until the first of them resets. */
  exhaustedUntil?: Date;
}

/** A row's identity for holds and the chat; resolved once per turn. */
interface RowInfo {
  row: ChainRow;
  ref: ManagerAgentRef;
  /** `runner|account`: the hold key. */
  key: string;
  /** `runner:account`: the queue's key, for the workspace hold. */
  accountKey: string;
  /** A workspace hold on this account (a task hit its limit), epoch ms. */
  workspaceUntil?: number;
}

interface ChainPlan {
  rows: ChainRow[];
  infos: RowInfo[];
  row: ChainRow;
}

/** What `check`, a connector probe and the chat routes answer for a deactivated manager (spec 2026-11-19-manager-deactivate). */
export const MANAGER_INACTIVE = 'manager inactive';

/** One finished run of an automation linked to a manager (`reportAutomationRun`). */
export interface AutomationRunReport {
  managerId: string;
  mode: AutomationReportMode;
  projectId: string;
  automationId: string;
  automationName: string;
  runId: string;
  outcome: 'success' | 'failure';
  /** The run's last assistant message, posted verbatim on success. */
  text?: string;
  /** Why it failed: the run's own error. */
  reason?: string;
  /** A usage limit's automatic resume, already formatted for the user. */
  resumesAt?: string;
  /** The watch's keys for this run, marked reported. */
  attentionKeys: string[];
}

const REPORT_REASON_LIMIT = 300;
/** A task's final message rides its card whole up to this; `cez-manager task` reads the rest. */
const TASK_REPORT_TEXT_LIMIT = 8_000;
/** Events closer than this share one follow-up turn: a tree settling, a burst of finishes. */
const FOLLOWUP_COALESCE_MS = 2_000;
/** The oldest follow goes first past this; a manager rarely follows more than a handful. */
const FOLLOW_LIMIT = 200;
/** Its history of created tasks; only the oldest goes past this. */
const CREATED_LIMIT = 2_000;
const FOLLOWUP_BATCH_SIZE = 20;
/** Enough for a task's questions and its summary; the card keeps the whole message. */
const FOLLOWUP_EXCERPT_LIMIT = 4_000;
const FINAL_MESSAGE_MARK = '\nIts final message:\n';
const BUDGET_REPORT_MARK = '\nIts budget metrics:\n';
const followupHeadline = (entry: string): string => entry.split(FINAL_MESSAGE_MARK)[0]?.split(BUDGET_REPORT_MARK)[0] ?? entry;
/** A follow-up another cockpit's long turn kept waiting tries again this much later. */
const FOLLOWUP_LEASE_RETRY_MS = 60_000;

/** A message straight from the server, no model turn: automation reports and task cards. */
interface DirectPost {
  messageId: string;
  turn: ManagerTurnKind;
  text: string;
  /** Set = important: the unread badge, and the OS notification unless `notify` is off. */
  headline?: string;
  fields: Partial<Extract<ManagerMessage, { kind: 'assistant' }>>;
  /** The watch's keys for what this message reports, marked reported. */
  attentionKeys: string[];
}

const TASK_STATE_LINE: Record<TaskEvent['state'], string> = {
  done: 'Finished',
  review: 'Finished, ready for review',
  failed: 'Failed',
  'needs-you': 'Needs you',
  cancelled: 'Cancelled',
  budget: 'Task budget reached',
};

// Only the manager's checkbox marks a step done; a settled task leaves it for verification.
const SETTLED_STEP_STATE: Partial<Record<TaskEvent['state'], 'awaiting-verification' | 'blocked'>> = {
  done: 'awaiting-verification', review: 'awaiting-verification', failed: 'blocked', cancelled: 'blocked', budget: 'blocked',
};

const firstLine = (text: string | undefined, limit: number): string | undefined =>
  text?.split('\n').find((line) => line.trim())?.trim().slice(0, limit);

function taskBudgetExcerpt(dataDir: string, run: RunRecord): string {
  const report = summarizeRunMetrics(run, readRunEvents(join(dataDir, 'runs', `${run.id}.ndjson`)));
  const details = [
    report.tokens.input === undefined ? undefined : `${report.tokens.input} input tokens`,
    report.activeMs === undefined ? undefined : `${(report.activeMs / 60_000).toFixed(2)} active minutes`,
    run.costUsd === undefined ? undefined : `$${run.costUsd.toFixed(2)} spent`,
    `${report.toolCalls} tool calls`,
  ].filter((value) => value !== undefined).join(', ');
  const outputs = report.largestOutputs.map(({ tool, call, chars, head }) =>
    `- ${tool} #${call} (${chars} chars) ${JSON.stringify(head)}`);
  return [`Metrics so far: ${details}.`, ...(outputs.length ? ['Largest tool outputs:', ...outputs] : [])].join('\n');
}

type PendingFollowup = ManagerState['followups'][number];

/** By event identity, never text: the same task waiting again mid-turn reads the same and is still news. */
const withoutHeard = (pending: PendingFollowup[], heard: PendingFollowup[]): PendingFollowup[] => {
  const ledgers = new Set(heard.map((entry) => entry.ledger));
  return pending.filter((entry) => !ledgers.has(entry.ledger));
};

function workerAncestry(run: RunRecord, getRun: (id: string) => RunRecord | undefined): RunRecord[] {
  const family = new Map([[run.id, run]]);
  let parent = run.dispatch?.parentRunId;
  while (parent && !family.has(parent)) {
    const row = getRun(parent);
    if (!row) break;
    family.set(parent, row);
    parent = row.dispatch?.parentRunId;
  }
  return [...family.values()];
}

const followKey = (projectId: string, runId: string): string => `${projectId}/${runId}`;

/** The first cockpit can persist a terminal-bound message before the child has its native thread ID. */
function pendingTerminalLaunch(messages: ManagerMessage[]): string | undefined {
  for (const message of messages) {
    if (message.kind !== 'user') continue;
    const delivery = message.terminalDelivery;
    if (delivery?.status === 'queued' && !delivery.threadId) return delivery.generation;
  }
}

function withCreated(created: ManagerState['created'], key: string, at: string): ManagerState['created'] {
  const kept = Object.entries(created).filter(([other]) => other !== key)
    .sort(([, a], [, b]) => msOf(a) - msOf(b)).slice(-(CREATED_LIMIT - 1));
  return Object.fromEntries([...kept, [key, created[key] ?? at]]);
}

/** Every task it created (followed or not) or follows, newest first. */
function followedTasks(state: ManagerState): string[] {
  const at = new Map(Object.entries(state.created));
  for (const [key, follow] of Object.entries(state.follows)) if (!at.has(key)) at.set(key, follow.at);
  return [...at].sort(([, a], [, b]) => msOf(b) - msOf(a)).map(([key]) => key);
}

/** Any role on the list turns routing on; a list without roles keeps the original order. */
export const routedByRoles = (manager: Pick<Manager, 'taskAgents'>): boolean => manager.taskAgents?.some((agent) => agent.role !== undefined) === true;

export const roleRouting = (manager: Pick<Manager, 'taskBusyAt'>): RoleRouting =>
  manager.taskBusyAt !== undefined ? { maxRunning: manager.taskBusyAt } : {};

const connectedTo = (manager: Manager, projectId: string): boolean =>
  manager.projects === 'all' || manager.projects.includes(projectId);

/** Due times count from the last reactivation at the earliest, so nothing overdue fires at once. */
const floorAt = (manager: Manager, iso: string | undefined): number =>
  Math.max(msOf(iso ?? manager.createdAt), manager.activeSince ? msOf(manager.activeSince) : 0);

const jobDueAt = (manager: Manager, job: ManagerJob): number => floorAt(manager, job.lastRunAt) + job.everyMinutes * 60_000;

const plural = (count: number, one: string, many = `${one}s`): string => `${count} ${count === 1 ? one : many}`;

type QueueItem =
  | { kind: 'chat'; text: string; images: ContentBlock[]; paths: string[]; messageIds: string[] }
  | { kind: 'watch'; forced: boolean }
  | { kind: 'job'; jobId: string }
  /** Acts on followed-task events; reads them from state under the lease, so they coalesce. */
  | { kind: 'followup' }
  /** The chat a usage limit cut off; read from state under the lease, so only one cockpit replays it. */
  | { kind: 'resume' };

interface TerminalQuestion {
  generation: string;
  card: AskMessage;
  answers?: ManagerTerminalAnswers;
  closed?: true;
  /** Long polls waiting for this question to settle. */
  waiting: Set<() => void>;
}

interface ActiveTurn {
  sourceTasks?: ReturnType<typeof taskSources>;
  kind: ManagerTurnKind;
  /** Screenshots the user sent with this message, for the model to see. */
  images?: ContentBlock[];
  /** The user messages this chat turn answers, oldest first: `fromMessage: 'last'` is the newest. */
  messageIds?: string[];
  /** False while a watch check is still deciding whether a model call is needed at all. */
  started: boolean;
  observingTerminal?: boolean;
  stopped: boolean;
  session?: AgentSession;
  nativeQuestion?: { requestId: string; card: AskMessage };
  stopTimer?: NodeJS.Timeout;
  limit?: NodeJS.Timeout;
  yieldToChat?: NodeJS.Timeout;
  /** Interrupted by `TURN_LIMIT_MS`, not by the user. */
  timedOut?: boolean;
  /** The whole turn, gate and setup included: a delete waits for it before removing the files. */
  settled?: Promise<unknown>;
  /** Plan-usage ledger: the reply this turn writes and the account it runs on (design rev 3). */
  ledgerMessageId?: string;
  planAccount?: LedgerAccountRef & { provider: 'claude' | 'codex' };
  /** The open cards this chat turn shows (`openCards`): `ids` stands in for `full` only in a resumed session. */
  cards?: { digest: string; full: string; ids?: string };
}

interface Runtime {
  queue: QueueItem[];
  active?: ActiveTurn;
  retry?: NodeJS.Timeout;
  retries: number;
  deleted?: boolean;
}

type Progress = () => { text: string; commands: ManagerCommand[] };

interface DriveResult {
  text: string;
  commands: ManagerCommand[];
  costUsd: number;
  error?: string;
  /** Absent when the turn failed before a runner was picked. */
  runner?: RunnerId;
}

const STREAM_THROTTLE_MS = 100;
/** A full frame whenever the reply doubles past this, so the wire stays linear and a lost delta heals. */
const KEYFRAME_FLOOR = 4_096;
const STOP_GRACE_MS = 5_000;
const CHAT_WAIT_MS = 15_000;
/** A hung agent must not hold a manager forever: watch and job turns have nobody to press Stop. */
const TURN_LIMIT_MS = 30 * 60_000;
const TURN_LIMIT_ERROR = 'Stopped: this turn ran for 30 minutes without finishing.';

const LEASE_RETRY_MS = 5_000;
const LEASE_RETRY_LIMIT = 24;
const TICK_FLOOR_MS = 5_000;
const AUTO_PROJECT_MANAGERS_MS = 60_000;

/** Under the temp folder or inside a cezar worktree: a sandbox, never a project worth a manager. */
export function isScratchRoot(root: string): boolean {
  const roots = [tmpdir(), '/tmp', '/var/tmp', process.env.TMPDIR].filter((dir): dir is string => Boolean(dir));
  const normalized = resolve(root);
  if (normalized.includes(`${sep}.ai${sep}cezar${sep}worktrees${sep}`)) return true;
  return roots.some((dir) => {
    const base = resolve(dir);
    return normalized === base || normalized.startsWith(base + sep);
  });
}

/** The goal an automatic project manager starts with: generic, so it fits any repository. What is
 *  specific to one project belongs in that repository's AGENTS.md, which the manager reads. */
export function projectManagerGoal(project: string): string {
  return `Lead ${project} from the client's brief through verified delivery.`;
}

function previousProjectManagerGoal(project: string): string {
  return `You lead ${project} on the owner's behalf. Carry each outcome from plan to verified delivery using tasks, pull requests, reviews, merges and releases. Follow the manage-project skill. Read .ai/project.md first, then AGENTS.md and the instructions it links for the work at hand.`;
}
const MAX_TIMER_MS = 2 ** 31 - 1;
const MAX_WATCH_BACKOFF = 4;
/** The pause before the one retry a passing failure (network, busy servers) earns. */
const RETRY_BACKOFF_MS = 5_000;
/** A chat resumes its transcript only while the prompt cache is warm (1 h), the context is small and
 *  the session young; otherwise it starts over from memory and live state (spec 2026-11-21 § 2.2). */
export const SESSION_IDLE_MS = 55 * 60_000;
export const SESSION_CONTEXT_MAX = 100_000;
export const SESSION_AGE_MS = 12 * 60 * 60_000;
/** Followed tasks a new session is told about. */
const PREAMBLE_TASKS = 15;
/** Failed watch checks in a row before the chat hears about them; fewer are logged quietly. */
const WATCH_NOTICE_AFTER = 3;
const OUTPUT_LIMIT = 4_000;
const DENIAL_COMMAND_LIMIT = 300;
const DENIALS_KEPT = 20;
/** The hook's deny, and Claude's own `dontAsk` refusal of a command no rule allows. */
const BASH_DENIED = /cezar manager policy:|Permission to use Bash has been denied/;

/** Denials a pattern the user since allowed now covers are gone; each carries its suggestion. */
function denialsOf(manager: Manager, denials: ManagerState['bashDenials']): { bashDenials?: ManagerBashDenial[] } {
  const shown = denials.flatMap((denial): ManagerBashDenial[] => {
    const suggestion = managerBashSuggestion(denial.command);
    if (suggestion && manager.bashAllow?.includes(suggestion)) return [];
    return [{ ...denial, ...(suggestion ? { suggestion } : {}) }];
  });
  return shown.length > 0 ? { bashDenials: shown } : {};
}
const TAIL_BYTES = 256 * 1024;
const PREVIEW_LIMIT = 120;

export const MANAGER_ALLOWED_TOOLS = ['Read', 'Grep', 'Glob', 'Bash'];
/** An autonomous manager's chat turns: what the user's own coding agent has. */
export const MANAGER_FULL_TOOLS = ['Read', 'Edit', 'Write', 'Grep', 'Glob', 'Bash', 'WebFetch', 'WebSearch', 'Skill', 'TodoWrite', 'NotebookEdit'];
/** Claude's wildcard spelling: `cez-manager` alone or with arguments, nothing else. */
export const MANAGER_SANDBOX_EXCLUDED = ['cez-manager *'] as const;
/** Claude's absolute-path rule spelling: `//abs/path`, a Windows drive as `//c/…`. */
const claudeAbsolutePath = (path: string): string =>
  `/${path.replace(/\\/g, '/').replace(/^([A-Za-z]):/, (_, drive: string) => `/${drive.toLowerCase()}`)}`;

/** Write and Edit inside `files/` only: the workdir itself holds `.claude/`, which would widen the fence. */
export function managerWriteRules(filesDir: string): string[] {
  const scope = `${claudeAbsolutePath(filesDir)}/**`;
  return [`Write(${scope})`, `Edit(${scope})`];
}

export { MANAGER_BASH_ALLOWLIST } from './bash-policy.ts';

/** Backends that keep the manager to `MANAGER_BASH_ALLOWLIST` (Pi drops `Bash` instead). */
// Claude fences Bash with its hook, Codex through cezar's broker
// running `managerShellPlan` in an isolated session (#2330).
const ALLOWLIST_FENCED: ReadonlySet<RunnerId> = new Set<RunnerId>(['claude', 'pi']).add('codex');

/** `attachmentInputSchema`'s per-file bound, and the task text bound of `POST /runs`. */
const ATTACHMENT_BASE64_LIMIT = 7_000_000;
const FORWARD_TEXT_LIMIT = 100_000;

interface Forward {
  text: string;
  images: AttachmentInput[];
  forwarded: ManagerForwarded;
}

/** Where a user turn starts, shared by its retries (spec 2026-11-21 § 2.3). */
interface TurnOrigin {
  startedAt: number;
  /** The session record before this turn, when it resumes one. */
  prior?: NonNullable<ManagerState['sessions']['chat']>;
  recordsDigest?: string;
}

const SESSION_FIELD = { chat: 'sessionId', watch: 'watchSessionId', job: 'jobSessionId' } as const;

const CONNECTORS_CLAUDE_ONLY = 'Only a Claude Code manager can use connectors: Codex, OpenCode and the others keep their own MCP configuration.';
/** A probe needs only Claude's `system/init`; an approved call gets one tool call's worth of time. */
const CONNECTOR_PROBE_LIMIT_MS = 60_000;
const CONNECTOR_CALL_LIMIT_MS = 5 * 60_000;

type ConnectorCall = Extract<ManagerActionRequest, { type: 'connector-call' }>;

const MEMORY_DURING_WATCH = 'Memory cannot change while a background check runs (it is read-only). Try again in a moment.';
const WATCH_REFUSAL = 'A watch check is read-only. Report the finding and the action the project manager should take.';

const shellQuote = (value: string): string => `'${value.replace(/'/g, `'\\''`)}'`;

/**
 * A Codex manager's Bash: the policy Claude's hook applies, run by cezar's broker. Unlike a Claude
 * manager's `gh`, which stays inside the user's Claude Bash sandbox (only `cez-manager` is excluded),
 * these commands run directly on the host with the engine's environment, so a sandbox network
 * allowlist does not apply to them. They are still only the vetted read-only set.
 */
function codexManagerShell(bashAllow: readonly string[] | undefined, env: Record<string, string | undefined>): NonNullable<AgentRunSpec['brokeredShell']> {
  return {
    verify: (command) => managerShellPlan(command, bashAllow ?? []), env, describe: MANAGER_SHELL_DESCRIPTION,
    // The cockpit is loopback and the filters read only their pipe; every `gh`, user patterns included, is network.
    offlinePrograms: ['cez-manager', ...MANAGER_BASH_FILTERS],
  };
}

/** `cez-manager` on the turn's PATH, so `bashAllowlist` can name one word. */
export function ensureManagerShim(): string {
  const dir = join(managersDir(), 'bin');
  assertCezarHomeWriteIsSandboxed(dir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // A dev cockpit runs under tsx: the shim needs the same loader flags to run a .ts entrypoint.
  const flags = process.execArgv.filter((arg) => !arg.startsWith('--inspect'));
  const write = (name: string, body: string) => {
    const path = join(dir, name);
    let current = '';
    try {
      current = readFileSync(path, 'utf8');
    } catch {
      // first turn
    }
    if (current !== body) writeFileSync(path, body, { mode: 0o755 });
    chmodSync(path, 0o755);
  };
  write('cez-manager', `#!/bin/sh\nexec ${[process.execPath, ...flags].map(shellQuote).join(' ')} "$CEZ_BIN" manager "$@"\n`);
  if (process.platform === 'win32') write('cez-manager.cmd', `@"${process.execPath}" "%CEZ_BIN%" manager %*\r\n`);
  return dir;
}

function commandSummary(input: unknown): string {
  if (typeof input === 'object' && input !== null) {
    for (const key of ['command', 'pattern', 'file_path', 'path', 'query']) {
      const value = (input as Record<string, unknown>)[key];
      if (typeof value === 'string' && value) return value.slice(0, 300);
    }
  }
  return '';
}

const onePlainLine = (text: string): string =>
  text.replace(/\[\[task:[^\]]*\]\]/g, 'a task').replace(/\[\[pr:[^\]]*\/(\d+)\]\]/g, 'PR $1')
    .replace(/[`*_#>]/g, '').replace(/\s+/g, ' ').trim().slice(0, PREVIEW_LIMIT);

const QUIET_LINE = new RegExp(`(^|\\n)\\s*${MANAGER_QUIET}\\s*$`);
/** Long enough for an open tab to mark the message read, so nobody is told what they are reading. */
const SYSTEM_NOTIFY_DELAY_MS = 3_000;
const READ_STREAMING_LIMIT = 20;

/** Not opened yet. A reply read mid-stream keeps its seq (its place) and stays new until read settled. */
const unseen = (state: ManagerState, message: { id: string; seq: number }): boolean =>
  message.seq > state.readSeq || state.readStreaming.includes(message.id);

/** A hand-edited date reads as long past: one early check, then a real stamp. Never `NaN`. */
const msOf = (iso: string): number => Date.parse(iso) || 0;

/** Claude prints its limit as the reply and exits 1: only a short, tool-free reply is read as one. */
const LIMIT_REPLY_MAX = 500;

type TurnOutcome = 'heard' | 'failed' | 'limited';

const turnFailure = (cause: unknown): DriveResult => ({ text: '', commands: [], costUsd: 0, error: cause instanceof Error ? cause.message : String(cause) });

/** A half-streamed `CEZ:ASK` line is not text yet: parsing it waits for the final frame. */
const STREAMING_ASK = /^[ \t]*CEZ:ASK\b[\s\S]*$/m;

/** A task report's push kind; any other headline is an important message. */
const reportKind = (fields: unknown): AttentionKind => {
  const state = (fields as { taskReport?: { state?: string } } | undefined)?.taskReport?.state;
  return state === 'failed' ? 'failed' : state === 'needs-you' ? 'task' : 'message';
};

/** A question always waits on the user, so it interrupts like an approval does. */
const alertBody = ({ important, headline, ask, text }: Judged): string | undefined =>
  important ? headline ?? onePlainLine(text) : ask ? 'Has a question for you' : undefined;

/** The end of a task's assistant text, off its event file. Best effort: a task may have none. */
function lastAssistantText(root: string, runId: string): string | undefined {
  let fd: number;
  try {
    fd = openSync(join(root, '.ai', 'cezar', 'runs', `${runId}.ndjson`), 'r');
  } catch {
    return undefined;
  }
  try {
    const { size } = fstatSync(fd);
    const length = Math.min(size, TAIL_BYTES);
    const buffer = Buffer.alloc(length);
    readSync(fd, buffer, 0, length, size - length);
    const lines = buffer.toString('utf8').split('\n');
    for (let index = lines.length - 1; index >= 0; index -= 1) {
      const line = lines[index];
      if (!line?.includes('"type":"text"')) continue;
      try {
        const event = JSON.parse(line) as { type?: unknown; text?: unknown };
        if (event.type === 'text' && typeof event.text === 'string') return event.text.slice(-2_000);
      } catch {
        // a torn first line of the window
      }
    }
    return undefined;
  } finally {
    closeSync(fd);
  }
}

export class ManagerEngine {
  private readonly runtimes = new Map<string, Runtime>();
  private readonly charterStarts = new Set<string>();
  private readonly leases = new Map<string, () => void>();
  private readonly nativeChats = new Set<string>();
  private readonly settling = new Set<Promise<unknown>>();
  /** Settled tasks mark their plan steps in event order. */
  private stepLinks: Promise<void> = Promise.resolve();
  private timer?: NodeJS.Timeout;
  private recoveryTimer?: NodeJS.Timeout;
  private terminalTimer?: NodeJS.Timeout;
  private readonly projectsWithPlanWaits = new Set<string>();
  private checkingPlanWaits = false;
  private discoverPlanWaits = true;
  private readonly syncingTerminals = new Set<string>();
  private readonly pendingTerminalChanges = new Set<string>();
  private readonly runningPlanSyncs = new Map<string, Promise<void>>();
  private readonly queuedPlanSyncs = new Map<string, Promise<void>>();
  private readonly codexTurnWatches = new Map<string, { generation: string; watcher: FSWatcher }>();
  /** Codex terminal questions mirrored as cards, per manager and native request ID. Lost on restart, like their cards. */
  private readonly terminalQuestions = new Map<string, Map<string, TerminalQuestion>>();
  private readonly terminalStates = new Map<string, 'busy' | 'unknown'>();
  private readonly terminalRetryAt = new Map<string, number>();
  /** Managers `recover` could not lease: swept by whichever lease this process takes first. */
  private readonly unrecovered = new Set<string>();
  private started = false;
  private disposed = false;

  private readonly alerts = new Set<NodeJS.Timeout>();
  /** Per manager, the pending follow-up's coalescing window. */
  private readonly followupTimers = new Map<string, NodeJS.Timeout>();
  /** Per manager, the newest `manager-change` asked for: summaries resolve out of order. */
  private readonly changes = new Map<string, number>();
  /** Attention keys already pushed, so a watch that keeps failing does not push the same task again. */
  private readonly pushedAttention = new Map<string, Set<string>>();
  /** The Questions inbox provider's listeners: every card opened, closed or flagged. */
  private readonly askListeners = new Set<(change: ManagerAskChange) => void>();

  private readonly offRestartGate: Array<() => void> = [];

  constructor(private readonly deps: ManagerEngineDeps) {
    const gate = deps.restartGate;
    if (gate) {
      this.offRestartGate.push(
        gate.addSource(() => [{ kind: 'manager', names: this.turnsInFlight() }]),
        gate.onRelease(() => {
          for (const id of this.runtimes.keys()) this.pump(id);
        }),
      );
    }
  }

  private terminalActivity(manager: Manager) {
    return this.deps.terminalActivity?.(manager.id)
      ?? (eligibleTerminalOwner(manager, this.deps.store.dir(manager.id))?.activeTurnId ? 'busy' : 'idle');
  }

  /** Names of the managers mid-turn, for the restart gate. */
  private turnsInFlight(): string[] {
    return this.deps.store.list().filter(manager => this.runtimes.get(manager.id)?.active
      || this.terminalActivity(manager) !== 'idle').map(manager => manager.name);
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private iso(): string {
    return new Date(this.now()).toISOString();
  }

  private runtime(id: string): Runtime {
    let runtime = this.runtimes.get(id);
    if (!runtime) {
      runtime = { queue: [], retries: 0 };
      this.runtimes.set(id, runtime);
    }
    return runtime;
  }

  // ---- lifecycle ---------------------------------------------------------------------------

  /** Arms nothing when no manager exists. Recovery first: a turn cannot survive its process. */
  start(): void {
    if (this.started || this.disposed) return;
    this.started = true;
    this.terminalTimer = setInterval(() => {
      if (this.discoverPlanWaits || this.projectsWithPlanWaits.size) void this.checkPendingPlans();
      for (const manager of this.deps.store.list()) {
        const activity = this.terminalActivity(manager);
        if (activity !== (this.terminalStates.get(manager.id) ?? 'idle')) {
          if (activity === 'idle') this.terminalStates.delete(manager.id);
          else this.terminalStates.set(manager.id, activity);
          this.emitChange(manager.id);
        }
        this.syncTerminal(manager);
      }
    }, 2_000);
    this.terminalTimer.unref();
    // A SIGKILL leaves the lease until it goes stale, so a quick restart has to look again.
    if (!this.recover()) {
      this.recoveryTimer = setTimeout(() => this.recover(), MANAGER_LEASE_STALE_MS + 5_000);
      this.recoveryTimer.unref?.();
    }
    this.reschedule();
    if (this.deps.autoProjectManagers) {
      void this.ensureProjectManagers();
      // Projects added by another process (`cezar projects add`) are picked up within minutes.
      this.autoTimer = setInterval(() => void this.ensureProjectManagers(), AUTO_PROJECT_MANAGERS_MS);
      this.autoTimer.unref?.();
    }
    // Events that happened while cezar was down: their cards, then the turns still owed.
    void this.checkPendingPlans();
    void this.reconcileFollows().catch((error) => console.warn(`[cezar] manager follows: ${error instanceof Error ? error.message : String(error)}`));
    for (const manager of this.deps.store.list()) {
      if (!manager.inactive && this.deps.store.state(manager.id).followups.length > 0) this.scheduleFollowup(manager.id);
    }
  }

  private async agentSecretEnv(sources: ManagerProjectSource[]): Promise<Record<string, string>> {
    const store = this.deps.secrets;
    if (!store) return {};
    const project = sources.length === 1 && sources[0]!.available ? { projectId: sources[0]!.id, root: sources[0]!.root } : undefined;
    try {
      const values = withoutAgentLogins((await store.resolve(project, 'agents')).values);
      this.deps.store.addSecretValues(Object.values(values));
      return values;
    } catch {
      return {};
    }
  }

  private autoTimer: ReturnType<typeof setInterval> | undefined;
  private ensuring: Promise<string[]> | undefined;

  /**
   * One manager per registered project that has none naming it: autonomous, the project's own
   * name, the generic project-manager goal. Each project is offered once — recorded in
   * `auto-projects.json` — so a manager the user deleted is never recreated. Returns new ids.
   */
  ensureProjectManagers(): Promise<string[]> {
    if (this.disposed) return Promise.resolve([]);
    // Every cockpit shares the registry and may discover the same project on startup.
    this.ensuring ??= withLifecycleFileLock(join(managersDir(), 'auto-projects.lock'),
      () => this.ensureProjectManagersNow(), { wait: false },
    ).catch((error: unknown) => {
      if (error instanceof LifecycleConflictError) return [];
      throw error;
    }).finally(() => {
      this.ensuring = undefined;
    });
    return this.ensuring;
  }

  private async ensureProjectManagersNow(): Promise<string[]> {
    if (this.disposed) return [];
    const path = join(managersDir(), 'auto-projects.json');
    let seen: string[] = [];
    let created: Record<string, string> = {};
    let recordDirs: Record<string, string> = {};
    try {
      const parsed = JSON.parse(readFileSync(path, 'utf8')) as { projects?: unknown; created?: unknown; recordDirs?: unknown };
      if (Array.isArray(parsed.projects)) seen = parsed.projects.filter((p): p is string => typeof p === 'string');
      if (parsed.recordDirs && typeof parsed.recordDirs === 'object') {
        recordDirs = Object.fromEntries(Object.entries(parsed.recordDirs).filter((e): e is [string, string] => typeof e[1] === 'string'));
      }
      if (parsed.created && typeof parsed.created === 'object') {
        created = Object.fromEntries(Object.entries(parsed.created as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === 'string'));
      }
    } catch {
      // first run, or unreadable: start from the managers that exist
    }
    const known = new Set(seen);
    // Only a home counts: a project that is just another manager's extra still gets its own manager.
    const named = new Set(this.deps.store.list().flatMap((manager) => {
      const mainId = !manager.inactive && mainProjectId(manager);
      return mainId ? [mainId] : [];
    }));
    const sources = await this.deps.projects().catch(() => null);
    if (!sources) return [];
    const made: string[] = [];
    let changed = false;
    for (const source of sources) {
      const recordsDir = source.dataDir ?? join(source.root, '.ai/cezar');
      const autoId = created[source.id];
      if (autoId && recordDirs[source.id] !== recordsDir) {
        recordDirs[source.id] = recordsDir;
        changed = true;
      }
      if (autoId) {
        const name = source.name || source.id;
        const oldGoal = previousProjectManagerGoal(name);
        if (this.deps.store.get(autoId)?.instructions === oldGoal) {
          this.deps.store.update(autoId, (current) => current.instructions === oldGoal
            ? { ...current, instructions: projectManagerGoal(name), updatedAt: this.iso() }
            : current);
        }
      }
      if (known.has(source.id)) continue;
      // A throwaway project (a test sandbox under the temp folder, a task worktree) gets no manager.
      if (isScratchRoot(source.root)) continue;
      if (named.has(source.id)) {
        known.add(source.id);
        changed = true;
        continue;
      }
      if (!source.available) continue;
      const result = await this.create({
        name: source.name.slice(0, 80) || source.id,
        instructions: projectManagerGoal(source.name || source.id),
        projects: [source.id],
        autonomous: true,
        cancelAnyTask: true,
      });
      if (!('error' in result)) {
        known.add(source.id);
        changed = true;
        created[source.id] = result.id;
        recordDirs[source.id] = recordsDir;
        made.push(result.id);
      }
    }
    // A terminal may have claimed the project or written its brief without ever using cockpit chat.
    const present = new Set(sources.map((source) => source.id));
    for (const [projectId, managerId] of Object.entries(created)) {
      if (present.has(projectId)) continue;
      if (this.deps.store.get(managerId) && this.deps.store.messages(managerId).length === 0) {
        const free = this.tryLease(managerId);
        if (!free) continue;
        try {
          const recordsDir = recordDirs[projectId];
          if (recordsDir && !terminalOwner(this.deps.store.dir(managerId))) {
            let records;
            try { records = new ProjectManagerRecords(recordsDir).list(managerId); }
            catch { continue; } // Preserve the manager when a damaged brief prevents an unused-project check.
            const state = this.deps.store.state(managerId);
            if (!records.plans.length && !records.notes.length && !Object.keys(state.follows).length && !Object.keys(state.created).length) {
              await this.remove(managerId);
            }
          }
        } finally { free(); }
      }
      delete recordDirs[projectId];
      delete created[projectId];
      changed = true;
    }
    if (this.deps.factoryWeeklyReport) {
      for (const source of sources) {
        if (!source.available || isScratchRoot(source.root)) continue;
        const manager = this.deps.store.list().find((entry) => mainProjectId(entry) === source.id);
        if (!manager || manager.jobs.length >= 32 || manager.jobs.some((job) => job.id === FACTORY_REPORT_JOB)) continue;
        const job: ManagerJob = {
          id: FACTORY_REPORT_JOB, name: 'Weekly factory report',
          prompt: 'Summarize stored scores, project progress, causes and improvements.',
          enabled: true, everyMinutes: 10_080, lastRunAt: this.iso(),
        };
        this.deps.store.update(manager.id, (entry) => ({ ...entry, jobs: [...entry.jobs, job] }));
        this.emitChange(manager.id);
      }
      this.reschedule();
    }
    if (changed) {
      atomicWriteJsonSync(path, { projects: [...known].sort(), created, recordDirs });
    }
    return made;
  }

  private inactive(id: string): boolean {
    return this.deps.store.get(id)?.inactive !== undefined;
  }

  private supervisionOwner(manager: Manager | undefined) {
    if (!manager) return;
    const dir = this.deps.store.dir(manager.id);
    const claude = this.deps.claudeScreen?.(manager);
    if (claude) return { generation: claude.deliveryGeneration };
    const screens = this.deps.openCodeScreens;
    if (manager.runner === 'opencode' || screens?.get(manager)) return screens?.registered(manager, dir);
    const liveCodex = (!manager.runner || manager.runner === 'codex') && eligibleTerminalOwner(manager, dir);
    if (liveCodex) return liveCodex;
    const savedClaude = this.deps.reopenScreen && registeredClaude(manager, dir);
    if (savedClaude) return savedClaude;
    if (manager.runner && manager.runner !== 'codex') return;
    return screens?.registered(manager, dir) ?? eligibleTerminalOwner(manager, dir, 'registered');
  }

  /** The ended Codex terminal of a manager that now runs another agent: messages queued for it wait forever. */
  private strandedCodexGeneration(manager: Manager): string | undefined {
    if (!manager.runner || manager.runner === 'codex') return;
    const dir = this.deps.store.dir(manager.id);
    if (eligibleTerminalOwner(manager, dir)) return;
    return terminalOwner(dir)?.generation;
  }

  /** Re-queue them for the Claude screen that replaced that terminal. */
  private adoptStranded(id: string, manager: Manager, deliveryGeneration: string): void {
    const stranded = this.strandedCodexGeneration(manager);
    if (!stranded) return;
    for (const message of this.deps.store.messages(id)) {
      if (message.kind !== 'user' || message.terminalDelivery?.status !== 'queued' || message.terminalDelivery.generation !== stranded
        || message.terminalDelivery.threadId) continue;
      this.publish(id, { ...message, terminalDelivery: { status: 'queued', generation: deliveryGeneration } }, true);
    }
  }

  /** A registered terminal retains delivery through a pause; legacy managers summarize missed reports. */
  private keepsFollowups(manager: Manager): boolean {
    return manager.followUp !== false && (!manager.inactive || !!scopedTerminalOwner(manager, this.deps.store.dir(manager.id), 'registered')
      || !!this.deps.openCodeScreens?.registered(manager, this.deps.store.dir(manager.id), true)
      || (!!this.deps.reopenScreen && !!registeredClaude(manager, this.deps.store.dir(manager.id), true)));
  }

  /** A `streaming` message at boot is a turn that died with its process — unless a second cockpit
   *  still holds that manager's lease, in which case the turn is alive over there. False when a
   *  lease kept it from looking at every manager. */
  recover(): boolean {
    let complete = true;
    for (const manager of this.deps.store.list()) {
      // Our own lease is a turn alive in this process, not one to recover.
      if (this.leases.has(manager.id)) continue;
      // Swept by the first turn after it is reactivated.
      if (manager.inactive) {
        this.unrecovered.add(manager.id);
        continue;
      }
      const release = this.tryLease(manager.id);
      if (!release) {
        this.unrecovered.add(manager.id);
        complete = false;
        continue;
      }
      try {
        this.sweep(manager.id, false);
      } finally {
        release();
      }
    }
    return complete;
  }

  /** Under the lease. `answering`: the last user message is the one this turn takes up. */
  private sweep(id: string, answering: boolean): void {
    this.unrecovered.delete(id);
    const messages = this.deps.store.messages(id);
    for (const message of messages) {
      if (message.kind === 'assistant' && message.streaming) {
        this.publish(id, { ...message, streaming: false, stopped: true }, true);
        this.addNotice(id, 'cezar restarted during this reply.');
      } else if (openAsk(message) && message.nativeQuestion) {
        this.expireNativeQuestion(id, message);
      } else if (message.kind === 'action' && message.status === 'running') {
        this.publish(id, { ...message, status: 'failed', result: 'cezar restarted before this finished. Check it before trying again.' }, true);
      }
    }
    const last = messages.at(-1);
    if (!answering && last?.kind === 'user' && !last.terminalDelivery && !last.id.startsWith('terminal:')) {
      this.addNotice(id, 'cezar restarted before answering this. Send it again if you still need it.');
    }
    this.collapseDuplicateCards(id);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const { watcher } of this.codexTurnWatches.values()) watcher.close();
    this.codexTurnWatches.clear();
    this.pendingTerminalChanges.clear();
    // Release long polls now so shutdown does not wait out their 25 seconds.
    for (const open of this.terminalQuestions.values()) for (const question of open.values()) this.settleTerminalQuestion(question);
    for (const off of this.offRestartGate.splice(0)) off();
    if (this.timer) clearTimeout(this.timer);
    if (this.recoveryTimer) clearTimeout(this.recoveryTimer);
    if (this.autoTimer) clearInterval(this.autoTimer);
    if (this.terminalTimer) clearInterval(this.terminalTimer);
    for (const timer of this.alerts) clearTimeout(timer);
    this.alerts.clear();
    for (const timer of this.followupTimers.values()) clearTimeout(timer);
    this.followupTimers.clear();
    for (const timer of this.chainHoldTimers.values()) clearTimeout(timer);
    this.chainHoldTimers.clear();
    this.timer = undefined;
    for (const runtime of this.runtimes.values()) {
      if (runtime.retry) clearTimeout(runtime.retry);
      runtime.queue = [];
      this.interrupt(runtime);
    }
  }

  /** `dispose`, then wait for the in-flight turns to write their final message. */
  async shutdown(): Promise<void> {
    this.dispose();
    await Promise.allSettled([...this.settling]);
  }

  /** Turns and checks in flight, the silent gate phase included. */
  inFlight(): number {
    return this.settling.size;
  }

  private interrupt(runtime: Runtime): void {
    const turn = runtime.active;
    if (!turn || turn.stopped) return;
    turn.stopped = true;
    if (!turn.session) return;
    try {
      turn.session.interrupt();
    } catch {
      // already tearing down
    }
    const session = turn.session;
    turn.stopTimer = setTimeout(() => (session.hardStop ? session.hardStop() : session.end()), STOP_GRACE_MS);
    turn.stopTimer.unref?.();
  }

  // ---- lease -------------------------------------------------------------------------------

  /** Two cockpits on one home must not both run a manager (spec § Watching). */
  private tryLease(id: string): (() => void) | undefined {
    const held = this.leases.get(id);
    if (held) return undefined;
    const dir = this.deps.store.dir(id);
    assertCezarHomeWriteIsSandboxed(dir);
    try {
      // Inside the try: a timer and the boot path call this, and a read-only home must not throw.
      const release = takeManagerLease(dir, () => this.leases.delete(id));
      const free = () => {
        if (this.leases.get(id) !== free) return;
        this.leases.delete(id);
        try {
          release();
        } catch {
          // already gone with the directory
        }
      };
      this.leases.set(id, free);
      return free;
    } catch {
      return undefined;
    }
  }

  async claudeBridge(id: string, token: string | undefined, input: import('./claude-screen.ts').ClaudeBridgeRequest) {
    const manager = this.deps.store.get(id);
    const screen = manager && this.deps.claudeScreen?.(manager);
    if (!screen?.ownsCapability(token) || !manager) return;
    this.adoptStranded(id, manager, screen.deliveryGeneration);
    let prepared: Promise<void> | undefined;
    const prepare = () => prepared ??= this.sources(manager).then(sources => this.agentSecretEnv(sources)).then(() => {});
    if (input.action === 'stop' && input.text) await prepare();
    const generation = screen.generation;
    return screen.handle(input, token, this.deps.store, message => this.publishTerminal(id, message),
      () => !this.disposed && !this.deps.releaseHoldActive?.() && !this.deps.restartGate?.holding, prepare, {
        open: (requestId, questions) => { this.openTerminalQuestion(id, { generation, requestId, questions }); },
        wait: (requestId, ms) => this.waitTerminalAnswer(id, requestId, ms),
        close: (requestId) => this.closeTerminalQuestion(id, requestId),
      });
  }

  /** A competing cockpit can reserve the terminal before its harness writes the shared registration. */
  async waitForOpeningTerminal(id: string): Promise<boolean> {
    const until = Date.now() + 5_000;
    do {
      const manager = this.deps.store.get(id);
      if (!manager || manager.inactive) return false;
      if (this.supervisionOwner(manager) || pendingTerminalLaunch(this.deps.store.messages(id))) return true;
      await new Promise(resolve => setTimeout(resolve, 100));
    } while (Date.now() < until);
    return false;
  }

  canOpenProjectTerminal(id: string): boolean {
    const runtime = this.runtimes.get(id);
    return !runtime?.active && !runtime?.queue.length && !this.nativeChats.has(id) && !this.deps.store.state(id).resume;
  }

  hasNativeChat(id: string): boolean {
    const manager = this.deps.store.get(id);
    return this.nativeChats.has(id) || !!(manager && this.deps.claudeScreen?.(manager)) || !!this.deps.openCodeScreens?.get(manager);
  }

  /** Claim a saved native chat with the same lease used by cockpit turns. */
  async claimNativeChat(id: string): Promise<ManagerRefusal | {
    runner: 'claude' | 'codex';
    profile?: string;
    sessionId: string;
    cwd: string;
    release: () => void;
  }> {
    const manager = this.deps.store.get(id);
    if (!manager) return { error: 'manager not found', status: 404 };
    if (manager.inactive || manager.autonomous !== true || manager.access === 'read' ||
      Object.entries(manager.projectAccess ?? {}).some(([projectId, access]) => connectedTo(manager, projectId) && access === 'read')) {
      return { error: 'Native handoff requires an active autonomous manager with write access throughout its scope.', status: 409 };
    }
    const releaseLease = this.tryLease(id);
    if (!releaseLease) return { error: 'Wait for the manager’s current turn or terminal to finish.', status: 409 };
    this.nativeChats.add(id);
    let released = false;
    let claimed = false;
    const release = () => {
      if (released) return;
      released = true;
      this.nativeChats.delete(id);
      if (claimed) this.deps.store.updateState(id, (state) => {
        const chat = state.sessions.chat;
        return chat ? { ...state, sessions: { ...state.sessions, chat: { ...chat, recoverAfterNative: true } } } : state;
      });
      releaseLease();
      this.emitChange(id);
      outsideRelayScope(() => this.pump(id));
    };
    const { sessionId, sessionKey } = this.deps.store.state(id);
    const [runner, profile] = sessionKey?.split('|') ?? [];
    if ((runner !== 'claude' && runner !== 'codex') || !sessionId || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/.test(sessionId)) {
      release();
      return { error: 'Start a Codex or Claude manager conversation before opening its native terminal.', status: 409 };
    }
    claimed = true;
    this.emitChange(id);
    return { runner, ...(profile ? { profile } : {}), sessionId, cwd: this.deps.store.workdir(id), release };
  }

  // ---- reads -------------------------------------------------------------------------------

  private async sources(manager: Manager, known?: ManagerProjectSource[]): Promise<ManagerProjectSource[]> {
    const all = known ?? await this.deps.projects();
    return manager.projects === 'all' ? all : all.filter((source) => (manager.projects as string[]).includes(source.id));
  }

  private checkDueAt(manager: Manager, state: { lastCheckAt?: string; watchFailures: number }): number {
    return floorAt(manager, state.lastCheckAt) + manager.cronMinutes * 60_000 * 2 ** Math.min(state.watchFailures, MAX_WATCH_BACKOFF);
  }

  private async summarize(manager: Manager, projects?: ManagerProjectSource[]): Promise<ManagerSummary> {
    const runtime = this.runtimes.get(manager.id);
    const state = this.deps.store.state(manager.id);
    const messages = this.deps.store.messages(manager.id);
    const last = messages.at(-1);
    const newestFirst = [...messages].reverse();
    const lastTalk = newestFirst.find((message) => message.kind !== 'action' && (message.kind !== 'assistant' || message.text));
    const lastAssistant = newestFirst.find((message) => message.kind === 'assistant');
    const terminal = this.terminalActivity(manager);
    const working = runtime?.active?.started === true || (runtime?.queue.length ?? 0) > 0 || terminal === 'busy';
    const preview = lastTalk && 'text' in lastTalk
      ? onePlainLine(lastTalk.text) || (lastTalk.kind === 'user' ? 'Sent attachments' : '')
      : '';
    const dueAt = this.checkDueAt(manager, state);
    const olderDays = await this.olderAfterDays();
    const important = messages.flatMap((message) =>
      message.kind === 'assistant' && message.important && !message.streaming && unseen(state, message) ? [message] : []);
    const superseded = supersededAskIds(messages);
    return {
      ...manager,
      status: working ? 'working' : terminal === 'unknown' ? 'unknown' : lastAssistant?.kind === 'assistant' && lastAssistant.error ? 'error' : 'idle',
      ...(terminal === 'busy' && !runtime?.active ? { turnControl: 'terminal' as const } : {}),
      connectedProjectIds: (await this.sources(manager, projects)).map((source) => source.id),
      ...(last ? { lastActivityAt: last.at } : {}),
      ...(preview ? { preview } : {}),
      unread: messages.filter((message) => unseen(state, message) && message.kind !== 'user' && !(message.kind === 'assistant' && message.streaming)).length,
      important: important.length,
      ...(important.at(-1)?.headline ? { headline: important.at(-1)!.headline } : {}),
      pendingActions: messages.filter(pendingAction).length,
      pendingQuestions: messages.filter((message) => openAsk(message) && !superseded.has(message.id) && !isOlder(message.at, this.now(), olderDays)).length,
      ...(state.lastCheckAt ? { lastCheckAt: state.lastCheckAt } : {}),
      ...(manager.cronMinutes > 0 && !manager.inactive ? { nextCheckAt: new Date(Math.max(dueAt, this.now())).toISOString() } : {}),
      costUsd: this.deps.costVisible() ? state.costUsd + this.deps.store.terminalCostUsd(manager.id) : 0,
      followedTasks: followedTasks(state),
      ...denialsOf(manager, state.bashDenials),
      ...await this.activeAgentOf(manager, state).then((activeAgent) => (activeAgent ? { activeAgent } : {}), () => ({})),
    };
  }

  private async olderAfterDays(): Promise<number> {
    try {
      return (await this.deps.olderAfterDays?.()) ?? QUESTIONS_OLDER_DEFAULT_DAYS;
    } catch {
      return QUESTIONS_OLDER_DEFAULT_DAYS;
    }
  }

  async list(): Promise<ManagerSummary[]> {
    const managers = this.deps.store.list();
    // One registry read for the whole list, not one per manager.
    const projects = managers.length > 0 ? await this.deps.projects() : [];
    const summaries = await Promise.all(managers.map((manager) => this.summarize(manager, projects)));
    // A delete that finished while this read was in flight already told the client: don't undo it.
    const alive = new Set(this.deps.store.list().map((manager) => manager.id));
    return summaries.filter((summary) => alive.has(summary.id)).sort((a, b) => (b.lastActivityAt ?? b.createdAt).localeCompare(a.lastActivityAt ?? a.createdAt));
  }

  async summary(id: string): Promise<ManagerSummary | undefined> {
    const manager = this.deps.store.get(id);
    return manager ? this.summarize(manager) : undefined;
  }

  messages(id: string, query: { before?: number; limit?: number; pending?: '1'; kind?: 'user' }): ManagerMessagesResponse {
    const limit = query.limit ?? 100;
    const all = this.deps.store.messages(id).filter((message) =>
      (query.before === undefined || message.seq < query.before) && (query.pending === undefined || pendingAction(message))
      && (query.kind === undefined || message.kind === query.kind));
    return { messages: all.slice(-limit), hasMore: all.length > limit };
  }

  async projectListing(id: string, all: boolean): Promise<ManagerProjectsResponse | ManagerRefusal> {
    const scope = await this.toolScope(id, undefined, false);
    if ('error' in scope) return scope;
    const response = await this.forward('/projects');
    if (!response.ok) return ManagerEngine.refusalOf(response);
    const listing = projectsResponseSchema.safeParse(await response.json().catch(() => undefined));
    if (!listing.success) return { error: 'Could not read the workspace project registry.', status: 502 };
    const managers = this.deps.store.list();
    return managerProjectsResponseSchema.parse({
      projects: listing.data.projects.flatMap((project) => {
        const connected = connectedTo(scope.manager, project.id);
        if (!connected && (!all || project.unregistered)) return [];
        return [{
          ...project,
          access: connected ? managerAccessOf(scope.manager, project.id) : null,
          supervisors: managers.filter((manager) => connectedTo(manager, project.id)).map((manager) => ({
            id: manager.id, name: manager.name, access: managerAccessOf(manager, project.id),
          })),
        }];
      }),
    });
  }

  async snapshot(id: string): Promise<ManagerSnapshot | undefined> {
    const manager = this.deps.store.get(id);
    if (!manager) return undefined;
    const sources = await this.sources(manager);
    const snapshot = await buildSnapshot(sources, this.deps.github, this.now());
    return { ...snapshot, accounts: await this.accountStates(manager, sources) };
  }

  private nextChange(id: string): number {
    const generation = (this.changes.get(id) ?? 0) + 1;
    this.changes.set(id, generation);
    return generation;
  }

  /** Only the newest summary is sent: an older one landing last would undo it (a row stuck working). */
  private emitSummary(id: string, generation: number, manager: ManagerSummary | undefined): void {
    if (manager && this.changes.get(id) === generation) this.deps.emit('manager-change', { id, manager });
  }

  private emitChange(id: string): void {
    const generation = this.nextChange(id);
    void this.summary(id).then((manager) => this.emitSummary(id, generation, manager), () => undefined);
  }

  private publish(id: string, message: ManagerMessage, persist: boolean): ManagerMessage {
    const written = persist ? this.deps.store.persistMessage(id, message) : this.deps.store.setLiveMessage(id, message);
    this.deps.emit('manager-message', { managerId: id, message: written });
    return written;
  }

  private addNotice(id: string, text: string): void {
    this.publish(id, { id: randomUUID(), seq: this.deps.store.nextSeq(id), at: this.iso(), kind: 'notice', text }, true);
    this.emitChange(id);
  }

  // ---- definitions -------------------------------------------------------------------------

  private async accountIssue(runner: string | undefined, agentProfile: string | undefined): Promise<ManagerRefusal | undefined> {
    if (runner !== undefined && !isRunnerId(runner)) return { error: `unknown runner: ${runner}`, status: 400 };
    if (agentProfile === undefined) return undefined;
    const provider = runner !== undefined && isRunnerId(runner) ? runner : await this.deps.defaultRunner();
    const error = await this.deps.accountError(provider, agentProfile);
    return error ? { error, status: 400 } : undefined;
  }

  /** Each backup's account must exist, and no two rows of the chain may share a runner and account. */
  private async backupsIssue(
    primaryRunner: string | undefined,
    primaryProfile: string | undefined,
    backups: ManagerBackupAgent[] | null | undefined,
  ): Promise<ManagerRefusal | undefined> {
    if (!backups?.length) return undefined;
    const first = primaryRunner !== undefined && isRunnerId(primaryRunner) ? primaryRunner : await this.deps.defaultRunner();
    const seen = new Set([rowKey(first, primaryProfile ?? DEFAULT_AGENT_ACCOUNT_ID)]);
    for (const backup of backups) {
      const issue = await this.accountIssue(backup.runner, backup.agentProfile);
      if (issue) return issue;
      const key = rowKey(backup.runner, backup.agentProfile ?? DEFAULT_AGENT_ACCOUNT_ID);
      if (seen.has(key)) return { error: 'Each agent and account can appear only once in the chain', status: 400 };
      seen.add(key);
    }
    return undefined;
  }

  private async taskAccountsIssue(agents: ManagerTaskAgent[] | null | undefined): Promise<ManagerRefusal | undefined> {
    for (const agent of agents ?? []) {
      const issue = await this.accountIssue(agent.runner, agent.agentProfile);
      if (issue) return issue;
    }
    return undefined;
  }

  async create(input: CreateManagerInput, ctx: ManagerTelemetryContext = {}): Promise<ManagerSummary | ManagerRefusal> {
    const issue = await this.accountIssue(input.runner, input.agentProfile) ?? await this.taskAccountsIssue(input.taskAgents)
      ?? await this.backupsIssue(input.runner, input.agentProfile, input.backups)
      ?? await this.homeConflictRefusal('', input.projects);
    if (issue) return issue;
    const first = this.deps.store.list().length === 0;
    const id = randomUUID();
    const at = this.iso();
    const manager: Manager = {
      id,
      name: input.name ?? 'Manager',
      instructions: input.instructions,
      // The first character nobody wears: two managers must never look alike by accident.
      avatar: input.avatar ?? firstFreeAvatar(this.deps.store.list()),
      mascot: input.mascot ?? 'base',
      projects: input.projects,
      ...(input.access !== undefined ? { access: input.access } : {}),
      ...(input.projectAccess !== undefined ? { projectAccess: input.projectAccess } : {}),
      ...(input.runner !== undefined ? { runner: input.runner } : {}),
      ...(input.taskRunner !== undefined ? { taskRunner: input.taskRunner } : {}),
      ...(input.taskAgents !== undefined ? { taskAgents: input.taskAgents } : {}),
      ...(input.model !== undefined ? { model: input.model } : {}),
      ...(input.effort !== undefined ? { effort: input.effort } : {}),
      ...(input.agentProfile !== undefined ? { agentProfile: input.agentProfile } : {}),
      ...(input.backups?.length ? { backups: input.backups } : {}),
      ...(input.failback !== undefined ? { failback: input.failback } : {}),
      ...(input.taskBusyAt !== undefined ? { taskBusyAt: input.taskBusyAt } : {}),
      ...(input.taskLimitSwitch !== undefined ? { taskLimitSwitch: input.taskLimitSwitch } : {}),
      ...(input.connectors !== undefined ? { connectors: input.connectors } : {}),
      ...((input.autonomous ?? this.deps.autonomousDefault === true) ? { autonomous: true } : {}),
      ...(input.cancelAnyTask !== undefined ? { cancelAnyTask: input.cancelAnyTask } : {}),
      cronMinutes: input.cronMinutes ?? MANAGER_DEFAULT_CRON_MINUTES,
      jobs: [],
      createdAt: at,
      updatedAt: at,
    };
    this.deps.store.mutate((managers) => [...managers, manager]);
    this.deps.telemetry?.track('manager_created', managerCreatedLabel(manager, first), ctx);
    this.reschedule();
    const generation = this.nextChange(id);
    const summary = await this.summarize(manager);
    this.emitSummary(id, generation, summary);
    return summary;
  }

  async update(id: string, input: UpdateManagerInput, ctx: ManagerTelemetryContext = {}): Promise<ManagerSummary | ManagerRefusal> {
    const current = this.deps.store.get(id);
    if (!current) return { error: 'manager not found', status: 404 };
    const activityOnly = Object.keys(input).every(key => key === 'active' || key === 'catchUp');
    if (this.nativeChats.has(id) || (!activityOnly && this.hasNativeChat(id))) {
      return { error: 'Exit the manager terminal before changing settings.', status: 409 };
    }
    // Reactivating must not make a second active manager on a main project taken meanwhile.
    if (input.active === true && current.inactive) {
      const refusal = await this.homeConflictRefusal(id, input.projects ?? current.projects);
      if (refusal) return refusal;
    }
    // A toggle alone writes nothing else, and one already in that state is a no-op.
    if (activityOnly) {
      if (input.active !== undefined) this.applyActivity(id, input.active, input.catchUp === true);
      if (input.active === false) await this.retractPausedInputs(id);
      const generation = this.nextChange(id);
      const summary = await this.summarize(this.deps.store.get(id) ?? current);
      this.emitSummary(id, generation, summary);
      return summary;
    }
    const issue = await this.accountIssue(
      input.runner === null ? undefined : (input.runner ?? current.runner),
      input.agentProfile === null ? undefined : input.agentProfile,
    ) ?? await this.taskAccountsIssue(input.taskAgents) ?? (input.backups !== undefined || input.runner !== undefined || input.agentProfile !== undefined
      ? await this.backupsIssue(
          input.runner === null ? undefined : (input.runner ?? current.runner),
          input.agentProfile === null ? undefined : (input.agentProfile ?? current.agentProfile),
          input.backups === undefined ? current.backups : input.backups,
        )
      : undefined);
    if (issue) return issue;
    const mainRefusal = input.projects === undefined ? undefined : await this.mainProjectRefusal(current, input.projects);
    if (mainRefusal) return mainRefusal;
    const badPattern = input.bashAllow?.map(managerBashPatternIssue).find(Boolean);
    if (badPattern) return { error: badPattern, status: 400 };
    const optional = <K extends 'runner' | 'taskRunner' | 'taskAgents' | 'model' | 'effort' | 'agentProfile' | 'failback' | 'taskBusyAt' | 'taskLimitSwitch'>(key: K): Partial<Pick<Manager, K>> => {
      const value = input[key];
      if (value === null) return {};
      const kept = value ?? current[key];
      return kept === undefined ? {} : ({ [key]: kept } as Partial<Pick<Manager, K>>);
    };
    const { runner: _runner, taskRunner: _taskRunner, taskAgents: _taskAgents, model: _model, effort: _effort, agentProfile: _agentProfile, quickPrompts: _quickPrompts, bashAllow: _bashAllow, backups: _backups, failback: _failback, taskBusyAt: _taskBusyAt, taskLimitSwitch: _taskLimitSwitch, ...base } = current;
    // An emptied chain is stored as no chain: that manager is today's manager again.
    const backups = input.backups === undefined ? current.backups : input.backups ?? undefined;
    const bashAllow = input.bashAllow ? [...new Set(input.bashAllow)] : current.bashAllow;
    // An emptied list is stored as no list.
    const quickPrompts = input.quickPrompts ?? current.quickPrompts;
    const previousJobs = new Map(current.jobs.map((job) => [job.id, job]));
    const next: Manager = {
      ...base,
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.instructions !== undefined ? { instructions: input.instructions } : {}),
      ...(input.projects !== undefined ? { projects: input.projects } : {}),
      ...(input.access !== undefined ? { access: input.access } : {}),
      ...(input.projectAccess !== undefined ? { projectAccess: input.projectAccess } : {}),
      ...(input.cronMinutes !== undefined ? { cronMinutes: input.cronMinutes } : {}),
      ...(input.avatar !== undefined ? { avatar: input.avatar } : {}),
      ...(input.mascot !== undefined ? { mascot: input.mascot } : {}),
      ...(input.notify !== undefined ? { notify: input.notify } : {}),
      ...(input.followUp !== undefined ? { followUp: input.followUp } : {}),
      ...(input.connectors !== undefined ? { connectors: input.connectors } : {}),
      ...(input.confirm !== undefined ? { confirm: input.confirm } : {}),
      ...(quickPrompts?.length ? { quickPrompts } : {}),
      ...(input.cancelAnyTask !== undefined ? { cancelAnyTask: input.cancelAnyTask } : {}),
      ...(input.autonomous !== undefined ? { autonomous: input.autonomous } : {}),
      ...(bashAllow?.length ? { bashAllow } : {}),
      ...(input.jobs
        ? {
            jobs: input.jobs.map((job): ManagerJob => {
              const jobId = job.id ?? randomUUID();
              // Counted from the save, as an approved job is: a new one must not fire on the next tick.
              return { ...job, id: jobId, lastRunAt: previousJobs.get(jobId)?.lastRunAt ?? this.iso() };
            }),
          }
        : {}),
      ...optional('runner'),
      ...optional('taskRunner'),
      ...optional('taskAgents'),
      ...optional('model'),
      ...optional('effort'),
      ...optional('agentProfile'),
      ...(backups?.length ? { backups } : {}),
      ...optional('failback'),
      ...optional('taskBusyAt'),
      ...optional('taskLimitSwitch'),
      updatedAt: this.iso(),
    };
    let updated = this.deps.store.update(id, () => next);
    if (!updated) return { error: 'manager not found', status: 404 };
    if (input.clearBashDenials) this.deps.store.updateState(id, (state) => ({ ...state, bashDenials: [] }));
    // Editing the chain, or "Switch back now", answers with #1 from the next turn.
    if (input.switchToPrimary || chainChanged(current, updated)) this.resetChain(id, updated, input.switchToPrimary === true);
    if (input.active !== undefined && this.applyActivity(id, input.active, input.catchUp === true)) updated = this.deps.store.get(id) ?? updated;
    if (input.active === false) await this.retractPausedInputs(id);
    // "Use another account" (spec 2026-11-18-inline-account-reconnect): the chat turn the old login
    // failed re-runs on the new one, in a fresh session (the session key follows the account).
    if ((current.agentProfile !== updated.agentProfile || current.runner !== updated.runner) && !updated.inactive) this.retryAuthFailedChat(id);
    for (const field of changedSettingFields(current, updated)) this.deps.telemetry?.track('manager_settings_changed', field, ctx);
    if (JSON.stringify(current.projects) !== JSON.stringify(updated.projects)) {
      const names = (await this.sources(updated)).map((source) => source.name);
      this.addNotice(id, names.length > 0 ? `Connected to ${names.join(', ')}` : 'No projects connected');
    }
    this.reschedule();
    const generation = this.nextChange(id);
    const summary = await this.summarize(updated);
    this.emitSummary(id, generation, summary);
    return summary;
  }

  /** The bulk action: every manager not already in that state. Returns the ids that changed. */
  async setActivity(active: boolean): Promise<string[]> {
    const changed: string[] = [];
    for (const manager of this.deps.store.list()) {
      if ((manager.inactive === undefined) === active) continue;
      const updated = await this.update(manager.id, { active });
      if (!('error' in updated)) changed.push(manager.id);
    }
    return changed;
  }

  /**
   * Deactivate or reactivate (spec 2026-11-19-manager-deactivate); false when already in that state.
   * A terminal retains outstanding receipts through a pause. A legacy manager summarizes missed work.
   * Reactivating starts the next scheduled interval at now.
   */
  private applyActivity(id: string, active: boolean, catchUp = false): boolean {
    const { store } = this.deps;
    const current = store.get(id);
    if (!current || (current.inactive === undefined) === active) return false;
    const at = this.iso();
    if (!active) {
      store.update(id, (manager) => ({ ...manager, inactive: { since: at }, updatedAt: at }));
      const runtime = this.runtime(id);
      runtime.queue = [];
      if (runtime.retry) clearTimeout(runtime.retry);
      runtime.retry = undefined;
      runtime.retries = 0;
      const followup = this.followupTimers.get(id);
      if (followup) clearTimeout(followup);
      this.followupTimers.delete(id);
      this.interrupt(runtime);
      // Legacy managers summarize missed work. A registered terminal keeps the batch and its retry window.
      if (!this.supervisionOwner(current)) {
        this.clearResume(id, false);
        store.updateState(id, (state) => (state.followups.length === 0 ? state : {
          ...state,
          notes: [...state.notes, ...state.followups.map((entry) => followupHeadline(entry.line))].slice(-20),
          followups: [],
        }));
      }
      this.pushedAttention.delete(id);
      this.addActivityNotice(id, 'Deactivated by you', { change: 'deactivated' });
    } else {
      const since = current.inactive!.since;
      store.update(id, ({ inactive: _inactive, ...manager }) => ({ ...manager, activeSince: at, updatedAt: at }));
      const after = msOf(since);
      const missed = store.messages(id).filter((message) => message.kind === 'assistant' && msOf(message.at) >= after);
      const taskUpdates = missed.filter((message) => message.kind === 'assistant' && message.taskReport).length;
      const automationReports = missed.filter((message) => message.kind === 'assistant' && message.automationReport).length;
      const span = Math.max(0, this.now() - after);
      const checksSkipped = current.cronMinutes > 0 ? Math.floor(span / (current.cronMinutes * 60_000)) : 0;
      const jobRunsSkipped = current.jobs.filter((job) => job.enabled).reduce((sum, job) => sum + Math.floor(span / (job.everyMinutes * 60_000)), 0);
      const heard = [taskUpdates > 0 ? plural(taskUpdates, 'task update') : '', automationReports > 0 ? plural(automationReports, 'automation report') : ''].filter(Boolean);
      const skipped = [checksSkipped > 0 ? plural(checksSkipped, 'check') : '', jobRunsSkipped > 0 ? plural(jobRunsSkipped, 'job run') : ''].filter(Boolean);
      const meanwhile = [heard.join(', '), skipped.length > 0 ? `${skipped.join(' and ')} skipped` : ''].filter(Boolean).join('; ');
      this.addActivityNotice(id, `Reactivated by you.${meanwhile ? ` While inactive: ${meanwhile}.` : ''}${catchUp ? ' Catching up now.' : ''}`, {
        change: 'reactivated', since, taskUpdates, automationReports, checksSkipped, jobRunsSkipped, catchUp,
      });
      if (store.state(id).followups.length > 0) this.scheduleFollowup(id);
      if (catchUp) this.enqueue(id, { kind: 'watch', forced: true });
    }
    this.reschedule();
    this.deps.onActivityChange?.(id);
    return true;
  }

  private addActivityNotice(id: string, text: string, activity: ManagerActivityNotice): void {
    this.publish(id, { id: randomUUID(), seq: this.deps.store.nextSeq(id), at: this.iso(), kind: 'notice', text, activity }, true);
    this.emitChange(id);
  }

  async remove(id: string, ctx: ManagerTelemetryContext = {}): Promise<boolean> {
    const existing = this.deps.store.get(id);
    if (!existing) return false;
    const runtime = this.runtime(id);
    runtime.deleted = true;
    runtime.queue = [];
    if (runtime.retry) clearTimeout(runtime.retry);
    const followup = this.followupTimers.get(id);
    if (followup) clearTimeout(followup);
    this.followupTimers.delete(id);
    this.watchCodexOwner(id);
    this.interrupt(runtime);
    this.deps.store.mutate((managers) => managers.filter((manager) => manager.id !== id));
    this.unrecovered.delete(id);
    // The whole turn, not just its session: one still in its watch gate or setup writes state after.
    const pending = runtime.active?.settled;
    if (pending) await Promise.race([pending, new Promise((resolve) => setTimeout(resolve, STOP_GRACE_MS * 2).unref?.())]);
    this.leases.get(id)?.();
    this.deps.store.removeFiles(id);
    this.runtimes.delete(id);
    // A summary still in flight must not bring the row back.
    this.changes.delete(id);
    this.terminalStates.delete(id);
    this.pushedAttention.delete(id);
    this.deps.emit('manager-change', { id, deleted: true });
    this.deps.telemetry?.track('manager_deleted', managerAgeLabel(existing.createdAt, this.now()), ctx);
    this.reschedule();
    return true;
  }

  // ---- chat --------------------------------------------------------------------------------

  private publishTerminal(id: string, message: ManagerMessage): void {
    if (message.kind === 'assistant') {
      const reply = nativeReply(this.deps.store, id, message);
      if (!reply) return;
      const written = this.publish(id, reply.message, true);
      this.settleAsks(id, written, reply.judgement.closes);
      const body = alertBody(reply.judgement);
      if (body && reply.firstAttention) this.alert(id, written, body, reply.judgement.important ? 'message' : 'question');
    } else this.publish(id, message, true);
    this.emitChange(id);
  }

  private async retractPausedInputs(id: string): Promise<void> {
    const { store } = this.deps;
    const manager = store.get(id);
    if (!manager?.inactive) return;
    const owner = scopedTerminalOwner(manager, store.dir(id), 'registered');
    if (!owner?.threadId) return;
    const pending = store.messages(id).some(m => m.kind === 'user' && m.terminalDelivery
      && m.terminalDelivery.status !== 'delivered' && m.terminalDelivery.status !== 'queued');
    const wake = store.state(id).terminalWake;
    if (!pending && (!wake || wake.status === 'queued' || wake.turnId)) return;
    await syncTerminalDelivery(store, id, message => this.publishTerminal(id, message), async () => {
      await this.agentSecretEnv(await this.sources(manager));
    }, () => false, () => this.now(), { generation: owner.generation });
  }

  private pendingScreen(manager: Manager) {
    if (!this.deps.reopenScreen) return;
    const claude = pendingClaude(manager, this.deps.store);
    if (claude) return claude;
    const openCode = this.deps.openCodeScreens?.pendingSession(manager);
    if (openCode) return { ...openCode, runner: 'opencode' as const };
  }

  /** Sync this manager's plan files, ending a file-withdrawn plan's workers. A hook process syncs without cancelling,
   *  so on an idle project the terminal's turn end is what stops them. Calls while one runs share one more pass. */
  syncManagerPlans(id: string): Promise<void> {
    const queued = this.queuedPlanSyncs.get(id);
    if (queued) return queued;
    const run: Promise<void> = (this.runningPlanSyncs.get(id) ?? Promise.resolve()).catch(() => undefined).then(async () => {
      this.queuedPlanSyncs.delete(id);
      this.runningPlanSyncs.set(id, run);
      const manager = this.deps.store.get(id);
      if (!manager || this.disposed) return;
      for (const source of await this.sources(manager)) {
        if (source.available) await this.syncPlanFiles(source.id, this.projectRecords(source), () => source.runs());
      }
    }).finally(() => { if (this.runningPlanSyncs.get(id) === run) this.runningPlanSyncs.delete(id); });
    this.queuedPlanSyncs.set(id, run);
    this.settling.add(run);
    void run.catch(() => undefined).finally(() => this.settling.delete(run));
    return run;
  }

  /** A native turn changed. The regular sync still verifies the owner and projects durable messages. */
  terminalChanged(id: string): void {
    if (this.disposed) return;
    void this.syncManagerPlans(id).catch((error: unknown) => {
      console.warn(`[cezar] manager ${id} plan files: ${error instanceof Error ? error.message : String(error)}`);
    });
    if (this.syncingTerminals.has(id)) {
      this.pendingTerminalChanges.add(id);
      return;
    }
    const manager = this.deps.store.get(id);
    if (manager) this.syncTerminal(manager);
  }

  private finishedTerminalSync(id: string, sync: Promise<unknown>) {
    this.syncingTerminals.delete(id);
    this.settling.delete(sync);
    if (this.pendingTerminalChanges.delete(id)) this.terminalChanged(id);
  }

  private watchCodexOwner(id: string, generation?: string): void {
    const previous = this.codexTurnWatches.get(id);
    if (previous?.generation === generation) return;
    previous?.watcher.close();
    this.codexTurnWatches.delete(id);
    if (!generation) return;
    // The Codex foreground bridge atomically replaces its generation file on turn start and finish.
    // Watch the directory so a rename keeps the subscription. Periodic sync covers a missed event.
    try {
      const watcher = watch(join(this.deps.store.dir(id), 'terminal'), { persistent: false }, (_event, name) => {
        if (name === generation + '.json' || name === 'current.json') this.terminalChanged(id);
      });
      watcher.once('error', () => {
        watcher.close();
        if (this.codexTurnWatches.get(id)?.watcher === watcher) this.codexTurnWatches.delete(id);
      });
      this.codexTurnWatches.set(id, { generation, watcher });
    } catch { /* The polling fallback also works on filesystems without watch support. */ }
  }

  private syncTerminal(manager: Manager): void {
    const id = manager.id;
    if (this.disposed || this.syncingTerminals.has(id)) return;
    const claude = this.deps.claudeScreen?.(manager);
    if (claude) {
      this.watchCodexOwner(id);
      this.expireTerminalQuestions(id, claude.generation);
      this.syncingTerminals.add(id);
      const sync = claude.syncHistory(this.deps.store, message => this.publishTerminal(id, message), async () => {
        await this.agentSecretEnv(await this.sources(manager));
      });
      this.settling.add(sync);
      void sync.catch(() => { /* Reconcile new native rows on the next tick. */ }).finally(() => {
        this.finishedTerminalSync(id, sync);
      });
      const state = this.deps.store.state(id);
      if (state.followups.length && !state.terminalWake) this.scheduleFollowup(id);
      return;
    }
    if (manager.inactive) {
      this.watchCodexOwner(id);
      this.syncingTerminals.add(id);
      const retract = this.retractPausedInputs(id);
      this.settling.add(retract);
      void retract.catch(() => { /* Reconcile the receipt when the daemon is reachable. */ }).finally(() => {
        this.finishedTerminalSync(id, retract);
      });
      return;
    }
    const maySubmit = () => !this.disposed && !this.deps.releaseHoldActive?.() && !this.deps.restartGate?.holding;
    const openCode = this.deps.openCodeScreens;
    const screen = openCode?.get(manager);
    if (openCode && screen) {
      this.watchCodexOwner(id);
      this.terminalRetryAt.delete(id);
      this.syncingTerminals.add(id);
      const sync = (async () => {
        const sources = await this.sources(manager);
        if (!sources.some(s => s.available && s.id === screen.projectId && s.root === screen.root)) return;
        await this.agentSecretEnv(sources);
        await openCode.sync(id, message => this.publishTerminal(id, message), maySubmit, this.now());
        const state = this.deps.store.state(id);
        if (state.followups.length && !state.terminalWake) this.scheduleFollowup(id);
      })();
      this.settling.add(sync);
      void sync.catch(() => { /* The same input ID can be reconciled when the TUI returns. */ }).finally(() => {
        this.finishedTerminalSync(id, sync);
      });
      return;
    }
    const dir = this.deps.store.dir(id);
    const live = eligibleTerminalOwner(manager, dir);
    this.watchCodexOwner(id, live?.generation);
    this.expireTerminalQuestions(id, live?.generation);
    const reopen = this.deps.reopenTerminal;
    if (!live && ((this.terminalRetryAt.get(id) ?? 0) > this.now() || !maySubmit())) return;
    this.syncingTerminals.add(id);
    const sync = (async () => {
      const owner = live ?? this.pendingScreen(manager) ?? (reopen && eligibleTerminalOwner(manager, dir, 'recoverable'));
      if (!owner) return;
      if (!live) {
        const state = this.deps.store.state(id);
        const hasWork = 'sessionId' in owner || !!owner.activeTurnId || (state.terminalWake && terminalWakeEnabled(manager, state.terminalWake))
          || (manager.followUp !== false && state.followups.length > 0)
          || this.deps.store.messages(id).some(m => m.kind === 'user' && m.terminalDelivery && m.terminalDelivery.status !== 'delivered');
        if (!hasWork) return;
        // Give the new TUI time to attach. A crash can also leave the old lease until its timeout.
        this.terminalRetryAt.set(id, this.now() + MANAGER_LEASE_STALE_MS);
        const source = (await this.sources(manager)).find(project => project.id === owner.projectId && project.root === owner.root && project.available);
        if (!source) return;
        const account = await this.deps.accountLimit?.('sessionId' in owner ? owner.runner : 'codex', manager.agentProfile, source.root);
        if (account?.until && account.until > this.now()) {
          this.terminalRetryAt.set(id, account.until);
          return;
        }
        const current = this.deps.store.get(id);
        const latest = current && ('sessionId' in owner ? this.pendingScreen(current)
          : eligibleTerminalOwner(current, dir, 'recoverable'));
        if (this.disposed || !maySubmit() || !current || latest?.generation !== owner.generation) {
          this.terminalRetryAt.delete(id);
          return;
        }
        if ('sessionId' in owner) await this.deps.reopenScreen?.(id, owner);
        else await reopen?.(current, owner);
        return;
      }
      if (live?.threadId) this.terminalRetryAt.delete(id);
      await syncTerminalDelivery(this.deps.store, id, message => this.publishTerminal(id, message), async () => { await this.agentSecretEnv(await this.sources(manager)); }, maySubmit, () => this.now());
      const state = this.deps.store.state(id);
      if (state.followups.length && !state.terminalWake) this.scheduleFollowup(id);
    })();
    this.settling.add(sync);
    void sync.catch(() => { /* A disconnected daemon retains the durable input for reconciliation. */ }).finally(() => {
      this.finishedTerminalSync(id, sync);
    });
  }

  send(id: string, text: string, attachments: AttachmentInput[] = [], askId?: string, openingTerminal?: string, messageId: string = randomUUID()): boolean {
    if (!this.deps.store.get(id)) return false;
    const messages = this.deps.store.messages(id);
    // A second answer to one card is a double submit: the first already woke the manager (#2293).
    const target = askId === undefined ? undefined : messages.find((message) => message.id === askId);
    if (target?.kind === 'assistant' && target.ask && target.askAnswer !== undefined) return true;
    // A card answers itself alone, superseded or not. A composer reply answers nothing cezar can
    // name, so it only flags the open cards no newer card re-asked (Questions inbox spec § Relevance).
    const superseded = supersededAskIds(messages);
    const open = messages.filter(openAsk);
    const answered = askId === undefined ? [] : open.filter((message) => message.id === askId);
    const native = answered.find((message) => message.nativeQuestion);
    const mirrored = native && this.terminalQuestionOf(id, native.id);
    if (mirrored) {
      if (mirrored.closed || mirrored.answers) {
        this.expireNativeQuestion(id, native);
        return true;
      }
      mirrored.answers = userInputAnswers(mirrored.card.ask.questions, text);
      this.settleTerminalQuestion(mirrored);
    } else if (native) {
      const turn = this.runtime(id).active;
      const request = turn?.nativeQuestion;
      if (request?.card.id !== native.id || !turn?.session?.answerNativeQuestion?.(request.requestId, text)) {
        this.expireNativeQuestion(id, native);
        return true;
      }
      delete turn.nativeQuestion;
    }
    for (const message of answered) {
      const written = this.publish(id, { ...message, askAnswer: text || 'Sent attachments' }, true);
      // Asked from a session the chat never saw: `Header: choice` alone answers nothing.
      if (!message.nativeQuestion && message.turn !== 'chat') this.addNote(id, askNote(message));
      // The inbox hands this answer to the task question it copies (`about.ask`); a relay would send it twice.
      const relayed = (message.ask.about ?? []).flatMap((ref) => ('task' in ref && ref.ask ? [`[[task:${ref.task}]]`] : []));
      if (relayed.length > 0) this.addNote(id, `cezar already delivers the user's answer to «${cardHeaders(message.ask)}» to ${relayed.join(', ')}: do not pass it on with \`cez-manager task say\`.`.slice(0, 2_000));
      if (written.kind === 'assistant') this.askChanged(id, written, true);
    }
    const replied = askId === undefined ? open.filter((message) => !superseded.has(message.id)) : [];
    for (const message of replied) {
      this.flagAsk(id, message, { why: 'replied-in-chat', detail: `you replied in the chat ${ageLabel(this.now() - msOf(message.at))} after it was asked`, since: this.iso() });
    }
    const seq = this.deps.store.nextSeq(id);
    const files = attachments.map((attachment) => this.deps.store.saveAttachment(id, attachment, seq));
    const manager = this.deps.store.get(id)!;
    // A closed Codex terminal only takes the message while Codex is still this manager's agent; a live one always does.
    const closedCodex = !manager.runner || manager.runner === 'codex' ? 'registered' as const : undefined;
    const terminal = !native && eligibleTerminalOwner(manager, this.deps.store.dir(id), closedCodex);
    const pendingLaunch = openingTerminal ?? pendingTerminalLaunch(messages);
    const mainId = mainProjectId(manager);
    const launching = manager.autonomous && !manager.inactive && mainId !== undefined
      && managerAccessOf(manager, mainId) === 'write' && (openingTerminal || pendingLaunch !== this.strandedCodexGeneration(manager)) ? pendingLaunch : undefined;
    const claude = this.deps.claudeScreen?.(manager);
    if (claude) this.adoptStranded(id, manager, claude.deliveryGeneration);
    const screens = this.deps.openCodeScreens;
    const preferCodex = !screens?.get(manager) && (openingTerminal || eligibleTerminalOwner(manager, this.deps.store.dir(id)));
    const openCode = preferCodex ? undefined : screens?.registered(manager, this.deps.store.dir(id));
    const savedClaude = !claude && !preferCodex && !screens?.get(manager) && this.deps.reopenScreen ? registeredClaude(manager, this.deps.store.dir(id)) : undefined;
    const generation = !native && (claude?.deliveryGeneration ?? savedClaude?.generation ?? openCode?.generation ?? (terminal ? terminal.generation : launching));
    this.publish(id, {
      ...(generation ? { terminalDelivery: { status: 'queued' as const, generation, ...(!claude && openCode ? { threadId: openCode.sessionId } : {}) } } : {}),
      id: messageId,
      seq,
      at: this.iso(),
      kind: 'user',
      sourceTasks: [...answered, ...replied].flatMap((message) => message.sourceTasks ?? taskSources(message.text)),
      text,
      ...(files.length > 0 ? { attachments: files.map((file) => file.saved) } : {}),
    }, true);
    if (native) return true;
    if (generation) { if (!claude) this.syncTerminal(manager); return true; }
    const images: ContentBlock[] = attachments.flatMap((attachment) => (isImageMediaType(attachment.mediaType)
      ? [{ type: 'image' as const, source: { type: 'base64' as const, media_type: attachment.mediaType, data: attachment.data } }]
      : []));
    const item: QueueItem = { kind: 'chat', text, images, paths: files.map((file) => file.path), messageIds: [messageId] };
    // A message typed while a limit holds carries the one waiting for it, and runs now.
    const pending = this.deps.store.state(id).resume?.chat;
    if (pending) {
      this.clearResume(id, true);
      item.text = [pending.text, text].filter(Boolean).join('\n\n');
      item.paths = [...pending.paths, ...item.paths];
      item.messageIds = [...pending.messageIds, ...item.messageIds];
    }
    this.enqueue(id, item);
    return true;
  }

  /** Interrupts the running turn. A message queued behind it still runs: it was never stopped. */
  stop(id: string): boolean {
    if (!this.deps.store.get(id)) return false;
    const runtime = this.runtime(id);
    this.interrupt(runtime);
    // Also "Don't resume": the limit still holds, but nothing replays when it lifts.
    this.clearResume(id, true);
    return true;
  }

  /**
   * An agent account is signed in again (spec 2026-11-18-inline-account-reconnect): every manager
   * whose latest chat turn failed on that login re-runs it, once. Watch and job turns wait for
   * their next tick.
   */
  /** Does any manager's latest chat turn wait on this login? */
  hasAuthFailed(provider: string, profileId: string): boolean {
    return this.deps.store.list().some((manager) => {
      if (manager.inactive) return false;
      const failure = this.latestAuthFailedChat(manager.id)?.authFailure;
      return failure?.provider === provider && failure.profileId === profileId;
    });
  }

  resumeAuthFailed(provider: string, profileId: string): Array<{ managerId: string; title: string }> {
    const resumed: Array<{ managerId: string; title: string }> = [];
    // A chain row waiting on this login is open again.
    this.releaseAuthHolds(provider, profileId);
    for (const manager of this.deps.store.list()) {
      // A replay is a model call: an inactive manager keeps its reconnect card instead.
      if (manager.inactive) continue;
      const failed = this.latestAuthFailedChat(manager.id);
      if (!failed?.authFailure || failed.authFailure.provider !== provider || failed.authFailure.profileId !== profileId) continue;
      if (this.retryAuthFailedChat(manager.id)) resumed.push({ managerId: manager.id, title: manager.name });
    }
    return resumed;
  }

  private latestAuthFailedChat(id: string): Extract<ManagerMessage, { kind: 'assistant' }> | undefined {
    const latest = [...this.deps.store.messages(id)].reverse().find((message) => message.kind === 'assistant' && message.turn === 'chat');
    return latest?.kind === 'assistant' && latest.authFailure && !latest.streaming ? latest : undefined;
  }

  /** Drops the card and replays the cut-off chat. Cleared before the enqueue, so a repeat finds nothing. */
  private retryAuthFailedChat(id: string): boolean {
    const { store } = this.deps;
    const failed = this.latestAuthFailedChat(id);
    if (!failed || this.runtime(id).deleted) return false;
    const { authFailure, ...rest } = failed;
    this.publish(id, { ...rest, reconnectedAt: this.iso(), ...(authFailure ? { reconnectedFrom: authFailure } : {}) }, true);
    const retry = store.state(id).authRetry;
    store.updateState(id, (state) => ({ ...state, authRetry: undefined }));
    // A follow-up's events already moved to the notes: the next chat hears them.
    if (retry?.messageId !== failed.id) return true;
    this.enqueue(id, { kind: 'chat', ...retry.chat, images: [] });
    return true;
  }

  /** Drops the hints; `keepWindow` keeps watches and jobs waiting out the limit. */
  private clearResume(id: string, keepWindow: boolean): void {
    const { store } = this.deps;
    const resume = store.state(id).resume;
    if (!resume) return;
    store.updateState(id, (state) => ({ ...state, resume: keepWindow ? { at: resume.at, messageIds: [] } : undefined }));
    for (const message of store.messages(id)) {
      if (message.kind !== 'assistant' || !resume.messageIds.includes(message.id) || !message.resumeAt) continue;
      const { resumeAt: _resumeAt, ...rest } = message;
      this.publish(id, rest, true);
    }
  }

  /** The reset of a usage limit that ended this turn, when the provider named one (spec 2026-08-03-auto-resume-after-usage-limit). */
  private usageLimit(result: DriveResult, turn: ActiveTurn): Date | undefined {
    if (!result.error || turn.stopped || turn.timedOut || this.deps.autoResume?.() === false) return undefined;
    const now = this.now();
    const quiet = result.commands.length === 0 && result.text.length <= LIMIT_REPLY_MAX;
    return (parseUsageLimit(result.error, now) ?? (quiet ? parseUsageLimit(result.text, now) : null))?.resetAt;
  }

  /** Holds every turn until `resetAt`, then replays the chat the limit cut off. */
  private armResume(id: string, resetAt: Date, messageId: string, chat?: Extract<QueueItem, { kind: 'chat' }>): void {
    this.deps.store.updateState(id, (state) => {
      const prior = state.resume;
      const at = prior && msOf(prior.at) > resetAt.getTime() ? prior.at : resetAt.toISOString();
      const merged = chat
        ? {
            text: [prior?.chat?.text, chat.text].filter(Boolean).join('\n\n'),
            paths: [...(prior?.chat?.paths ?? []), ...chat.paths],
            messageIds: [...(prior?.chat?.messageIds ?? []), ...chat.messageIds],
          }
        : prior?.chat;
      return { ...state, resume: { at, messageIds: [...new Set([...(prior?.messageIds ?? []), messageId])], ...(merged ? { chat: merged } : {}) } };
    });
  }

  read(id: string): boolean {
    if (!this.deps.store.get(id)) return false;
    const messages = this.deps.store.messages(id);
    const top = messages.at(-1)?.seq ?? -1;
    const streaming = messages.flatMap((message) => (message.kind === 'assistant' && message.streaming ? [message.id] : [])).slice(-READ_STREAMING_LIMIT);
    const state = this.deps.store.state(id);
    if (state.readSeq !== top || state.readStreaming.join() !== streaming.join()) {
      this.deps.store.updateState(id, (current) => ({ ...current, readSeq: top, readStreaming: streaming }));
    }
    this.emitChange(id);
    return true;
  }

  /** `Check now`: ignores the key gate, and queues behind a running turn rather than being lost. */
  check(id: string): { ok: true } | ManagerRefusal {
    const manager = this.deps.store.get(id);
    if (!manager) return { error: 'manager not found', status: 404 };
    if (manager.inactive) return { error: MANAGER_INACTIVE, status: 409 };
    const runtime = this.runtime(id);
    if (!runtime.queue.some((item) => item.kind === 'watch' && item.forced)) this.enqueue(id, { kind: 'watch', forced: true });
    return { ok: true };
  }

  /**
   * A turn outlives the request that asked for it, so it reads the unscoped value. THE gate of
   * spec 2026-11-19-manager-deactivate: an inactive manager takes no turn, so it makes no model call.
   */
  private enqueue(id: string, item: QueueItem): void {
    if (this.inactive(id)) return;
    const runtime = this.runtime(id);
    runtime.queue.push(item);
    const active = runtime.active;
    if (item.kind === 'chat' && active && !active.stopped && !active.yieldToChat) {
      // Let a short turn finish, then give queued owner messages the existing Stop-and-drain path.
      active.yieldToChat = setTimeout(() => {
        if (runtime.active === active) this.interrupt(runtime);
      }, CHAT_WAIT_MS).unref?.();
    }
    this.emitChange(id);
    outsideRelayScope(() => this.pump(id));
  }

  /** Chat outranks timers, and everything the user typed meanwhile folds into one turn. */
  private takeNext(runtime: Runtime): QueueItem | undefined {
    const chats = runtime.queue.filter((item): item is Extract<QueueItem, { kind: 'chat' }> => item.kind === 'chat');
    if (chats.length > 0) {
      runtime.queue = runtime.queue.filter((item) => item.kind !== 'chat');
      return {
        kind: 'chat',
        text: chats.map((item) => item.text).filter(Boolean).join('\n\n'),
        images: chats.flatMap((item) => item.images),
        paths: chats.flatMap((item) => item.paths),
        messageIds: chats.flatMap((item) => item.messageIds),
      };
    }
    return runtime.queue.shift();
  }

  activeTurnCount(): number {
    return this.turnsInFlight().length;
  }

  resumeAfterReleaseHold(): void {
    outsideRelayScope(() => {
      for (const id of this.runtimes.keys()) this.pump(id);
    });
  }

  private pump(id: string): void {
    const runtime = this.runtime(id);
    if (this.disposed || runtime.deleted || runtime.active || this.nativeChats.has(id) || runtime.queue.length === 0 || this.deps.releaseHoldActive?.()) return;
    // A pending restart: only what the user just typed starts a turn (and the restart waits for it).
    if (this.deps.restartGate?.holding && !runtime.queue.some((item) => item.kind === 'chat')) return;
    // Queued before it was deactivated, by a path that skipped the gate's sweep (a lease retry).
    if (this.inactive(id)) {
      runtime.queue = [];
      return;
    }
    const observingTerminal = runtime.queue.every(item => item.kind === 'watch')
      && !!this.supervisionOwner(this.deps.store.get(id));
    let release;
    if (observingTerminal) {
      // Only a fenced observation uses this independent lock. The interactive owner keeps the manager lease.
      try { release = takeManagerLease(join(this.deps.store.dir(id), 'terminal', 'watch'), () => this.interrupt(runtime)); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ELOCKED') throw error; }
    } else release = this.tryLease(id);
    if (!release) {
      // A timed watch is the other cockpit's to fire; a message or a Check now the user asked for here waits.
      // So does a follow-up: its events wait in state, and only a process holding the lease takes them.
      runtime.queue = runtime.queue.filter((item) => item.kind === 'chat' || item.kind === 'followup' || (item.kind === 'watch' && item.forced));
      if (runtime.retry || runtime.queue.length === 0) return;
      if (runtime.retries >= LEASE_RETRY_LIMIT) {
        const sent = runtime.queue.some((item) => item.kind === 'chat');
        const asked = sent || runtime.queue.some((item) => item.kind === 'watch');
        const followup = runtime.queue.some((item) => item.kind === 'followup');
        runtime.queue = [];
        runtime.retries = 0;
        // The user asked for nothing here: its events wait in state, and it tries again later.
        if (followup) this.scheduleFollowup(id, FOLLOWUP_LEASE_RETRY_MS);
        if (asked) this.addNotice(id, `Another cezar on this machine kept this manager busy. ${sent ? 'Send that again.' : 'Check again later.'}`);
        return;
      }
      runtime.retries += 1;
      runtime.retry = setTimeout(() => {
        runtime.retry = undefined;
        this.pump(id);
      }, LEASE_RETRY_MS);
      runtime.retry.unref?.();
      return;
    }
    runtime.retries = 0;
    const item = this.takeNext(runtime);
    if (!item) {
      release();
      return;
    }
    // A turn that died with its process holds no lease: a fresh one here finds its reply still streaming.
    if (!observingTerminal && this.unrecovered.has(id)) this.sweep(id, item.kind === 'chat' || item.kind === 'resume');
    const turn: ActiveTurn = {
      observingTerminal,
      // A follow-up acts like a chat turn, in the chat's session: it may start and steer tasks.
      kind: item.kind === 'resume' || item.kind === 'followup' ? 'chat' : item.kind,
      started: false,
      stopped: false,
      ...(item.kind === 'chat' && item.images.length > 0 ? { images: item.images } : {}),
      ...(item.kind === 'chat' ? { messageIds: item.messageIds } : {}),
    };
    runtime.active = turn;
    turn.limit = setTimeout(() => {
      turn.timedOut = true;
      if (runtime.active === turn) this.interrupt(runtime);
    }, this.deps.turnLimitMs ?? TURN_LIMIT_MS);
    turn.limit.unref?.();
    const running = this.runTurn(id, item, turn)
      .catch((error) => console.warn(`[cezar] manager ${id}: ${error instanceof Error ? error.message : String(error)}`))
      .finally(() => {
        if (turn.stopTimer) clearTimeout(turn.stopTimer);
        clearTimeout(turn.yieldToChat);
        clearTimeout(turn.limit);
        release();
        if (runtime.active === turn) runtime.active = undefined;
        this.settling.delete(running);
        if (runtime.deleted) return;
        this.emitChange(id);
        this.pump(id);
        this.reschedule();
      });
    turn.settled = running;
    this.settling.add(running);
  }

  // ---- one turn ----------------------------------------------------------------------------

  private async runTurn(id: string, item: QueueItem, turn: ActiveTurn): Promise<void> {
    const manager = this.deps.store.get(id);
    if (!manager) return;
    const { store } = this.deps;
    if (item.kind === 'resume') {
      const resume = store.state(id).resume;
      if (!resume || msOf(resume.at) > this.now()) return;
      this.clearResume(id, false);
      if (!resume.chat) return;
      // Pasted images are not kept as blocks; their saved paths still reach the prompt.
      item = { kind: 'chat', ...resume.chat, images: [] };
      turn.messageIds = item.messageIds;
    }
    if (item.kind === 'watch') {
      if (turn.observingTerminal && !item.forced && this.checkDueAt(manager, store.state(id)) > this.now()) return;
      // Stamped first: a snapshot that throws must wait for the next tick, not retry in a loop.
      store.updateState(id, (state) => ({ ...state, lastCheckAt: this.iso() }));
      const snapshot = await this.snapshot(id);
      // Deleted meanwhile: writing the gate's state would bring the directory back.
      if (!snapshot || !store.get(id)) return;
      this.collapseDuplicateCards(id);
      await this.dismissStaleMerges(id, snapshot);
      await this.dismissStaleEnables(id, snapshot);
      const { fresh, kept } = gateAttention(snapshot, store.state(id).reported);
      if (!turn.observingTerminal) this.pushWaitingTasks(id, fresh);
      // Keys a failed turn could not report stay fresh, so none left means the failure is over.
      store.updateState(id, (state) => ({ ...state, reported: kept, ...(fresh.length === 0 ? { watchFailures: 0 } : {}) }));
      // The brake that makes a 15-minute default affordable: a quiet repository costs nothing.
      if (fresh.length === 0 && !item.forced) {
        this.emitChange(id);
        return;
      }
      await this.watchTurn(id, manager, snapshot, fresh, item.forced, turn);
      return;
    }
    if (item.kind === 'chat') {
      // Only the session the user talks to needs them, and only a turn that landed has heard them.
      // Task events still owed a follow-up ride along: the user asking first answers them too.
      const { notes, followups: pending } = store.state(id);
      const followups = pending.slice(0, FOLLOWUP_BATCH_SIZE);
      turn.sourceTasks = [...item.messageIds.flatMap((messageId) => store.message(id, messageId)?.sourceTasks ?? []), ...taskSources([item.text, ...notes, ...followups.map((entry) => entry.line)].join('\n'))];
      const heard = (await this.visibleTurn(id, manager, chatPrompt(item.text, notes, item.paths, item.messageIds, followups.map((entry) => entry.line), this.openCards(id, turn)), 'chat', turn, undefined, item)) === 'heard';
      if (heard) this.consumeNotes(id, notes, followups);
      return;
    }
    if (item.kind === 'followup') {
      const { notes, followups: pending, resume } = store.state(id);
      const followups = pending.slice(0, FOLLOWUP_BATCH_SIZE);
      // Nothing left (a chat took them up), or a usage limit holds: `tick` brings it back after.
      if (followups.length === 0 || (resume && msOf(resume.at) > this.now())) return;
      turn.sourceTasks = taskSources(followups.map((entry) => entry.line).join('\n'));
      const outcome = await this.visibleTurn(id, manager, followupPrompt(followups.map((entry) => entry.line), notes, this.openCards(id, turn)), 'chat', turn);
      if (outcome === 'heard') this.consumeNotes(id, notes, followups);
      // Failed: no retry that could bill in a loop; the next chat hears them instead.
      else if (outcome === 'failed' && store.get(id) && !this.disposed) {
        store.updateState(id, (state) => ({
          ...state,
          // Only the status line: notes reach every later prompt unfenced, the task's words must not.
          notes: [...state.notes, ...followups.map((entry) => followupHeadline(entry.line))].slice(-20),
          followups: withoutHeard(state.followups, followups),
        }));
        if (store.state(id).followups.length > 0) this.scheduleFollowup(id);
      }
      return;
    }
    if (item.jobId === FACTORY_REPORT_JOB) {
      await this.runFactoryReport(id);
      return;
    }
    const job = manager.jobs.find(candidate => candidate.id === item.jobId);
    if (!job?.enabled || jobDueAt(manager, job) > this.now() || store.state(id).terminalWake?.job?.id === job.id) return;
    const lastRunAt = this.iso();
    store.update(id, current => ({
      ...current, jobs: current.jobs.map(candidate => candidate.id === job.id ? { ...candidate, lastRunAt } : candidate),
    }));
    turn.sourceTasks = taskSources(job.prompt);
    const outcome = await this.visibleTurn(id, manager, jobPrompt(job.name, job.prompt, this.openCards(id)), 'job', turn, job.name);
    // Due again, so it runs as soon as the limit lifts.
    if (outcome === 'limited') {
      store.update(id, (current) => ({
        ...current,
        jobs: current.jobs.map((candidate) => (candidate.id === job.id ? { ...candidate, lastRunAt: job.lastRunAt } : candidate)),
      }));
    }
  }

  /** The factory publishes this artifact itself, including while a native terminal holds the manager lease. */
  private async runFactoryReport(id: string): Promise<void> {
    const { store } = this.deps;
    const claim = await withLifecycleFileLock(join(store.dir(id), 'terminal', 'delivery.lock'), async () => {
      const manager = store.get(id);
      const job = manager?.jobs.find(candidate => candidate.id === FACTORY_REPORT_JOB);
      if (!manager || manager.inactive || !job?.enabled || jobDueAt(manager, job) > this.now()
        || this.disposed || this.deps.releaseHoldActive?.() || this.deps.restartGate?.holding) return;
      const runAt = this.iso();
      store.update(id, current => ({ ...current, jobs: current.jobs.map(candidate =>
        candidate.id === job.id ? { ...candidate, lastRunAt: runAt } : candidate) }));
      const projectId = mainProjectId(manager);
      return projectId ? { projectId, jobName: job.name, runAt } : undefined;
    }).catch(error => {
      if (!(error instanceof LifecycleConflictError)) throw error;
      return undefined;
    });
    if (!claim || !this.deps.factoryWeeklyReport) return;
    const { projectId, runAt, jobName } = claim;
    const source = (await this.deps.projects().catch(() => [])).find(project => project.id === projectId && project.available);
    if (!source) return;
    const report = await this.deps.factoryWeeklyReport(source, new Date(runAt)).catch(() => undefined);
    this.postDirect(id, {
      messageId: `${FACTORY_REPORT_JOB}:${runAt}`, turn: 'job', attentionKeys: [], fields: { jobName },
      text: report ? `${report.text}\n\n[Weekly factory report](/api/v1/p/${encodeURIComponent(projectId)}/factory/reports/${report.name})`
        : 'The weekly factory report could not be written.',
    });
  }

  /** Drops exactly what a turn heard: anything that arrived during it stays for the next. */
  private consumeNotes(id: string, notes: string[], followups: PendingFollowup[]): void {
    if (notes.length === 0 && followups.length === 0) return;
    this.deps.store.updateState(id, (state) => ({
      ...state,
      notes: state.notes.slice(notes.length),
      followups: withoutHeard(state.followups, followups),
    }));
    if (this.deps.store.state(id).followups.length > 0) this.scheduleFollowup(id);
  }

  private addNote(id: string, note: string): void {
    this.deps.store.updateState(id, (state) => ({ ...state, notes: [...state.notes, note].slice(-20) }));
  }

  /** `heard` when the agent really took the turn. */
  private async visibleTurn(
    id: string,
    manager: Manager,
    prompt: string,
    kind: ManagerTurnKind,
    turn: ActiveTurn,
    jobName?: string,
    chat?: Extract<QueueItem, { kind: 'chat' }>,
  ): Promise<TurnOutcome> {
    const { store } = this.deps;
    // Before the reply's slot: a switch notice reads above the answer it explains.
    const plan = await this.chainPlan(id, manager);
    let base = {
      sourceTasks: turn.sourceTasks ?? [], id: randomUUID(), seq: store.nextSeq(id), at: this.iso(), kind: 'assistant' as const, turn: kind,
      ...(jobName ? { jobName } : {}),
      ...(plan ? { agent: plan.infos[plan.row.slot]!.ref } : {}),
    };
    let sent = this.publish(id, { ...base, text: '', streaming: true, commands: [] }, true);
    let keyframe = 0;
    let throttle: NodeJS.Timeout | undefined;
    let read: Progress = () => ({ text: '', commands: [] });
    const flush = () => {
      throttle = undefined;
      const latest = read();
      // Output stays for the final frame: every open tab parses these ten times a second. A task
      // start keeps its line, so the card appears while the turn is still running.
      const commands = latest.commands.map((command) => {
        if (/\btask create\b/.test(command.summary)) return command;
        const { output: _output, ...rest } = command;
        return rest;
      });
      const text = judged(latest.text).text.replace(STREAMING_ASK, '').trim();
      // Diffed after redaction: a secret completing mid-stream rewrites the prefix, a full frame.
      const live = store.setLiveMessage(id, { ...base, text, commands, streaming: true });
      if (live.kind !== 'assistant' || sent.kind !== 'assistant') return;
      const before = sent;
      sent = live;
      if (!live.text.startsWith(before.text) || live.text.length >= Math.max(keyframe * 2, KEYFRAME_FLOOR)) {
        keyframe = live.text.length;
        this.deps.emit('manager-message', { managerId: id, message: live });
        return;
      }
      const sameCommands = JSON.stringify(before.commands) === JSON.stringify(live.commands);
      if (sameCommands && live.text.length === before.text.length) return;
      this.deps.emit('manager-delta', {
        managerId: id,
        messageId: base.id,
        offset: before.text.length,
        append: live.text.slice(before.text.length),
        ...(sameCommands ? {} : { commands: live.commands }),
      });
    };
    const startedAt = this.now();
    turn.ledgerMessageId = base.id;
    const chain = await this.driveChain(id, manager, plan, prompt, turn, (progress) => {
      read = progress;
      if (!throttle) {
        throttle = setTimeout(flush, STREAM_THROTTLE_MS);
        throttle.unref?.();
      }
    }, {
      // The reply a limit cut off stays, marked; the backup answers in a new one below the notice.
      cutOff: (partial, ref) => {
        if (throttle) clearTimeout(throttle);
        throttle = undefined;
        read = () => ({ text: '', commands: [] });
        const text = judged(partial.text.replace(QUIET_LINE, '').trim()).text;
        // The CLI's own limit or login line, echoed as the reply, is what the notice already says.
        const echo = partial.commands.length === 0 && classifyManagerFailure(text) !== 'unknown';
        if ((!text || echo) && partial.commands.length === 0) return;
        this.publish(id, { ...base, agent: ref, text, streaming: false, commands: partial.commands, cutOff: true }, true);
        base = { ...base, id: randomUUID() };
      },
      resumed: () => {
        base = { ...base, seq: store.nextSeq(id), at: this.iso() };
        keyframe = 0;
        turn.ledgerMessageId = base.id;
        sent = this.publish(id, { ...base, text: '', streaming: true, commands: [] }, true);
      },
    }).catch((error: unknown) => ({ result: turnFailure(error), ran: manager } as ChainOutcome));
    const result = chain.result;
    if (chain.ref) base = { ...base, agent: chain.ref };
    this.reportTurn(chain.ran, turn, startedAt, result);
    if (throttle) clearTimeout(throttle);
    if (!store.get(id)) return 'failed';
    this.addCost(id, result.costUsd);
    const resetAt = chain.exhaustedUntil ?? this.usageLimit(result, turn);
    const cause = result.error ? failureCause(result.error, result.text) : undefined;
    const failed = cause && !turn.stopped && !resetAt ? this.recordFailure(id, kind, cause, result.runner) : undefined;
    // A rejected login renders the reconnect card, and a reconnect of that account re-runs the chat.
    const authFailure = failed && !turn.timedOut && classifyManagerFailure(cause!) === 'auth'
      ? { provider: result.runner ?? await this.runnerOf(chain.ran), profileId: chain.ran.agentProfile ?? DEFAULT_AGENT_ACCOUNT_ID }
      : undefined;
    if (kind === 'chat' && chat) {
      store.updateState(id, (state) => ({
        ...state,
        authRetry: authFailure ? { messageId: base.id, chat: { text: chat.text, paths: chat.paths, messageIds: chat.messageIds } } : undefined,
      }));
    }
    // The CLI's own error line, echoed as the reply, is the cause the human line replaces.
    const reply = failed && result.text.trim() === cause?.trim() ? '' : result.text;
    const judgement = judged(reply.replace(QUIET_LINE, '').trim());
    const final = this.publish(id, {
      ...base,
      text: judgement.text,
      sourceTasks: taskSources(judgement.text).length ? taskSources(judgement.text) : turn.sourceTasks,
      ...judgedFields(judgement),
      streaming: false,
      commands: result.commands,
      ...(turn.timedOut ? { error: TURN_LIMIT_ERROR } : turn.stopped ? { stopped: true } : {}),
      ...(resetAt ? { resumeAt: resetAt.toISOString() } : failed ? { error: failed } : {}),
      ...(authFailure ? { authFailure } : {}),
      ...(this.deps.costVisible() && result.costUsd > 0 ? { costUsd: result.costUsd } : {}),
    }, true);
    this.settleAsks(id, final, judgement.closes);
    if (resetAt) {
      this.armResume(id, resetAt, base.id, chat);
      return 'limited';
    }
    const body = alertBody(judgement);
    if (body) this.alert(id, base, body, judgement.important ? 'message' : 'question');
    const heard = !result.error && !turn.stopped;
    // A turn that got through proves the limit lifted (or the account changed).
    if (heard && kind === 'chat') this.clearResume(id, false);
    return heard ? 'heard' : 'failed';
  }

  /**
   * A linked automation's finished run, posted straight into the chat with no model turn (spec
   * § Automation reports). The message id is derived from the run, and the chat file is the
   * ledger: a restart, a second cockpit or a repeated terminal event finds it and posts nothing.
   */
  reportAutomationRun(input: AutomationRunReport): 'posted' | 'duplicate' | 'skipped' | 'gone' {
    const { store } = this.deps;
    const manager = store.get(input.managerId);
    if (!manager) return 'gone';
    if (input.mode === 'none' || (input.mode === 'notify-on-failure' && input.outcome === 'success')) return 'skipped';
    const id = manager.id;
    const messageId = `automation-report:${input.projectId}/${input.runId}:${input.outcome}`;
    if (store.message(id, messageId)) return 'duplicate';
    const card = `[[task:${input.projectId}/${input.runId}]]`;
    const reason = input.reason?.split('\n').find((line) => line.trim())?.trim().slice(0, REPORT_REASON_LIMIT);
    const failure = `**${input.automationName}** failed${reason ? `: ${reason}` : '.'}${input.resumesAt ? `\nIt resumes on its own at ${input.resumesAt}.` : ''}`;
    const text = input.outcome === 'success'
      ? `${input.text?.trim() || `**${input.automationName}** finished without a final message.`}\n\n${card}`
      : `${failure}\n\n${card}`;
    const headline = input.outcome === 'failure' ? `${input.automationName} failed${reason ? `: ${reason}` : ''}`.slice(0, HEADLINE_LIMIT) : undefined;
    this.postDirect(id, {
      messageId,
      turn: 'job',
      text,
      ...(headline ? { headline } : {}),
      fields: { jobName: input.automationName, automationReport: { projectId: input.projectId, automationId: input.automationId, runId: input.runId, outcome: input.outcome } },
      attentionKeys: input.attentionKeys,
    });
    this.addNote(id, `Automation "${input.automationName}" ${input.outcome === 'success' ? 'finished' : 'failed'}; cezar posted it to the chat for you: ${card}${input.outcome === 'failure' && reason ? ` (${reason})` : ''}`);
    return 'posted';
  }

  /**
   * The one path a server-side message takes into a chat (automation reports, task cards): no
   * model turn, the watch's keys marked reported, the unread dot, and for an important one the
   * OS notification. The caller's derived id makes the chat file its ledger.
   */
  private postDirect(id: string, post: DirectPost): ManagerMessage {
    const { store } = this.deps;
    const written = this.publish(id, {
      ...post.fields,
      id: post.messageId,
      seq: store.nextSeq(id),
      at: this.iso(),
      kind: 'assistant',
      turn: post.turn,
      text: post.text,
      streaming: false,
      commands: [],
      ...(post.headline ? { important: true, headline: post.headline } : {}),
    }, true);
    if (post.attentionKeys.length > 0) {
      const reportedAt = this.iso();
      // The watch already has its answer for this: its keys must not buy a second turn.
      store.updateState(id, (state) => ({
        ...state,
        reported: { ...state.reported, ...Object.fromEntries(post.attentionKeys.map((key) => [key, reportedAt])) },
      }));
    }
    this.emitChange(id);
    if (post.headline) this.alert(id, written, post.headline, reportKind(post.fields));
    return written;
  }

  // ---- questions (spec 2026-11-17-questions-inbox) -----------------------------------------

  clock(): number {
    return this.now();
  }

  /** The Questions inbox provider's subscription: every card opened, closed or flagged. */
  onAskChange(listener: (change: ManagerAskChange) => void): () => void {
    this.askListeners.add(listener);
    return () => this.askListeners.delete(listener);
  }

  private askChanged(id: string, message: AssistantMessage, closed: boolean): void {
    if (message.ask) this.refreshQueuedWake(id);
    if (!message.ask || this.askListeners.size === 0) return;
    const manager = this.deps.store.get(id);
    if (!manager) return;
    const card: ManagerAskCard = { managerId: id, managerName: manager.name, message: message as AskMessage, ...(message.askAnswer !== undefined ? { answeredAt: this.iso() } : {}) };
    for (const listener of this.askListeners) {
      try {
        listener({ card, closed });
      } catch (error) {
        console.warn(`[cezar] manager questions: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  /**
   * Every manager's cards, open or closed since `closedSince` (ms); a card answered on itself carries the
   * reply's time. A card a newer one re-asked before `askClosed: replaced` was persisted reads as replaced (#2307).
   */
  askCards(closedSince = 0): ManagerAskCard[] {
    return this.deps.store.list().flatMap((manager) => {
      const messages = this.deps.store.messages(manager.id);
      const cards = messages.filter((message): message is AskMessage => message.kind === 'assistant' && message.ask !== undefined)
        .sort((a, b) => a.seq - b.seq);
      const superseded = supersededAskIds(cards);
      // Indexed by text once: a per-card scan of the whole chat is O(cards × messages).
      const replies = new Map<string, ManagerMessage[]>();
      for (const other of messages) {
        if (other.kind !== 'user') continue;
        const text = other.text || 'Sent attachments';
        replies.set(text, [...(replies.get(text) ?? []), other]);
      }
      return cards.flatMap((message, index): ManagerAskCard[] => {
        const card = { managerId: manager.id, managerName: manager.name };
        if (message.askClosed) return msOf(message.askClosed.at) >= closedSince ? [{ ...card, message }] : [];
        if (message.askAnswer !== undefined) {
          const reply = replies.get(message.askAnswer)?.find((other) => other.seq > message.seq);
          return msOf(reply?.at ?? message.at) >= closedSince ? [{ ...card, message, ...(reply ? { answeredAt: reply.at } : {}) }] : [];
        }
        if (superseded.has(message.id)) {
          const newer = cards.slice(index + 1).find((other) => replaces(other.ask, message.ask))!;
          if (msOf(newer.at) < closedSince) return [];
          return [{ ...card, message: { ...message, askClosed: { reason: 'replaced', at: newer.at, replacedBy: newer.id } } }];
        }
        return [{ ...card, message }];
      });
    });
  }

  private askCard(id: string, messageId: string): { card: ManagerAskCard } | ManagerAskResult {
    const manager = this.deps.store.get(id);
    const message = manager ? this.deps.store.message(id, messageId) : undefined;
    if (!manager || message?.kind !== 'assistant' || !message.ask) return { ok: false, status: 404, error: 'question not found' };
    return { card: { managerId: id, managerName: manager.name, message: message as AskMessage } };
  }

  private refreshed(id: string, messageId: string): ManagerAskResult {
    const found = this.askCard(id, messageId);
    return 'card' in found ? { ok: true, card: found.card } : found;
  }

  /** The inbox's Answer: the same as answering on the card. A card closed meanwhile is a 409. */
  answerAsk(id: string, messageId: string, text: string, reactivate = false): ManagerAskResult {
    const found = this.askCard(id, messageId);
    if (!('card' in found)) return found;
    if (!openAsk(found.card.message)) return { ok: false, status: 409, error: 'question already closed' };
    // An answer is a chat turn: an inactive manager takes one only when the user confirmed reactivating it.
    if (this.inactive(id)) {
      if (!reactivate) return { ok: false, status: 409, error: MANAGER_INACTIVE };
      // Rule 8, checked synchronously here: the registry supplies the project's name.
      const manager = this.deps.store.get(id);
      const conflict = manager && this.homeConflictOf(id, manager.projects);
      if (conflict) {
        const name = readWorkspaceConfigSync()?.projects.find((project) => project.id === conflict.mainId)?.name || conflict.mainId;
        return { ok: false, status: 409, error: homeConflictError(name, conflict.other.name) };
      }
      this.applyActivity(id, true);
    }
    this.send(id, text, [], messageId);
    return this.refreshed(id, messageId);
  }

  /** Dismissed: the agent hears it on its next turn, which this starts no sooner. */
  dismissAsk(id: string, messageId: string): ManagerAskResult {
    const found = this.askCard(id, messageId);
    if (!('card' in found)) return found;
    const { message } = found.card;
    if (!openAsk(message)) return { ok: false, status: 409, error: 'question already closed' };
    if (message.nativeQuestion) return { ok: false, status: 409, error: 'Answer the question or stop the manager turn.' };
    const headers = cardHeaders(message.ask);
    this.closeCard(id, message, { reason: 'dismissed', at: this.iso(), detail: `You skipped «${headers}»`.slice(0, 300) });
    this.addNote(id, `The user skipped your question «${headers}». Don't wait for an answer; decide yourself, or ask again later only if it still blocks you.`);
    return this.refreshed(id, messageId);
  }

  /** Closed from outside (its linked task copy closed). No-op on a card already closed. */
  closeAsk(id: string, messageId: string, closed: QuestionClosed): ManagerAskResult {
    const found = this.askCard(id, messageId);
    if (!('card' in found)) return found;
    const { message } = found.card;
    if (!openAsk(message)) return { ok: true, card: found.card };
    this.closeCard(id, message, closed);
    if (closed.reason === 'answered' && closed.answeredIn) {
      const where = closed.answeredIn.replace(/^task:/, '');
      const actor = closed.answeredByManager?.name ?? (closed.answeredByManager ? 'The manager' : 'The user');
      this.addNote(id, `${actor} answered your question «${cardHeaders(message.ask)}» in the task ${closed.answeredIn.startsWith('task:') ? `[[task:${where}]]` : where}: ${closed.answer ?? ''}`.slice(0, 2_000));
    }
    return this.refreshed(id, messageId);
  }

  private expireNativeQuestion(id: string, message: AskMessage): void {
    this.closeCard(id, message, { reason: 'expired', at: this.iso(), detail: 'The provider request is no longer available.' });
  }

  /** A terminal's native question: Codex's proxy or Claude's PermissionRequest hook mirrors it. A repeat of the same request returns the same card. */
  openTerminalQuestion(id: string, request: { generation: string; requestId: string; questions: ManagerAsk['questions'] }): { cardId: string } {
    const open = this.terminalQuestions.get(id) ?? new Map<string, TerminalQuestion>();
    this.terminalQuestions.set(id, open);
    const existing = open.get(request.requestId);
    if (existing?.generation === request.generation) return { cardId: existing.card.id };
    if (existing) this.closeTerminalQuestion(id, request.requestId);
    const cardId = randomUUID();
    const card: AskMessage = {
      id: cardId, seq: this.deps.store.nextSeq(id), at: this.iso(),
      kind: 'assistant', turn: 'chat', text: '', streaming: false, commands: [],
      ask: { id: cardId, questions: request.questions }, nativeQuestion: true,
    };
    open.set(request.requestId, { generation: request.generation, card, waiting: new Set() });
    const written = this.publish(id, card, true);
    if (written.kind === 'assistant') this.askChanged(id, written, false);
    this.emitChange(id);
    return { cardId };
  }

  answerOf(id: string, requestId: string): unknown | undefined {
    return this.terminalQuestions.get(id)?.get(requestId)?.answers;
  }

  /** Answered in the TUI, resolved elsewhere or abandoned: the card closes unless the cockpit already answered it. */
  closeTerminalQuestion(id: string, requestId: string): void {
    const question = this.terminalQuestions.get(id)?.get(requestId);
    if (!question || question.closed) return;
    question.closed = true;
    if (!question.answers) this.closeCard(id, question.card, { reason: 'expired', at: this.iso(), detail: 'Answered or closed in the terminal.' });
    this.settleTerminalQuestion(question);
  }

  /** The long poll: the answers, `pending` after `ms` with none, or `closed`. */
  async waitTerminalAnswer(id: string, requestId: string, ms: number): Promise<ManagerTerminalAnswers | 'pending' | 'closed'> {
    const question = this.terminalQuestions.get(id)?.get(requestId);
    const state = () => question?.answers ?? (!question || question.closed ? 'closed' as const : 'pending' as const);
    if (!question || state() !== 'pending') return state();
    await new Promise<void>((resolve) => {
      const done = () => { clearTimeout(timer); question.waiting.delete(done); resolve(); };
      const timer = setTimeout(done, ms);
      question.waiting.add(done);
    });
    return state();
  }

  /** A terminal that ended or was replaced cannot take an answer any more. */
  private expireTerminalQuestions(id: string, liveGeneration: string | undefined): void {
    const open = this.terminalQuestions.get(id);
    if (!open) return;
    for (const [requestId, question] of open) {
      if (question.generation === liveGeneration) continue;
      this.closeTerminalQuestion(id, requestId);
      open.delete(requestId);
    }
    if (!open.size) this.terminalQuestions.delete(id);
  }

  private terminalQuestionOf(id: string, cardId: string): TerminalQuestion | undefined {
    for (const question of this.terminalQuestions.get(id)?.values() ?? []) if (question.card.id === cardId) return question;
  }

  private settleTerminalQuestion(question: TerminalQuestion): void {
    for (const wake of [...question.waiting]) wake();
  }

  private closeCard(id: string, message: AskMessage, closed: QuestionClosed): void {
    const current = this.deps.store.message(id, message.id);
    if (!current || !openAsk(current)) return;
    // The schema caps `detail` at 300: a longer one fails it, and the store drops the whole message on reload.
    const written = this.publish(id, { ...current, askClosed: closed.detail === undefined ? closed : { ...closed, detail: closed.detail.slice(0, 300) } }, true);
    this.emitChange(id);
    if (written.kind === 'assistant') this.askChanged(id, written, true);
  }

  /** Suspected out of date: the card stays open and counted; the first reason stays. */
  private flagAsk(id: string, message: AskMessage, stale: QuestionStale): void {
    const current = this.deps.store.message(id, message.id);
    // The first flag stays, except that a partial re-ask names what changed more precisely than any other.
    if (!current || !openAsk(current) || (current.askStale && stale.why !== 'partly-reasked')) return;
    const written = this.publish(id, { ...current, askStale: { ...stale, detail: stale.detail.slice(0, 300) } }, true);
    if (written.kind === 'assistant') this.askChanged(id, written, false);
  }

  /** A wake staged while a card was open lists the cards as of now when the terminal reads it, not as of staging. */
  private refreshQueuedWake(id: string): void {
    const { store } = this.deps;
    const wake = store.state(id).terminalWake;
    if (wake?.status !== 'queued') return;
    const at = wake.text.indexOf(turnMarker(wake.job ? 'job' : 'followup'));
    if (at < 0) return;
    const text = this.openCards(id) + wake.text.slice(at);
    if (text === wake.text) return;
    store.updateState(id, (state) => state.terminalWake?.id === wake.id && state.terminalWake.status === 'queued'
      ? { ...state, terminalWake: { ...state.terminalWake, text } } : state);
  }

  /** A chat resuming a session that already saw these cards gets their ids; `drive` restores the list for a fresh one. */
  private openCards(id: string, turn?: ActiveTurn): string {
    const { store } = this.deps;
    const cards = store.messages(id).filter(openAsk);
    const full = openCardsBlock(cards, this.now());
    if (turn?.kind !== 'chat') return full;
    const meta = store.state(id).sessions.chat;
    const digest = openCardsDigest(cards);
    const ids = this.resumes('chat', meta) && meta?.cardsDigest === digest ? openCardsUnchanged(cards) : '';
    turn.cards = { digest, full, ...(ids ? { ids } : {}) };
    return ids || full;
  }

  /** Waiting tasks' open questions, so a relayed card can name the one it copies (`about.ask`). */
  private async taskQuestions(manager: Manager): Promise<Array<{ task: string; ask: string }>> {
    return (await this.sources(manager)).filter((source) => source.available).flatMap((source) => source.runs()
      .filter((run) => !run.archived && (run.status === 'waiting' || run.awaitingAnswerSince !== undefined))
      .flatMap((run) => {
        const ask = openTaskAskId(run);
        return ask ? [{ task: `${source.id}/${run.id}`, ask }] : [];
      }));
  }

  /** A turn's reply: its `CEZ:ASK-CLOSE` lines first, then a new card replaces the ones it re-asks. */
  private settleAsks(id: string, written: ManagerMessage, closes: AskCloseMarker[]): void {
    this.closeMarked(id, closes, written.id);
    if (written.kind !== 'assistant' || !written.ask) return;
    const ask = written.ask;
    for (const older of this.deps.store.messages(id).filter(openAsk)) {
      if (older.id === written.id || older.seq > written.seq) continue;
      if (replaces(ask, older.ask)) {
        this.closeCard(id, older, { reason: 'replaced', at: this.iso(), replacedBy: written.id });
      } else if (questionCardPartlyReasked(ask, older.ask)) {
        // Partly re-asked: its other questions still need an answer, so it stays open, flagged.
        const headers = questionCardSharedHeaders(ask, older.ask).map((header) => `«${header}»`).join(', ');
        this.flagAsk(id, older, { why: 'partly-reasked', detail: `a newer question asked ${headers} again`.slice(0, 300), since: this.iso() });
      }
    }
    this.askChanged(id, written, false);
  }

  private closeMarked(id: string, closes: AskCloseMarker[], except?: string): void {
    for (const marker of closes) {
      const matches = this.deps.store.messages(id).filter(openAsk)
        .filter((message) => message.id !== except && closeMarkerMatches(message.ask, marker.id));
      if (matches.length === 0) {
        this.addNote(id, `CEZ:ASK-CLOSE ${marker.id}: none of your open questions has that id, so nothing closed.`);
        continue;
      }
      for (const message of matches) {
        this.closeCard(id, message, { reason: 'retracted', at: this.iso(), ...(marker.reason ? { detail: marker.reason } : {}) });
      }
    }
  }

  /** The manager acted on a task or PR an open card names, since asking: the card may be moot. */
  private managerActed(id: string, work: { tasks?: string[]; prs?: PrRef[] }, detail: string): void {
    if ((work.tasks?.length ?? 0) === 0 && (work.prs?.length ?? 0) === 0) return;
    for (const message of this.deps.store.messages(id).filter(openAsk)) {
      if (namesWork(message, work)) this.flagAsk(id, message, { why: 'manager-acted', detail, since: this.iso() });
    }
  }

  /**
   * A run reached an end the inbox counts (done, review, cancelled, archived, deleted; never
   * `failed`, #2286): a card declaring it in `about` expires, one only mentioning it is flagged.
   */
  taskEnded(projectId: string, runId: string, run: RunRecord | undefined): void {
    this.endAsks(projectId, runId, run, false);
  }

  /** `replayed`: read from the run list, not seen live; a card asked after that end is about the ended run. */
  private endAsks(projectId: string, runId: string, run: RunRecord | undefined, replayed: boolean): void {
    if (this.disposed) return;
    const end = !run ? 'was deleted' : run.archived ? 'was archived'
      : run.status === 'done' ? 'finished' : run.status === 'review' ? 'finished, ready for review'
        : run.status === 'cancelled' ? 'was cancelled' : undefined;
    if (!end) return;
    // Deleted, or an end without a stamp: unknown, so it counts as after the card.
    const endedAt = run?.archived ? run.archivedAt : run?.finishedAt;
    const key = `${projectId}/${runId}`;
    for (const manager of this.deps.store.list()) {
      if (!connectedTo(manager, projectId)) continue;
      for (const message of this.deps.store.messages(manager.id).filter(openAsk)) {
        if (replayed && endedAt !== undefined && msOf(endedAt) <= msOf(message.at)) continue;
        const named = namedWork(message);
        if (named.aboutTasks.has(key)) this.closeCard(manager.id, message, { reason: 'expired', at: this.iso(), detail: `Task ${end}` });
        else if (named.mentionedTasks.has(key)) this.flagAsk(manager.id, message, { why: 'mentioned-work-ended', detail: `a task it mentions ${end}`, since: this.iso() });
      }
    }
  }

  /** A project's whole list: a card naming a run that ended (or is gone) while nobody listened. */
  private reconcileAsks(projectId: string, runs: RunRecord[]): void {
    const byId = new Map(runs.map((run) => [run.id, run]));
    const named = new Set<string>();
    for (const manager of this.deps.store.list()) {
      if (!connectedTo(manager, projectId)) continue;
      for (const message of this.deps.store.messages(manager.id).filter(openAsk)) {
        const work = namedWork(message);
        for (const key of [...work.aboutTasks, ...work.mentionedTasks]) if (key.startsWith(`${projectId}/`)) named.add(key.slice(projectId.length + 1));
      }
    }
    for (const runId of named) this.endAsks(projectId, runId, byId.get(runId), true);
  }

  /** `pullRequestClosed`'s half for cards: `about: [{pr}]` expires, a `[[pr:…]]` mention is flagged. */
  private async expireAsksForPr(root: string, number: number, state: 'merged' | 'closed', verify: boolean): Promise<void> {
    const candidates = this.deps.store.list().flatMap((manager) => this.deps.store.messages(manager.id).filter(openAsk)
      .filter((message) => namesWork(message, { prs: [{ number }] }))
      .map((message) => ({ manager, message })));
    if (candidates.length === 0) return;
    const target = resolve(root);
    const all = await this.deps.projects();
    const projects = all.filter((project) => resolve(project.root) === target).map((project) => project.id);
    const confirmed = new Map<string, boolean>();
    // An automation poll reads `origin`: in a fork clone that is another repo's number, so ask the card's own route.
    const closedIn = async (projectId: string): Promise<boolean> => {
      if (!verify) return true;
      if (!confirmed.has(projectId)) confirmed.set(projectId, (await this.prStateOf(projectId, number)) !== undefined);
      return confirmed.get(projectId)!;
    };
    for (const { manager, message } of candidates) {
      const reached = projects.filter((projectId) => connectedTo(manager, projectId));
      if (reached.length === 0) continue;
      const named = namedWork(message);
      if (named.aboutPrs.has(number)) {
        // `{pr}` names no project: pin it from the card's own [[pr:…]] or its tasks, else a reach of one.
        const pinned = aboutPrProjects(message, number);
        if (!await someAsync(pinned.size > 0 ? reached.filter((projectId) => pinned.has(projectId)) : reached, closedIn)) continue;
        if (pinned.size > 0 || all.filter((project) => connectedTo(manager, project.id)).length <= 1) {
          this.closeCard(manager.id, message, { reason: 'expired', at: this.iso(), detail: `PR #${number} ${state}` });
        } else {
          this.flagAsk(manager.id, message, { why: 'mentioned-work-ended', detail: `a PR #${number} was ${state} in ${reached.join(', ')}`, since: this.iso() });
        }
        continue;
      }
      const mentioned = named.mentionedPrs.filter((ref) => ref.number === number && ref.projectId !== undefined && reached.includes(ref.projectId));
      if (mentioned.length > 0 && await someAsync(mentioned.map((ref) => ref.projectId!), closedIn)) {
        this.flagAsk(manager.id, message, { why: 'mentioned-work-ended', detail: `PR #${number} it mentions was ${state}`, since: this.iso() });
      }
    }
  }

  // ---- followed tasks (spec § Followed tasks) --------------------------------------------

  /** `cez-manager task follow|unfollow`; `task create` follows on its own. */
  async followTask(id: string, input: { projectId: string; runId: string; follow?: boolean }): Promise<{ projectId: string; runId: string; following: boolean } | ManagerRefusal> {
    const scope = await this.toolScope(id, input.projectId, true);
    if ('error' in scope) return scope;
    const following = input.follow !== false;
    if (following && !scope.source?.runs().some((run) => run.id === input.runId)) return { error: 'task not found', status: 404 };
    if (following) this.recordFollow(id, input.projectId, input.runId, this.iso(), false);
    else {
      this.deps.store.updateState(id, (state) => {
        const key = followKey(input.projectId, input.runId);
        const { [key]: gone, ...follows } = state.follows;
        // Unfollowing stops the cards, not the authorship: a follow written before `created` existed moves there.
        return { ...state, follows, ...(gone?.created ? { created: withCreated(state.created, key, gone.at) } : {}) };
      });
    }
    return { projectId: input.projectId, runId: input.runId, following };
  }

  /** `at` bounds what it hears: a follow reports what happens after it, never history. */
  private recordFollow(id: string, projectId: string, runId: string, at: string, created: boolean): void {
    if (!this.deps.store.get(id)) return;
    this.deps.store.updateState(id, (state) => {
      const key = followKey(projectId, runId);
      const kept = Object.entries(state.follows).filter(([other]) => other !== key)
        .sort(([, a], [, b]) => msOf(a.at) - msOf(b.at)).slice(-(FOLLOW_LIMIT - 1));
      // Re-following retains the original event boundary.
      return {
        ...state,
        follows: Object.fromEntries([...kept, [key, { ...state.follows[key], at: state.follows[key]?.at ?? at, ...(created ? { created } : {}) }]]),
        ...(created ? { created: withCreated(state.created, key, at) } : {}),
      };
    });
    // A task that settled before the follow was written passed the live listener unheard.
    void this.catchUp(id, projectId, runId).catch(() => undefined);
  }

  private async catchUp(id: string, projectId: string, runId: string): Promise<void> {
    const manager = this.deps.store.get(id);
    const source = manager ? (await this.sources(manager)).find((candidate) => candidate.id === projectId) : undefined;
    if (!manager || !source?.available) return;
    const runs = source.runs().filter((run) => run.id === runId || run.dispatch?.rootRunId === runId);
    this.deliverFollowed(projectId, source.dataDir ?? join(source.root, '.ai', 'cezar'), runs, (other) => source.runs().find((run) => run.id === other), manager.id);
  }

  private reportSteeringFailures(projectId: string, dataDir: string, run: RunRecord, getRun: (id: string) => RunRecord | undefined): void {
    const { store } = this.deps;
    for (const receipt of run.managerSteerReceipts ?? []) {
      if (receipt.status !== 'failed') continue;
      const manager = store.get(receipt.managerId);
      if (!manager || !connectedTo(manager, projectId)) continue;
      const messageId = `steering-failed:${projectId}/${run.id}:${receipt.id}`;
      if (store.message(manager.id, messageId)) continue;
      const text = `[[task:${projectId}/${run.id}]] Manager steering ${receipt.id} could not be delivered. ${receipt.reason ?? ''}`.trim();
      const withdrawn = new ProjectManagerRecords(dataDir).withdrawnTasks(manager.id, workerAncestry(run, getRun));
      if (this.keepsFollowups(manager) && !withdrawn.has(run.id)) {
        store.updateState(manager.id, (state) => state.followups.some((entry) => entry.ledger === messageId) ? state : ({
          ...state,
          followups: [...state.followups, { ledger: messageId, line: text }],
        }));
        this.scheduleFollowup(manager.id);
      }
      this.postDirect(manager.id, { messageId, turn: 'watch', text, fields: {}, attentionKeys: [] });
    }
  }

  /** A run in a project's store changed (the live listener): within seconds, no model call. */
  taskChanged(projectId: string, dataDir: string, run: RunRecord, getRun: (runId: string) => RunRecord | undefined): void {
    if (this.disposed) return;
    this.reportSteeringFailures(projectId, dataDir, run, getRun);
    this.deliverFollowed(projectId, dataDir, [run], getRun);
  }

  /** A project's whole run list, at attach and at boot: what happened while nobody listened. */
  reconcileProject(projectId: string, dataDir: string, runs: RunRecord[]): void {
    const byId = new Map(runs.map((run) => [run.id, run]));
    for (const manager of this.deps.store.list()) {
      if (connectedTo(manager, projectId)) this.pruneWithdrawnFollowups(manager.id, projectId, new ProjectManagerRecords(dataDir), runs);
    }
    for (const run of runs) this.reportSteeringFailures(projectId, dataDir, run, runId => byId.get(runId));
    this.deliverFollowed(projectId, dataDir, runs, (runId) => byId.get(runId));
    this.reconcileAsks(projectId, runs);
  }

  private async reconcileFollows(): Promise<void> {
    const prefixes = new Set(this.deps.store.list().flatMap((manager) => [
      ...Object.keys(this.deps.store.state(manager.id).follows),
      // Cards naming a task: one that ended while cezar was down expires or is flagged now.
      ...this.deps.store.messages(manager.id).filter(openAsk).flatMap((message) => { const work = namedWork(message); return [...work.aboutTasks, ...work.mentionedTasks]; }),
    ].map((key) => key.split('/')[0])));
    if (prefixes.size === 0) return;
    for (const source of await this.deps.projects()) {
      if (this.disposed) return;
      if (!source.available || !prefixes.has(source.id)) continue;
      const runs = source.runs();
      const dir = source.dataDir ?? join(source.root, '.ai', 'cezar');
      this.reconcileProject(source.id, dir, runs);
      if (runs.length === 0 && readRunIndexDiagnostic(dir, source.root).state === 'unavailable') {
        this.recoverMissingWorkers(source.id, dir);
      }
    }
  }

  /** Older releases could acknowledge a task before its index survived a power loss. */
  private recoverMissingWorkers(projectId: string, dir: string): void {
    const { store } = this.deps;
    const records = new ProjectManagerRecords(dir);
    const prefix = projectId + '/';
    for (const manager of store.list()) {
      if (!manager.autonomous || manager.inactive || manager.followUp === false || !connectedTo(manager, projectId) || managerAccessOf(manager, projectId) !== 'write') continue;
      const plans = records.list(manager.id).plans;
      const active = plans.filter(plan => plan.status === 'active');
      if (!active.length) continue;
      const missing = Object.entries(store.state(manager.id).follows).flatMap(([key, follow]) => {
        if (!key.startsWith(prefix) || !follow.created || follow.unreadableIndexReported) return [];
        const taskId = key.slice(prefix.length);
        const linked = plans.filter(plan => plan.steps.some(step => step.taskIds.includes(taskId)));
        const candidates = linked.length ? linked.filter(plan => plan.status === 'active')
          : active.filter(plan => plan.history.some(entry => entry.action === 'create-plan' && msOf(entry.at) <= msOf(follow.at)));
        return candidates.length ? [{ key, follow, plans: candidates.map(plan => plan.id) }] : [];
      });
      if (!missing.length) continue;
      store.updateState(manager.id, state => {
        const follows = { ...state.follows };
        const followups = [...state.followups];
        for (const worker of missing) {
          follows[worker.key] = { ...worker.follow, unreadableIndexReported: true };
          followups.push({ ledger: worker.key + ':unreadable-index', recoveryPlans: worker.plans,
            line: `After restart Cezar could not read the task index for [[task:${worker.key}]]. Inspect the current project brief, worker checkout and delivery history to verify which effects occurred. Continue only the work the client still wants. Preserve the damaged index before repairing it.` });
        }
        return { ...state, follows, followups };
      });
      this.scheduleFollowup(manager.id);
    }
  }

  /** A dispatched child reaches its root's followers only when it needs the user; a follow of the child itself hears all of it. */
  private deliverFollowed(projectId: string, dataDir: string, runs: RunRecord[], getRun: (runId: string) => RunRecord | undefined, only?: string): void {
    if (this.disposed) return;
    const followers = this.deps.store.list().flatMap((manager) => {
      if ((only !== undefined && manager.id !== only) || !connectedTo(manager, projectId)) return [];
      const { follows } = this.deps.store.state(manager.id);
      return Object.keys(follows).some((key) => key.startsWith(`${projectId}/`)) ? [{ manager, follows }] : [];
    });
    if (followers.length === 0) return;
    for (const run of runs) {
      const settled = taskEventOf(projectId, run);
      const events = taskBudgetEvents(projectId, run);
      if (settled) events.push(settled);
      const rootId = run.dispatch?.parentRunId ? run.dispatch.rootRunId : run.id;
      const ownKey = followKey(projectId, run.id);
      for (const { manager, follows } of followers) {
        for (const event of events) {
          if (event.state === 'budget' && manager.id !== run.startedByManager?.id) continue;
          const key = follows[ownKey]
            ? ownKey
            : rootId !== run.id && event.state === 'needs-you' ? followKey(projectId, rootId) : undefined;
          const follow = key ? follows[key] : undefined;
          if (!key || !follow || msOf(event.at) < msOf(follow.at)) continue;
          try {
            this.postTaskEvent(manager, projectId, dataDir, run, event, getRun, rootId !== run.id ? getRun(rootId) ?? { id: rootId } : undefined);
          } catch (error) {
            console.warn(`[cezar] manager ${manager.id} task card: ${error instanceof Error ? error.message : String(error)}`);
          }
        }
      }
    }
  }

  /** The card at once; then one follow-up turn per burst of events, unless the manager turned them off. */
  private postTaskEvent(manager: Manager, projectId: string, dataDir: string, run: RunRecord, event: TaskEvent, getRun: (id: string) => RunRecord | undefined, root?: Pick<RunRecord, 'id'> & Partial<RunRecord>): boolean {
    const { store } = this.deps;
    const id = manager.id;
    const messageId = `task-report:${event.ledger}`;
    if (store.message(id, messageId)) return false;
    const settledStep = SETTLED_STEP_STATE[event.state];
    if (settledStep && run.startedByManager?.id === id && planStepOf(run.startedByManager.requestId)) {
      const requestId = run.startedByManager.requestId;
      const link = this.stepLinks.then(async () => {
        const source = (await this.deps.projects().catch(() => [])).find(candidate => candidate.id === projectId);
        await this.linkPlanStep(id, projectId, new ProjectManagerRecords(dataDir), () => source?.runs() ?? [], requestId, run.id, settledStep);
      });
      this.stepLinks = link;
      this.settling.add(link);
      void link.finally(() => this.settling.delete(link));
    }
    const title = run.titleSummary ?? run.title;
    const card = `[[task:${projectId}/${run.id}]]`;
    const detail = firstLine(event.detail, REPORT_REASON_LIMIT);
    const resumes = event.state === 'failed' && run.autoResumeAt ? resumeLabel(run.autoResumeAt, undefined) : undefined;
    const under = root ? ` (dispatched under "${root.titleSummary ?? root.title ?? root.id}")` : '';
    // A wait with no question is a turn that ended: its last message is what the user answers.
    const why = detail ?? (event.state === 'needs-you' ? 'waiting for your reply' : undefined);
    const state = `${TASK_STATE_LINE[event.state]}${under}${why ? `: ${why}` : '.'}${resumes ? ` It resumes on its own at ${resumes}.` : ''}`;
    const isBudget = event.state === 'budget';
    const final = isBudget
      ? taskBudgetExcerpt(dataDir, run)
      : event.state === 'done' || event.state === 'review' || event.state === 'needs-you' ? finalAssistantText(dataDir, run.id) : undefined;
    const clipped = final && final.length > TASK_REPORT_TEXT_LIMIT ? `${final.slice(0, TASK_REPORT_TEXT_LIMIT)}…` : final;
    const historyOnly = new ProjectManagerRecords(dataDir).withdrawnTasks(id, workerAncestry(run, getRun)).has(run.id);
    const shouldWake = !historyOnly && this.keepsFollowups(manager) && event.state !== 'cancelled' && !resumes;
    const ownsBlocker = shouldWake && manager.autonomous && managerAccessOf(manager, projectId) === 'write';
    const important = !historyOnly && !ownsBlocker && (event.state === 'failed' || event.state === 'needs-you');
    const switched = run.agentSwitch?.summary;
    const askId = event.state === 'needs-you' ? openTaskAskId(run) : undefined;
    // The id a relayed card names, so the inbox shows one question, not two (Questions inbox spec).
    const relay = askId ? ` Its open question's id is "${askId}": a card that asks it for the task declares "about":[{"task":"${projectId}/${run.id}","ask":"${askId}"}].` : '';
    const question = ownsBlocker && askId
      ? ` Answer the worker's question ${askId} with cez-manager task answer. If you need more evidence, inspect the task and decide.`
      : relay;
    const line = `${card} "${title}": ${state}${clipped && !isBudget ? ' Its final message is on the card; `cez-manager task` reads the rest.' : ''}${question}`;
    // The follow-up acts on what the task said, so it gets the words, not just the state.
    const excerpt = final ? (final.length > FOLLOWUP_EXCERPT_LIMIT ? `${final.slice(0, FOLLOWUP_EXCERPT_LIMIT)}…` : final) : undefined;
    const followup = excerpt ? `${line}${isBudget ? BUDGET_REPORT_MARK : FINAL_MESSAGE_MARK}${excerpt}` : line;
    if (shouldWake) {
      store.updateState(id, (current) => ({
        ...current,
        followups: current.followups.some((entry) => entry.ledger === event.ledger)
          ? current.followups
          : [...current.followups, { ledger: event.ledger, line: followup }],
      }));
    }
    this.postDirect(id, {
      messageId,
      turn: 'watch',
      text: `${card}\n\n**${state}**${switched ? `\n\n${switched}` : ''}${clipped ? `\n\n${clipped}` : ''}`,
      ...(important ? { headline: `${title}: ${TASK_STATE_LINE[event.state].toLowerCase()}${detail ? ` (${detail})` : ''}`.slice(0, HEADLINE_LIMIT) } : {}),
      fields: { taskReport: { projectId, runId: run.id, state: event.state, ...(root ? { rootRunId: root.id } : {}) } },
      attentionKeys: event.attentionKeys,
    });
    if (shouldWake) this.scheduleFollowup(id);
    else if (!historyOnly) this.addNote(id, `Task update, posted to the chat by cezar: ${line}`);
    return true;
  }

  /** A withdrawal can arrive after a worker's card but before delivery of its follow-up batch. */
  private pruneWithdrawnFollowups(id: string, projectId: string, records: ProjectManagerRecords, runs: RunRecord[]): void {
    const { store } = this.deps;
    if (!store.state(id).followups.length) return;
    if (store.state(id).followups.some(entry => entry.recoveryPlans && entry.ledger.startsWith(projectId + '/'))) {
      const active = new Set(records.list(id).plans.filter(plan => plan.status === 'active').map(plan => plan.id));
      this.pruneFollowups(id, entry => !!entry.recoveryPlans && entry.ledger.startsWith(projectId + '/')
        && !entry.recoveryPlans.some(plan => active.has(plan)));
    }
    const withdrawn = records.withdrawnTasks(id, runs);
    if (!withdrawn.size) return;
    const keys = [...withdrawn].map(taskId => followKey(projectId, taskId) + ':');
    this.pruneFollowups(id, entry => keys.some(key => entry.ledger.startsWith(key) || entry.ledger.startsWith('steering-failed:' + key)));
  }

  private pruneFollowups(id: string, obsolete: (entry: PendingFollowup) => boolean): void {
    const { store } = this.deps;
    if (!store.state(id).followups.some(obsolete)) return;
    store.updateState(id, state => {
      const removed = state.followups.filter(obsolete);
      const wake = state.terminalWake;
      const rebuild = wake?.status === 'queued' && removed.some(entry => wake.ledgers.includes(entry.ledger));
      return { ...state, followups: withoutHeard(state.followups, removed), terminalWake: rebuild ? undefined : wake };
    });
  }

  /** Coalesced: a burst of events, or a tree settling, is one turn. The queue keeps it behind a chat. */
  private scheduleFollowup(id: string, delay = FOLLOWUP_COALESCE_MS): void {
    if (this.disposed || this.inactive(id) || this.followupTimers.has(id)) return;
    const timer = setTimeout(() => {
      this.followupTimers.delete(id);
      const runtime = this.runtime(id);
      if (runtime.deleted || !this.deps.store.get(id) || runtime.queue.some((item) => item.kind === 'followup')) return;
      const manager = this.deps.store.get(id)!;
      const owner = this.supervisionOwner(manager);
      if (owner) {
        this.trackTerminalTimer(this.stageTerminalWake(id, 'followup'));
        return;
      }
      this.enqueue(id, { kind: 'followup' });
    }, delay);
    timer.unref?.();
    this.followupTimers.set(id, timer);
  }

  private trackTerminalTimer(work: Promise<void>): void {
    this.settling.add(work);
    void work.catch(error => {
      if (!(error instanceof LifecycleConflictError)) console.warn('[cezar] terminal manager timer:', error);
    }).finally(() => this.settling.delete(work));
  }

  /** Recheck the schedule under the delivery lock so two cockpits assign one native input ID. */
  private async stageTerminalWake(id: string, kind: 'job' | 'followup'): Promise<void> {
    const { store } = this.deps;
    await withLifecycleFileLock(join(store.dir(id), 'terminal', 'delivery.lock'), async () => {
      const manager = store.get(id);
      const owner = this.supervisionOwner(manager);
      if (this.disposed || !manager || !owner) return;
      const state = store.state(id);
      if (state.resume && msOf(state.resume.at) > this.now()) return;
      if (state.terminalWake && (state.terminalWake.status !== 'queued' || terminalWakeEnabled(manager, state.terminalWake))) return;
      const base = { id: randomUUID(), generation: owner.generation, status: 'queued' as const, ...('sessionId' in owner ? { threadId: owner.sessionId } : {}) };
      if (kind === 'job') {
        const job = manager.jobs.filter(candidate => candidate.id !== FACTORY_REPORT_JOB && candidate.enabled
          && jobDueAt(manager, candidate) <= this.now()).sort((a, b) => jobDueAt(manager, a) - jobDueAt(manager, b))[0];
        if (!job) return;
        store.updateState(id, current => ({ ...current, terminalWake: {
          ...base, ledgers: [], job: { id: job.id, name: job.name, runAt: this.iso() },
          text: jobPrompt(job.name, job.prompt, this.openCards(id)),
        } }));
      } else {
        if (manager.followUp === false || !state.followups.length) return;
        const batch = state.followups.slice(0, FOLLOWUP_BATCH_SIZE);
        store.updateState(id, current => ({ ...current, terminalWake: {
          ...base, ledgers: batch.map(entry => entry.ledger), text: followupPrompt(batch.map(entry => entry.line), [], this.openCards(id)),
        } }));
      }
    });
    const manager = store.get(id);
    if (manager) this.syncTerminal(manager);
  }

  /** Delayed, then skipped if the chat was read meanwhile: an open tab needs no interruption. */
  private alert(id: string, message: { id: string; seq: number }, body: string, kind: AttentionKind): void {
    const { notifySystem, pushSignal, store } = this.deps;
    // An inactive manager raises nothing: its tasks' own surfaces (Questions, Now) still show them.
    if ((!notifySystem && !pushSignal) || this.inactive(id)) return;
    const timer = outsideRelayScope(() => setTimeout(() => {
      this.alerts.delete(timer);
      const manager = store.get(id);
      if (!manager || manager.notify === false || manager.inactive || !unseen(store.state(id), message)) return;
      notifySystem?.(manager.name, body);
      pushSignal?.(id, kind);
    }, SYSTEM_NOTIFY_DELAY_MS));
    timer.unref?.();
    this.alerts.add(timer);
  }

  /** A task newly waiting on the user wakes the phone before the model is asked, whatever it says. */
  private pushWaitingTasks(id: string, fresh: ManagerSnapshot['attention']): void {
    const { pushSignal, store } = this.deps;
    if (!pushSignal || this.inactive(id)) return;
    const waiting = fresh.filter((item) => item.kind === 'task-needs-you').map((item) => item.key);
    const pushed = this.pushedAttention.get(id) ?? new Set<string>();
    const newKeys = waiting.filter((key) => !pushed.has(key));
    // Only keys still fresh are worth remembering; the rest were reported and will not come back.
    this.pushedAttention.set(id, new Set(waiting));
    if (newKeys.length === 0 || store.get(id)?.notify === false) return;
    pushSignal(id, 'task');
  }

  private async watchTurn(
    id: string,
    manager: Manager,
    snapshot: ManagerSnapshot,
    fresh: ManagerSnapshot['attention'],
    forced: boolean,
    turn: ActiveTurn,
  ): Promise<void> {
    const { store } = this.deps;
    const attention = watchAttention(snapshot, fresh);
    turn.sourceTasks = attention.newItems.flatMap((item) => item.runId ? [{ projectId: item.projectId, runId: item.runId }] : []);
    const startedAt = this.now();
    const plan = await this.chainPlan(id, manager);
    const chain = await this.driveChain(id, manager, plan, watchPrompt(snapshot, fresh, this.openCards(id), await this.taskQuestions(manager), manager.instructions, attention), turn, () => undefined)
      .catch((error: unknown) => ({ result: turnFailure(error), ran: manager } as ChainOutcome));
    const result = chain.result;
    const agent = chain.ref ? { agent: chain.ref } : {};
    this.reportTurn(chain.ran, turn, startedAt, result);
    if (!store.get(id)) return;
    this.addCost(id, result.costUsd);
    // A user's Stop leaves the keys fresh for the next check; a hung backend is a failure the chat shows.
    if (turn.stopped && !turn.timedOut) return;
    const error = turn.timedOut ? TURN_LIMIT_ERROR : result.error;
    const lastMessage = store.messages(id).at(-1);
    const resetAt = chain.exhaustedUntil ?? this.usageLimit(result, turn);
    if (resetAt) {
      // Not a failure: no backoff, and its keys stay fresh for the check after the reset.
      const repeat = lastMessage?.kind === 'assistant' && lastMessage.turn === 'watch' && lastMessage.resumeAt ? lastMessage : undefined;
      const messageId = repeat?.id ?? randomUUID();
      this.publish(id, {
        id: messageId,
        seq: repeat?.seq ?? store.nextSeq(id),
        at: this.iso(),
        kind: 'assistant',
        turn: 'watch',
        text: result.commands.length === 0 ? result.text.trim() : '',
        streaming: false,
        commands: [],
        ...agent,
        resumeAt: resetAt.toISOString(),
      }, true);
      this.armResume(id, resetAt, messageId);
      return;
    }
    if (error) {
      // Nobody asked for this turn: the cause goes to diagnostics, and the chat hears only of a streak.
      const advice = turn.timedOut ? TURN_LIMIT_ERROR : this.recordFailure(id, 'watch', failureCause(error, result.text), result.runner);
      const failures = store.updateState(id, (state) => ({ ...state, watchFailures: state.watchFailures + 1 })).watchFailures;
      if (failures < WATCH_NOTICE_AFTER) return;
      const text = `Background checks keep failing. ${advice}`;
      // One line for the whole streak: a dead login must not add a message every check.
      const noticeId = store.state(id).watchNoticeId;
      const repeat = lastMessage?.kind === 'notice' && lastMessage.id === noticeId ? lastMessage : undefined;
      if (repeat?.text === text) return;
      const notice = { id: repeat?.id ?? randomUUID(), seq: repeat?.seq ?? store.nextSeq(id), at: this.iso(), kind: 'notice' as const, text };
      this.publish(id, notice, true);
      store.updateState(id, (state) => ({ ...state, watchNoticeId: notice.id }));
      return;
    }
    const reportedAt = this.iso();
    store.updateState(id, (state) => ({
      ...state,
      watchFailures: 0,
      watchNoticeId: undefined,
      reported: { ...state.reported, ...Object.fromEntries(attention.newItems.map((item) => [item.key, reportedAt])) },
    }));
    // A quiet check may still withdraw its own cards.
    const closes = parseAskCloseMarkers(result.text);
    const raw = stripAskCloseMarkers(result.text).trim();
    if (!raw || QUIET_LINE.test(raw)) {
      this.closeMarked(id, closes);
      if (forced) this.addNotice(id, 'Checked: nothing needs you right now.');
      return;
    }
    const judgement = judged(raw);
    const written = this.publish(id, {
      id: randomUUID(),
      seq: store.nextSeq(id),
      at: this.iso(),
      kind: 'assistant',
      turn: 'watch',
      text: judgement.text,
      sourceTasks: taskSources(judgement.text).length ? taskSources(judgement.text) : turn.sourceTasks,
      ...judgedFields(judgement),
      streaming: false,
      commands: result.commands,
      ...agent,
      ...(this.deps.costVisible() && result.costUsd > 0 ? { costUsd: result.costUsd } : {}),
    }, true);
    this.settleAsks(id, written, closes);
    if (turn.observingTerminal && fresh.length && !this.inactive(id) && store.get(id)?.followUp !== false) {
      const observation = { ledger: 'watch:' + written.id, line: 'A read-only project check reported: ' + judgement.text };
      store.updateState(id, state => ({ ...state, followups: [...state.followups, observation] }));
      this.scheduleFollowup(id);
      return;
    }
    const body = alertBody(judgement);
    if (body) this.alert(id, written, body, judgement.important ? 'message' : 'question');
  }

  /** `manager_turn_completed`, and the turn's duration as a timing (stopped turns time nothing). */
  private reportTurn(manager: Manager, turn: ActiveTurn, startedAt: number, result: DriveResult): void {
    const { telemetry } = this.deps;
    if (!telemetry) return;
    const trigger = MANAGER_TURN_TRIGGER[turn.kind];
    const outcome = turn.timedOut || (result.error && !turn.stopped) ? 'error' : turn.stopped ? 'stopped' : 'ok';
    telemetry.track('manager_turn_completed', `${trigger}:${outcome}`);
    if (outcome === 'stopped') return;
    telemetry.timing('manager_turn', this.now() - startedAt, {
      operation: trigger,
      target: manager.runner !== undefined && isRunnerId(manager.runner) ? manager.runner : 'default',
      outcome: turn.timedOut ? 'timeout' : outcome === 'error' ? 'error' : 'ok',
    });
  }

  /** Keeps a failed turn's real cause in the cockpit log and the manager's state; returns the line a user may see. */
  private recordFailure(id: string, turn: ManagerTurnKind, cause: string, runner: RunnerId | undefined): string {
    const kind: ManagerFailureKind = classifyManagerFailure(cause);
    console.warn(`[cezar] manager ${id}: ${turn} turn failed (${kind}): ${cause}`);
    this.deps.store.updateState(id, (state) => ({ ...state, lastFailure: { at: this.iso(), turn, kind, cause: cause.slice(0, OUTPUT_LIMIT) } }));
    return managerFailureMessage(kind, cause, runner, kind === 'usage-limit' ? parseUsageLimit(cause, this.now())?.resetAt : undefined);
  }

  /** Logged for the settings menu, where the user can allow the pattern when it is read-only. */
  private recordBashDenial(id: string, command: string): void {
    const manager = this.deps.store.get(id);
    if (!manager) return;
    const verdict = isManagerBashAllowed(command, manager.bashAllow);
    const reason = verdict.ok ? 'Claude Code refused it' : verdict.reason;
    const text = command.trim().slice(0, DENIAL_COMMAND_LIMIT);
    this.deps.store.updateState(id, (state) => {
      const previous = state.bashDenials.find((denial) => denial.command === text);
      const rest = state.bashDenials.filter((denial) => denial.command !== text);
      return { ...state, bashDenials: [{ command: text, reason, at: this.iso(), count: (previous?.count ?? 0) + 1 }, ...rest].slice(0, DENIALS_KEPT) };
    });
  }

  private addCost(id: string, usd: number): void {
    if (usd > 0) this.deps.store.updateState(id, (state) => ({ ...state, costUsd: state.costUsd + usd }));
  }

  /**
   * Parks the current transcripts under their key and brings back `sessionKey`'s, if any. A parked
   * transcript that missed replies another row wrote since starts over: only the preamble carries them.
   */
  private swapSessions(id: string, sessionKey: string): void {
    const { store } = this.deps;
    const state = store.state(id);
    if (state.sessionKey === sessionKey) return;
    const messages = store.messages(id);
    // The turn's own streaming placeholder keeps its seq for the reply, so it does not count as seen.
    const lastSeq = messages.filter((message) => !(message.kind === 'assistant' && message.streaming)).at(-1)?.seq ?? 0;
    store.updateState(id, (current) => {
      const parked = { ...current.parkedSessions };
      if (current.sessionKey) {
        parked[current.sessionKey] = {
          ...(current.sessionId ? { sessionId: current.sessionId } : {}),
          ...(current.watchSessionId ? { watchSessionId: current.watchSessionId } : {}),
          ...(current.jobSessionId ? { jobSessionId: current.jobSessionId } : {}),
          sessions: current.sessions,
          parkedSeq: lastSeq,
        };
      }
      const candidate = parked[sessionKey];
      const missed = candidate && messages.some((message) => message.kind === 'assistant' && !message.streaming && message.seq > (candidate.parkedSeq ?? 0));
      const restored = missed ? undefined : candidate;
      delete parked[sessionKey];
      // One per chain row at most.
      const kept = Object.fromEntries(Object.entries(parked).slice(-4));
      return {
        ...current,
        sessionId: restored?.sessionId,
        watchSessionId: restored?.watchSessionId,
        jobSessionId: restored?.jobSessionId,
        sessions: restored?.sessions ?? {},
        sessionKey,
        parkedSessions: kept,
      };
    });
  }

  /** One agent session, resumed when there is one; a failed resume restarts from a recap once. */
  private async drive(
    id: string,
    manager: Manager,
    prompt: string,
    turn: ActiveTurn,
    onProgress: (progress: Progress) => void,
  ): Promise<DriveResult> {
    const { store } = this.deps;
    const runner = await this.runnerOf(manager);
    const sessionKey = `${runner}|${manager.agentProfile ?? ''}`;
    // A chain keeps each row's transcript, so going back to #1 resumes it while it is still young.
    if (hasChain(manager)) this.swapSessions(id, sessionKey);
    const state = store.state(id);
    const field = SESSION_FIELD[turn.kind];
    const resumeId = state.sessionKey === sessionKey && this.resumes(turn.kind, state.sessions[turn.kind]) ? state[field] : undefined;
    const resumable = resumeId !== undefined;
    const sources = await this.sources(manager);
    const profile = supportsProfiles(runner) ? await resolveProfileEnvForRoot(undefined, runner, manager.agentProfile) : { env: {} };
    const planProvider = runner === 'claude' || runner === 'codex' ? runner : undefined;
    const planProfile = 'profile' in profile ? profile.profile : undefined;
    turn.planAccount = planProvider && planProfile
      ? await ledgerAccountRef(planProvider, planProfile).catch(() => undefined)
      : undefined;
    const planAccount = turn.planAccount;
    // Stopped or deleted during setup: building the spec would recreate the workdir.
    if (turn.stopped) return { text: '', commands: [], costUsd: 0 };
    // The manager playbook and its kin live only in a manager's own folder, never globally.
    const harnessProjects = sources.filter((source) => source.available && existsSync(join(source.root, '.ai/cezar/HARNESS')));
    let skillIndex = '';
    try {
      const skills = managerSkillSources();
      if (harnessProjects.length === 0) skills.delete('manage-harness');
      skillIndex = managerSkillIndex(skills);
      provisionManagerSkills(store.workdir(id), skills);
    } catch (error) {
      console.warn(`[cezar] manager skills: ${error instanceof Error ? error.message : String(error)}`);
    }
    const apiUrl = process.env.CEZ_API_URL;
    let shimDir: string | undefined;
    try {
      shimDir = ensureManagerShim();
    } catch (error) {
      console.warn(`[cezar] manager shim: ${error instanceof Error ? error.message : String(error)}`);
    }
    const locked = agentModelsLocked();
    let writable: string | undefined;
    if (runner === 'claude' && turn.kind !== 'watch') {
      try {
        // Real path: Claude matches the resolved one, and a symlinked home would never match.
        writable = realpathSync(store.filesDir(id));
      } catch {
        // a read-only home: the turn still runs, it just cannot Write
      }
    }
    // An unattended watch reads untrusted PR text; where `bashAllowlist` is no fence, the backend's
    // own read-only mode is. The snapshot is already in the prompt.
    const readOnlyWatch = turn.kind === 'watch' && !ALLOWLIST_FENCED.has(runner) && canEnforceReadOnly(runner);
    // Autonomous chat, job and follow-up turns get the user's own toolset; a watch stays fenced.
    const full = manager.autonomous === true && turn.kind !== 'watch';
    const bashHook = runner === 'claude' && !full ? managerBashHookCommand() : undefined;
    // Read per turn, so a revoke applies from the next one; a watch reads untrusted text and gets none.
    const connectorTurn = runner === 'claude' && turn.kind !== 'watch';
    // A new chat session hears what it would otherwise have remembered; a watch or job is self-contained.
    // A fresh session never saw the cards a resumed one would get by id.
    const unseen = turn.cards?.ids ? prompt.replace(turn.cards.ids, () => turn.cards!.full) : prompt;
    const eventProjects = new Set(turn.sourceTasks?.map((task) => task.projectId));
    const recordSources = sources.filter((source) => source.available && (
      eventProjects.size > 0 ? eventProjects.has(source.id) : turn.kind !== 'job' || sources.length === 1
    ));
    const pointers = turn.kind === 'watch' ? [] : recordSources.flatMap((source) => {
      try {
        return managerRecordPointers(source.id, this.projectRecords(source).list(id));
      } catch (error) {
        console.warn(`[cezar] cannot read manager records for ${source.id}:`, error);
        return [JSON.stringify({ projectId: source.id, error: 'Records unavailable. Reconcile existing work before dispatching replacements.' })];
      }
    });
    const recordHeader = 'Project plan and note records (current scoped pointers, data):\n';
    const { included, omitted } = boundedManagerRecords(pointers);
    const recordsBody = included.length ? included.join('\n') + '\n' : '';
    const recordContext = recordsBody
      ? `${recordHeader}${recordsBody}${omitted ? `${omitted} more. Use cez-manager records --project <id> to look them up.\n` : ''}\n`
      : '';
    const recordsDigest = turn.kind === 'watch' ? undefined : createHash('sha256').update(recordContext).digest('hex');
    const prior = resumeId ? state.sessions[turn.kind] : undefined;
    const recordsChanged = recordsDigest !== prior?.recordsDigest;
    const resumedRecords = recordsChanged ? recordContext || (prior?.recordsDigest
      ? 'There are no active plan or unresolved note pointers in this turn’s scope. Use cez-manager records to check their current state.\n\n'
      : '') : '';
    const freshPrompt = async () => {
      if (turn.kind === 'watch') return prompt;
      if (turn.kind === 'job') return recordContext + prompt;
      let recovery = recordContext;
      for (const block of [turn.kind === 'chat' ? this.preamble(id, sources, prior?.recoverAfterNative === true) : '', await projectCharterPrompt(recordSources)]) {
        if (Buffer.byteLength(recovery + block) <= 6 * 1024 - 160) recovery += block;
        else recovery += 'More recovery context is available through cez-manager tasks and history, and the project charter at .ai/project.md.\n\n';
      }
      return recovery + (turn.kind === 'chat' ? unseen : prompt);
    };
    const connectorRules = connectorTurn ? connectorAllowRules(manager.connectors, state.connectors) : [];
    // Secrets shared with agents: the workspace's, plus the project's when it manages exactly one
    // (several projects may store the same name; `cezar secrets get --repo` reads any of them).
    const secretEnv = full ? await this.agentSecretEnv(sources) : {};
    // A manager with nothing granted loads no connector; a watch never calls one (spec 2026-11-21 § 2.4).
    const noMcpServers = runner === 'claude' && (!connectorTurn || !hasConnectorGrant(manager.connectors));
    // Read per turn, so an edit in Settings reaches a resumed session too.
    const globalInstructions = (await loadWorkspaceConfig().catch(() => null))?.systemPrompt;
    const base: AgentRunSpec = {
      systemPrompt: managerSystemPrompt(
        manager,
        sources.map((source) => ({ id: source.id, name: source.name })),
        connectorTurn ? connectorPromptSection(manager.connectors, state.connectors) : '',
        // Only where the turn can Write the file it would pass.
        {
          textInFiles: runner === 'claude' && writable !== undefined,
          full,
          skillIndex: full ? skillIndex : undefined,
          harnessProjects: harnessProjects.map((source) => source.id),
          memory: renderMemory(this.memoryFor(id, (profile.env as Record<string, string | undefined>).CLAUDE_CONFIG_DIR ?? process.env.CLAUDE_CONFIG_DIR).entries),
          globalInstructions,
        },
      ),
      // A session restored from another row may not have seen the cards an ids-only prompt names.
      userPrompt: resumeId && !prior?.recoverAfterNative ? resumedRecords + (turn.cards?.ids && state.sessions.chat?.cardsDigest !== turn.cards.digest ? unseen : prompt) : await freshPrompt(),
      cwd: store.workdir(id),
      // A full turn off Claude sends no tool list: Codex and the others then run unrestricted.
      ...(full && runner !== 'claude' ? {} : {
        allowedTools: full
          ? [...MANAGER_FULL_TOOLS, ...connectorRules]
          : [...MANAGER_ALLOWED_TOOLS, ...(writable ? managerWriteRules(writable) : []), ...connectorRules],
      }),
      ...(full ? { bypassPermissions: true } : { bashAllowlist: [...MANAGER_BASH_ALLOWLIST, ...(manager.bashAllow ?? [])] }),
      ...(bashHook ? { bashHookCommand: bashHook } : {}),
      // The user's Bash sandbox blocks the loopback cockpit `cez-manager` talks to; the hook still vets it.
      ...(runner === 'claude' ? { sandboxExcludedCommands: [...MANAGER_SANDBOX_EXCLUDED] } : {}),
      // Attachments stay readable: "that screenshot" can come a few turns later.
      additionalDirectories: [
        ...sources.filter((source) => source.available).map((source) => source.root),
        ...(existsSync(store.attachmentsDir(id)) ? [store.attachmentsDir(id)] : []),
      ],
      ...(turn.images ? { images: turn.images } : {}),
      env: {
        ...secretEnv,
        ...profile.env,
        CEZ_MANAGER_ID: id,
        CEZ_MANAGER_TURN: turn.kind,
        // One memory, cezar's: Claude's own would split it per runner and grow unseen.
        ...(runner === 'claude' ? { CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' } : {}),
        ...(manager.bashAllow?.length ? { [MANAGER_BASH_ALLOW_ENV]: JSON.stringify(manager.bashAllow) } : {}),
        ...(apiUrl ? { CEZ_API_URL: apiUrl } : {}),
        ...(process.env.CEZ_BIN ? { CEZ_BIN: process.env.CEZ_BIN } : {}),
        ...(shimDir ? { PATH: `${shimDir}${delimiter}${process.env.PATH ?? ''}` } : {}),
        ...(readOnlyWatch ? readOnlyEnv() : {}),
      },
      ...(readOnlyWatch ? { enforceReadOnly: true } : {}),
      ...(noMcpServers ? { noMcpServers: true } : {}),
      ...(planAccount ? { onUsageWindows: (observation) => recordUsageObservation(planAccount, observation) } : {}),
      ...(manager.model && !locked ? { model: manager.model } : {}),
      // Another backend refuses an explicit effort, so a manager moved off one drops it.
      ...(manager.effort && runnerSupportsReasoningEffort(runner) ? { reasoningEffort: manager.effort } : {}),
    };
    // Claude's Bash inherits the cockpit's env plus the turn's; the broker runs Codex's commands in the same.
    if (runner === 'codex' && !full) base.brokeredShell = codexManagerShell(manager.bashAllow, { ...process.env, ...base.env });
    // A retry is the same user turn: it counts once, measured from the session as it stood before.
    const origin: TurnOrigin = { startedAt: this.now(), prior, recordsDigest };
    const first = await this.session(id, base, sessionKey, runner, resumeId, turn, onProgress, origin);
    // A turn that ran a command may have acted: running it twice could act twice.
    if (!first.error || turn.stopped || turn.timedOut || first.commands.length > 0) return { ...first, runner };
    const plan = retryPlan(classifyManagerFailure(failureCause(first.error, first.text)), resumable);
    if (plan === 'none') return { ...first, runner };
    if (plan === 'again') {
      await new Promise((resolve) => setTimeout(resolve, this.deps.retryDelayMs ?? RETRY_BACKOFF_MS).unref?.());
      if (turn.stopped || !store.get(id)) return { ...first, runner };
      const again = await this.session(id, base, sessionKey, runner, resumeId, turn, onProgress, origin);
      return { ...again, costUsd: again.costUsd + first.costUsd, runner };
    }
    const fresh = await this.session(id, { ...base, userPrompt: await freshPrompt() }, sessionKey, runner, undefined, turn, onProgress, { startedAt: origin.startedAt, recordsDigest });
    return { ...fresh, costUsd: fresh.costUsd + first.costUsd, runner };
  }

  private async session(
    id: string,
    base: AgentRunSpec,
    sessionKey: string,
    runnerId: RunnerId,
    resumeId: string | undefined,
    turn: ActiveTurn,
    onProgress: (progress: Progress) => void,
    origin: TurnOrigin = { startedAt: this.now() },
  ): Promise<DriveResult> {
    const { store } = this.deps;
    // Claude takes an id we mint; every other backend mints its own and reports it (`session`).
    const sessionId = resumeId ?? (runnerId === 'claude' ? randomUUID() : undefined);
    const guidanceDigest = base.systemPrompt ? createHash('sha256').update(base.systemPrompt).digest('hex') : undefined;
    const unchangedCodexGuidance = runnerId === 'codex' && resumeId && !origin.prior?.recoverAfterNative && guidanceDigest === origin.prior?.guidanceDigest;
    const spec: AgentRunSpec = {
      ...base,
      ...(unchangedCodexGuidance ? { systemPrompt: undefined, globalInstructions: false } : {}),
      ...(sessionId ? { sessionId } : {}),
      ...(resumeId ? { resume: true } : {}),
    };
    let committed = '';
    let draft = '';
    let costUsd = 0;
    let error: string | undefined;
    let saved = false;
    const commands: ManagerCommand[] = [];
    const bashCommands = new Map<string, string>();
    const text = () => [committed, draft].filter(Boolean).join('\n\n');
    const turnStats = new TurnStatsCollector();
    const turnStartedAt = origin.startedAt;
    const priorSession = origin.prior;
    // Read when the throttle flushes, not per token: re-joining a long reply per delta is quadratic.
    const snapshot: Progress = () => ({ text: text(), commands: [...commands] });
    const progress = () => onProgress(snapshot);
    const saveSession = (value: string) => {
      if (saved || !store.get(id)) return;
      saved = true;
      const field = SESSION_FIELD[turn.kind];
      store.updateState(id, (state) => ({
        ...state,
        // A transcript does not follow a runner or account change: drop its siblings with it.
        ...(state.sessionKey === sessionKey ? {} : { sessionId: undefined, watchSessionId: undefined, jobSessionId: undefined }),
        [field]: value,
        sessionKey,
      }));
    };
    const onEvent = (event: AgentEvent) => {
      turnStats.event(event);
      // An error first means no transcript exists; resuming it would only fail again.
      if (sessionId && event.type !== 'error') saveSession(sessionId);
      switch (event.type) {
        case 'session':
          saved = false;
          saveSession(event.sessionId);
          break;
        case 'text':
          committed = [committed, event.text].filter(Boolean).join('\n\n');
          draft = '';
          progress();
          break;
        case 'tool-call':
          if (event.tool === 'Bash' && typeof (event.input as { command?: unknown } | undefined)?.command === 'string') {
            bashCommands.set(event.id, (event.input as { command: string }).command);
          }
          commands.push({ id: event.id, tool: event.tool, summary: commandSummary(event.input) || event.tool });
          progress();
          break;
        case 'tool-result': {
          const bash = bashCommands.get(event.toolCallId);
          if (bash !== undefined && event.isError && BASH_DENIED.test(event.result)) this.recordBashDenial(id, bash);
          const index = commands.findIndex((command) => command.id === event.toolCallId);
          const command = commands[index];
          if (command) {
            commands[index] = { ...command, output: event.result.slice(0, OUTPUT_LIMIT), ...(event.isError ? { isError: true } : {}) };
            progress();
          }
          break;
        }
        case 'cost':
          costUsd += event.usd;
          break;
        // The first is the cause; the CLI's "exited with code 1" that follows it is only the effect.
        case 'error':
          error ??= event.message;
          break;
        case 'mcp-servers':
          // A turn that loaded none would report every server gone; the probe still sees them.
          if (!base.noMcpServers) this.observeConnectors(id, event);
          break;
        default:
          break;
      }
    };
    const onUiEvent = (event: UiEvent) => {
      if (event.type === 'item.delta' && event.field === 'text') {
        draft += event.delta;
        progress();
      } else if (event.type === 'ask.closed' && turn.nativeQuestion?.requestId === event.requestId) {
        this.expireNativeQuestion(id, turn.nativeQuestion.card);
        delete turn.nativeQuestion;
      } else if (event.type === 'ask.requested' && event.managerMayAnswer && !event.source && !turn.stopped) {
        const prior = turn.nativeQuestion;
        if (prior?.requestId === event.requestId) return;
        if (prior) this.expireNativeQuestion(id, prior.card);
        const cardId = randomUUID();
        const card: AskMessage = {
          id: cardId, seq: store.nextSeq(id), at: this.iso(),
          kind: 'assistant', turn: turn.kind, text: '', streaming: false, commands: [],
          ask: { id: cardId, questions: event.questions }, nativeQuestion: true,
        };
        turn.nativeQuestion = { requestId: event.requestId, card };
        const written = this.publish(id, card, true);
        if (written.kind === 'assistant') this.askChanged(id, written, false);
        this.emitChange(id);
      }
    };
    if (turn.stopped) return { text: '', commands, costUsd };
    turn.started = true;
    this.emitChange(id);
    // Its own consumer: tasks this manager starts count on those tasks, never here.
    const planUsage = turn.planAccount ? new PlanUsageTracker(turn.planAccount.provider, turn.planAccount, {
      id: managerConsumerId(id), kind: 'manager', title: store.get(id)?.name ?? id, managerId: id,
    }, { part: turn.kind, ...(turn.ledgerMessageId ? { messageId: turn.ledgerMessageId } : {}), endOnClose: true }) : undefined;
    try {
      const runner = (this.deps.runnerFor ?? createRunner)(runnerId);
      const session = runner.startSession(spec, (event) => { planUsage?.event(event); onEvent(event); }, {
        autoEndAfterFirstTurn: true,
        onUiEvent: (event) => { planUsage?.ui(event); onUiEvent(event); },
      });
      turn.session = session;
      if (turn.stopped) session.interrupt();
      await session.result;
    } catch (cause) {
      error ??= cause instanceof Error ? cause.message : String(cause);
    }
    if (turn.nativeQuestion) {
      this.expireNativeQuestion(id, turn.nativeQuestion.card);
      delete turn.nativeQuestion;
    }
    const sessionTurn = (priorSession?.turns ?? 0) + 1;
    const stats = turnStats.stats({
      fresh: !resumeId,
      sessionTurn,
      ...(sessionId ? { session: sessionId.slice(0, 8) } : {}),
      ...(priorSession ? { idleMs: turnStartedAt - msOf(priorSession.lastAt) } : {}),
    });
    // A watch that reported nothing new is "quiet": the hint weighs its cadence against that.
    planUsage?.close({ ...(turn.kind === 'watch' ? { quiet: !judged(text().replace(QUIET_LINE, '').trim()).text } : {}), turn: stats });
    if (saved && store.get(id)) {
      const at = this.iso();
      store.updateState(id, (state) => {
        const cardsDigest = !error && turn.cards ? turn.cards.digest : resumeId ? state.sessions[turn.kind]?.cardsDigest : undefined;
        const seenGuidance = error ? origin.prior?.guidanceDigest : guidanceDigest;
        const seenRecords = error ? origin.prior?.recordsDigest : origin.recordsDigest;
        return {
          ...state,
          sessions: {
            ...state.sessions,
            [turn.kind]: {
              // Seen only once the turn ran; a failed one keeps what the resumed transcript had.
              ...(cardsDigest !== undefined ? { cardsDigest } : {}),
              ...(seenGuidance !== undefined ? { guidanceDigest: seenGuidance } : {}),
              ...(seenRecords !== undefined ? { recordsDigest: seenRecords } : {}),
              ...(error && origin.prior?.recoverAfterNative ? { recoverAfterNative: true } : {}),
              startedAt: priorSession?.startedAt ?? new Date(turnStartedAt).toISOString(),
              lastAt: at,
              turns: sessionTurn,
              ...(turnStats.context > 0 ? { contextTokens: turnStats.context } : priorSession?.contextTokens !== undefined ? { contextTokens: priorSession.contextTokens } : {}),
            },
          },
        };
      });
    }
    return { text: committed || draft, commands, costUsd, ...(error ? { error } : {}) };
  }

  // ---- the timer ---------------------------------------------------------------------------

  private nextDue(manager: Manager, now: number): number | undefined {
    if (manager.inactive) return undefined;
    const resume = this.deps.store.state(manager.id).resume;
    if (resume) return Math.max(msOf(resume.at), now);
    const dues = manager.jobs.filter((job) => job.enabled).map((job) => jobDueAt(manager, job));
    if (manager.cronMinutes > 0) dues.push(this.checkDueAt(manager, this.deps.store.state(manager.id)));
    return dues.length > 0 ? Math.max(Math.min(...dues), now) : undefined;
  }

  /** Armed for the earliest due manager, never for none. Missed ticks collapse into one. */
  private reschedule(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.started || this.disposed) return;
    const now = this.now();
    const dues = this.deps.store.list().flatMap((manager) => this.nextDue(manager, now) ?? []);
    if (dues.length === 0) return;
    const delay = Math.min(Math.max(Math.min(...dues) - now, TICK_FLOOR_MS), MAX_TIMER_MS);
    this.timer = outsideRelayScope(() => setTimeout(() => {
      this.tick();
      this.reschedule();
    }, delay));
    this.timer.unref?.();
  }

  /** Public for tests; the timer is its only production caller. */
  tick(): void {
    const now = this.now();
    for (const manager of this.deps.store.list()) {
      if (manager.inactive) continue;
      const runtime = this.runtime(manager.id);
      if (runtime.active || runtime.queue.length > 0) continue;
      const resume = this.deps.store.state(manager.id).resume;
      if (resume) {
        if (msOf(resume.at) > now) continue;
        // Claimed in `runTurn`: a cockpit that loses the lease drops it, as it does a timed watch.
        this.enqueue(manager.id, { kind: 'resume' });
      }
      const state = this.deps.store.state(manager.id);
      // Held by a usage limit until now: the turn they were owed.
      if (resume && state.followups.length > 0) this.enqueue(manager.id, { kind: 'followup' });
      if (manager.cronMinutes > 0 && this.checkDueAt(manager, state) <= now) {
        this.enqueue(manager.id, { kind: 'watch', forced: false });
      }
      const due = manager.jobs.filter(job => job.enabled && jobDueAt(manager, job) <= now);
      if (!due.length) continue;
      if (this.supervisionOwner(manager)) {
        if (due.some(job => job.id === FACTORY_REPORT_JOB)) this.trackTerminalTimer(this.runFactoryReport(manager.id));
        if (due.some(job => job.id !== FACTORY_REPORT_JOB)) this.trackTerminalTimer(this.stageTerminalWake(manager.id, 'job'));
      } else {
        for (const job of due) this.enqueue(manager.id, { kind: 'job', jobId: job.id });
      }
    }
  }

  // ---- agent chain (spec 2026-11-25-manager-agent-chain) -------------------------------------

  /** Usage-limit holds this process recorded, per manager: `accountHolds()` is asked on every pump. */
  private readonly chainHolds = new Map<string, Map<string, number>>();
  private chainHoldsLoaded = false;

  /** Rows a manager's chain has exhausted, as the queue keys them, so tasks avoid them too. */
  accountHolds(): { deadlines: ReadonlyMap<string, number>; deadline: ReadonlySet<string>; inFlight: ReadonlySet<string> } {
    if (!this.chainHoldsLoaded) {
      this.chainHoldsLoaded = true;
      // Inside a pump: loading must not re-enter the semaphore.
      for (const manager of this.deps.store.list()) if (hasChain(manager)) this.syncChainHolds(manager.id, false);
    }
    const now = this.now();
    const deadlines = new Map<string, number>();
    for (const holds of this.chainHolds.values()) {
      for (const [key, until] of holds) if (until > now) deadlines.set(key, Math.min(until, deadlines.get(key) ?? Infinity));
    }
    return { deadlines, deadline: new Set(deadlines.keys()), inFlight: new Set() };
  }

  private readonly chainHoldTimers = new Map<string, NodeJS.Timeout>();

  private syncChainHolds(id: string, notify = true): void {
    const manager = this.deps.store.get(id);
    const now = this.now();
    const holds = new Map<string, number>();
    // Only a manager with a chain shares its limits: one without backups behaves as it always did.
    if (manager && hasChain(manager)) {
      for (const hold of Object.values(this.deps.store.state(id).chain?.holds ?? {})) {
        const until = msOf(hold.until);
        if (hold.accountKey && hold.reason === 'usage-limit' && until > now) holds.set(hold.accountKey, Math.max(until, holds.get(hold.accountKey) ?? 0));
      }
    }
    const before = JSON.stringify([...(this.chainHolds.get(id) ?? [])]);
    if (holds.size > 0) this.chainHolds.set(id, holds);
    else this.chainHolds.delete(id);
    // A queue waiting on one of these must hear when it ends: nothing else wakes it.
    clearTimeout(this.chainHoldTimers.get(id));
    this.chainHoldTimers.delete(id);
    if (holds.size > 0) {
      const timer = setTimeout(() => this.syncChainHolds(id), Math.min(Math.min(...holds.values()) - now + 1_000, MAX_TIMER_MS));
      timer.unref?.();
      this.chainHoldTimers.set(id, timer);
    }
    if (notify && before !== JSON.stringify([...holds])) this.deps.onAccountHoldsChanged?.();
  }

  private async rowInfo(row: ChainRow): Promise<RowInfo> {
    const runner = row.runner !== undefined && isRunnerId(row.runner) ? row.runner : await this.deps.defaultRunner();
    const limit = await this.deps.accountLimit?.(runner, row.agentProfile).catch(() => undefined);
    const account = limit?.account ?? row.agentProfile ?? DEFAULT_AGENT_ACCOUNT_ID;
    const label = limit?.label ?? (row.agentProfile ?? 'default account');
    return {
      row,
      ref: { slot: row.slot, runner, profileId: account, label, ...(row.model ? { model: row.model } : {}) },
      key: rowKey(runner, account),
      accountKey: `${runner}:${account}`,
      ...(limit?.until !== undefined ? { workspaceUntil: limit.until } : {}),
    };
  }

  /** Why this row cannot answer now: its own hold, or a workspace hold on its account. */
  private rowHold(id: string, info: RowInfo, now: number): ChainHold | undefined {
    const own = this.deps.store.state(id).chain?.holds[info.key];
    if (own && msOf(own.until) > now) return own;
    if (info.workspaceUntil !== undefined && info.workspaceUntil > now) return { until: new Date(info.workspaceUntil).toISOString(), reason: 'held' };
    return undefined;
  }

  private updateChain(id: string, change: (chain: NonNullable<ManagerState['chain']>) => NonNullable<ManagerState['chain']>): void {
    this.deps.store.updateState(id, (state) => ({ ...state, chain: change(state.chain ?? { holds: {} }) }));
    this.syncChainHolds(id);
  }

  private setActive(id: string, slot: number, reason: ManagerAgentSwitchReason): void {
    this.updateChain(id, (chain) => {
      if (slot === 0) {
        const { active: _active, ...rest } = chain;
        return rest;
      }
      return { ...chain, active: { slot, reason, since: chain.active?.slot === slot ? chain.active.since : this.iso() } };
    });
  }

  private chainNotice(id: string, manager: Manager, from: RowInfo, to: RowInfo, reason: ManagerAgentSwitchReason, until?: string): void {
    const lost: Array<'connectors' | 'write'> = to.ref.runner !== 'claude' && hasConnectorGrant(manager.connectors) ? ['connectors'] : [];
    const reconnect = reason === 'auth' && isRunnerId(from.ref.runner) ? { provider: from.ref.runner, profileId: from.ref.profileId } : undefined;
    this.publish(id, {
      id: randomUUID(),
      seq: this.deps.store.nextSeq(id),
      at: this.iso(),
      kind: 'notice',
      text: switchNoticeText(from.ref, to.ref, reason, until, lost),
      agentSwitch: {
        from: from.ref,
        to: to.ref,
        reason,
        ...(until ? { until } : {}),
        ...(lost.length ? { lost } : {}),
        ...(reconnect ? { reconnect } : {}),
      },
    }, true);
    this.emitChange(id);
  }

  /** Back to #1. A settings edit also forgets login, billing and CLI retries, which it may have fixed. */
  private resetChain(id: string, manager: Manager, switchBack: boolean): void {
    const chain = this.deps.store.state(id).chain;
    if (!chain) return;
    const was = chain.active?.slot ?? 0;
    this.updateChain(id, (current) => ({
      holds: Object.fromEntries(Object.entries(current.holds).filter(([, hold]) => !switchBack && (hold.reason === 'usage-limit' || hold.reason === 'held'))),
    }));
    if (!switchBack || was === 0 || !hasChain(manager)) return;
    void Promise.all([this.rowInfo(chainOf(manager)[Math.min(was, chainOf(manager).length - 1)]!), this.rowInfo(chainOf(manager)[0]!)])
      .then(([from, to]) => this.chainNotice(id, manager, from, to, 'manual'), () => undefined);
  }

  /** A login is back: no row waits on it any longer (spec 2026-11-18-inline-account-reconnect). */
  private releaseAuthHolds(provider: string, profileId: string): void {
    const key = rowKey(provider, profileId);
    for (const manager of this.deps.store.list()) {
      const hold = this.deps.store.state(manager.id).chain?.holds[key];
      if (hold?.reason !== 'auth') continue;
      this.updateChain(manager.id, (chain) => ({ ...chain, holds: Object.fromEntries(Object.entries(chain.holds).filter(([other]) => other !== key)) }));
    }
  }

  /** The row a turn starts on, with the notice when that is not the row that answered last. */
  private async chainPlan(id: string, manager: Manager): Promise<ChainPlan | undefined> {
    if (!hasChain(manager)) return undefined;
    const rows = chainOf(manager);
    const infos = await Promise.all(rows.map((row) => this.rowInfo(row)));
    const now = this.now();
    const state = this.deps.store.state(id);
    const active = Math.min(state.chain?.active?.slot ?? 0, rows.length - 1);
    const preferred = manager.failback === 'manual' ? active : 0;
    const { row, skipped } = pickRow(rows, preferred, (candidate) => this.rowHold(id, infos[candidate.slot]!, now));
    // Every row held: the preferred row is tried as today, but nothing switched, so no notice.
    if (row.slot !== active && skipped.length < rows.length) {
      if (row.slot === 0) {
        this.chainNotice(id, manager, infos[active]!, infos[0]!, 'back');
        this.setActive(id, 0, 'back');
      } else {
        const blocked = skipped.find((entry) => entry.row.slot === active) ?? skipped[0];
        const cause = blocked?.hold;
        const reason = cause?.reason ?? 'held';
        this.chainNotice(id, manager, infos[blocked?.row.slot ?? active]!, infos[row.slot]!, reason, reason === 'usage-limit' || reason === 'held' ? cause?.until : undefined);
        this.setActive(id, row.slot, reason);
      }
    }
    return { rows, infos, row };
  }

  /**
   * One turn across the chain: a row that runs out of limits, loses its login, its credits or its CLI
   * hands the same turn to the next open row. A manager without backups runs exactly `drive`.
   */
  private async driveChain(
    id: string,
    manager: Manager,
    plan: ChainPlan | undefined,
    prompt: string,
    turn: ActiveTurn,
    onProgress: (progress: Progress) => void,
    hooks: { cutOff?: (partial: DriveResult, ref: ManagerAgentRef) => void; resumed?: () => void } = {},
  ): Promise<ChainOutcome> {
    if (!plan) return { result: await this.drive(id, manager, prompt, turn, onProgress), ran: manager };
    const { rows, infos } = plan;
    const attempted = new Set<number>();
    let row = plan.row;
    let current = prompt;
    let spent = 0;
    for (;;) {
      attempted.add(row.slot);
      const info = infos[row.slot]!;
      const ran = withRow(manager, row);
      const attempt = await this.drive(id, ran, current, turn, onProgress);
      spent += attempt.costUsd;
      const result = { ...attempt, costUsd: spent };
      if (!this.deps.store.get(id)) return { result, ran, ref: info.ref };
      const now = this.now();
      const resetAt = this.usageLimit(result, turn);
      const cause = result.error ? failureCause(result.error, result.text) : undefined;
      const reason = cause && !turn.stopped && !turn.timedOut ? failoverReason(classifyManagerFailure(cause), resetAt !== undefined) : undefined;
      if (!reason) {
        // A turn that got through proves the row works again.
        if (!result.error && !turn.stopped && this.deps.store.state(id).chain?.holds[info.key]) {
          this.updateChain(id, (chain) => ({ ...chain, holds: Object.fromEntries(Object.entries(chain.holds).filter(([key]) => key !== info.key)) }));
        }
        // Every row was held and the preferred one got through anyway: it is the one answering now.
        if (!result.error && !turn.stopped && (this.deps.store.state(id).chain?.active?.slot ?? 0) !== row.slot) {
          this.setActive(id, row.slot, row.slot === 0 ? 'back' : 'held');
        }
        return { result, ran, ref: info.ref };
      }
      const reset = resetAt?.getTime() ?? (reason === 'usage-limit' ? parseUsageLimit(cause!, now)?.resetAt.getTime() : undefined);
      const hold = holdFor(reason, this.deps.store.state(id).chain?.holds[info.key], now, reset);
      this.updateChain(id, (chain) => ({ ...chain, holds: { ...chain.holds, [info.key]: { ...hold, ...(reason === 'usage-limit' ? { accountKey: info.accountKey } : {}) } } }));
      const next = nextRow(rows, row.slot, attempted, (candidate) => this.rowHold(id, infos[candidate.slot]!, now));
      if (!next) {
        // Every row is out: wait for the first reset, as a manager without backups waits for its own.
        const release = reason === 'usage-limit' && this.deps.autoResume?.() !== false
          ? earliestRelease(infos.map((candidate) => this.rowHold(id, candidate, now)))
          : undefined;
        return { result, ran, ref: info.ref, ...(release !== undefined ? { exhaustedUntil: new Date(release) } : {}) };
      }
      hooks.cutOff?.(result, info.ref);
      this.chainNotice(id, manager, info, infos[next.slot]!, reason, reason === 'usage-limit' ? hold.until : undefined);
      this.setActive(id, next.slot, reason);
      hooks.resumed?.();
      current = `${cutOffNote(refName(info.ref), result.commands)}${prompt}`;
      row = next;
    }
  }

  /** `activeAgent` for the summary: only while a backup answers. */
  private async activeAgentOf(manager: Manager, state: ManagerState): Promise<ManagerSummary['activeAgent'] | undefined> {
    const active = state.chain?.active;
    if (!hasChain(manager) || !active || active.slot === 0) return undefined;
    const rows = chainOf(manager);
    const row = rows[active.slot];
    if (!row) return undefined;
    const [info, primary] = await Promise.all([this.rowInfo(row), this.rowInfo(rows[0]!)]);
    const hold = this.rowHold(manager.id, primary, this.now());
    return {
      agent: info.ref,
      reason: active.reason,
      since: active.since,
      ...(hold ? { primaryBackAt: hold.until } : {}),
    };
  }

  // ---- sessions and memory (spec 2026-11-21-manager-short-sessions-and-memory) ---------------

  /** Watches and jobs always start over; a chat resumes only a warm, small, young transcript. */
  private resumes(kind: ActiveTurn['kind'], meta: ManagerState['sessions']['chat']): boolean {
    if (kind !== 'chat' || !meta) return false;
    const now = this.now();
    return now - msOf(meta.lastAt) < SESSION_IDLE_MS
      && now - msOf(meta.startedAt) < SESSION_AGE_MS
      && (meta.contextTokens ?? 0) < SESSION_CONTEXT_MAX;
  }

  /** What a new chat session starts from besides memory: recent exchanges and followed tasks. */
  private preamble(id: string, sources: ManagerProjectSource[], handback = false): string {
    const { store } = this.deps;
    const messages = store.messages(id).filter((message) => !(message.kind === 'assistant' && message.streaming));
    const tasks = Object.entries(store.state(id).follows)
      .sort(([, a], [, b]) => msOf(b.at) - msOf(a.at))
      .slice(0, PREAMBLE_TASKS)
      .flatMap(([key]) => {
        const [projectId, runId] = key.split('/');
        const run = projectId && runId ? findRun(sources.find((source) => source.id === projectId)?.runs() ?? [], runId) : undefined;
        return run ? [`- [[task:${projectId}/${run.id}]] ${run.status}${run.prNumber !== undefined ? `, PR #${run.prNumber}` : ''}: ${run.title ?? run.task.slice(0, 80)}`] : [];
      });
    return sessionPreamble(messages, tasks, handback);
  }

  /** The manager's memory, importing Claude Code's auto-memory for its workdir once. */
  private memoryFor(id: string, claudeConfigDir?: string): MemoryFile {
    const { store } = this.deps;
    const dir = store.dir(id);
    const current = readMemory(dir, (message) => console.warn(`[cezar] ${message}`)) ?? { entries: [] };
    if (current.imported) return current;
    const at = this.iso();
    const imported = claudeAutoMemory(store.workdir(id), claudeConfigDir, at).filter((entry) => !current.entries.some((other) => other.key === entry.key));
    let entries = current.entries;
    for (const entry of imported) {
      const next = setMemoryEntry({ entries }, entry.key, { kind: entry.kind, text: entry.text, ...(entry.why ? { why: entry.why } : {}) }, at, 'import');
      if ('error' in next) continue;
      entries = next.entries;
    }
    const file: MemoryFile = { entries, imported: { at, count: entries.length - current.entries.length } };
    try {
      writeMemory(dir, file);
    } catch (error) {
      console.warn(`[cezar] manager ${id} memory: ${error instanceof Error ? error.message : String(error)}`);
    }
    return file;
  }

  private memoryResponse(file: MemoryFile): ManagerMemoryResponse {
    return { entries: file.entries, limits: { entries: MANAGER_MEMORY_LIMITS.entries, bytes: MANAGER_MEMORY_LIMITS.bytes }, usedBytes: memoryBytes(file.entries) };
  }

  /** Memory reaches every later system prompt unfenced, and a watch reads untrusted text: no write
   *  lands while one runs. The route cannot tell the cockpit from the agent, so the user's waits too. */
  private watching(id: string): boolean {
    return this.runtimes.get(id)?.active?.kind === 'watch';
  }

  /** The Claude config dir a turn would import from: the manager's account, not the server's own. */
  private async claudeConfigDir(manager: Manager): Promise<string | undefined> {
    const runner = await this.runnerOf(manager);
    const profile = supportsProfiles(runner) ? await resolveProfileEnvForRoot(undefined, runner, manager.agentProfile) : { env: {} };
    return (profile.env as Record<string, string | undefined>).CLAUDE_CONFIG_DIR ?? process.env.CLAUDE_CONFIG_DIR;
  }

  async memory(id: string): Promise<ManagerMemoryResponse | undefined> {
    const manager = this.deps.store.get(id);
    if (!manager) return undefined;
    return this.memoryResponse(this.memoryFor(id, await this.claudeConfigDir(manager)));
  }

  async setMemory(id: string, key: string, input: PutManagerMemoryInput): Promise<ManagerMemoryResponse | ManagerRefusal | undefined> {
    const manager = this.deps.store.get(id);
    if (!manager) return undefined;
    if (this.watching(id)) return { error: MEMORY_DURING_WATCH, status: 409 };
    const next = setMemoryEntry(this.memoryFor(id, await this.claudeConfigDir(manager)), key, input, this.iso(), input.source);
    if ('error' in next) return next;
    writeMemory(this.deps.store.dir(id), next);
    return this.memoryResponse(next);
  }

  async removeMemory(id: string, key: string): Promise<ManagerMemoryResponse | ManagerRefusal | undefined> {
    const manager = this.deps.store.get(id);
    if (!manager) return undefined;
    if (this.watching(id)) return { error: MEMORY_DURING_WATCH, status: 409 };
    const next = removeMemoryEntry(this.memoryFor(id, await this.claudeConfigDir(manager)), key);
    if ('error' in next) return next;
    writeMemory(this.deps.store.dir(id), next);
    return this.memoryResponse(next);
  }

  // ---- connectors (spec 2026-11-12-manager-connectors) --------------------------------------

  private async runnerOf(manager: Manager): Promise<RunnerId> {
    return manager.runner !== undefined && isRunnerId(manager.runner) ? manager.runner : this.deps.defaultRunner();
  }

  /** Every Claude session's init, chat, watch, job, probe and call alike: the status churns. */
  private observeConnectors(id: string, event: Extract<AgentEvent, { type: 'mcp-servers' }>): ObservedConnectors | undefined {
    if (!this.deps.store.get(id)) return undefined;
    return this.deps.store.updateState(id, (state) => ({ ...state, connectors: observeConnectors(event, state.connectors, this.iso()) })).connectors;
  }

  private connectorsOf(manager: Manager, runner: RunnerId): ManagerConnectorsResponse {
    if (runner !== 'claude') return { available: false, reason: CONNECTORS_CLAUDE_ONLY, servers: [] };
    const observed = this.deps.store.state(manager.id).connectors;
    return { available: true, ...(observed ? { observedAt: observed.observedAt } : {}), servers: connectorInfos(manager.connectors, observed) };
  }

  async connectors(id: string): Promise<ManagerConnectorsResponse | undefined> {
    const manager = this.deps.store.get(id);
    return manager ? this.connectorsOf(manager, await this.runnerOf(manager)) : undefined;
  }

  /** A Claude session with no tools, ended as soon as its init reports the servers: no model turn is needed. */
  async refreshConnectors(id: string): Promise<ManagerConnectorsResponse | ManagerRefusal | undefined> {
    const manager = this.deps.store.get(id);
    if (!manager) return undefined;
    if (manager.inactive) return { error: MANAGER_INACTIVE, status: 409 };
    const runner = await this.runnerOf(manager);
    if (runner !== 'claude') return this.connectorsOf(manager, runner);
    const profile = await resolveProfileEnvForRoot(undefined, runner, manager.agentProfile);
    let session: AgentSession | undefined;
    let seen = false;
    const stop = () => {
      if (!session) return;
      if (session.hardStop) session.hardStop();
      else session.interrupt();
    };
    try {
      session = (this.deps.runnerFor ?? createRunner)(runner).startSession({
        userPrompt: 'Reply with OK.',
        // A connector probe: it answers nothing the user reads, so nothing can steer it.
        globalInstructions: false,
        cwd: this.deps.store.workdir(id),
        allowedTools: [],
        env: { ...profile.env, CEZ_MANAGER_ID: id },
      }, (event) => {
        if (event.type !== 'mcp-servers') return;
        this.observeConnectors(id, event);
        seen = true;
        stop();
      }, { autoEndAfterFirstTurn: true });
      // An init that arrived before `session` was assigned could not stop it.
      if (seen) stop();
      const limit = setTimeout(stop, CONNECTOR_PROBE_LIMIT_MS);
      limit.unref?.();
      await session.result.catch(() => undefined).finally(() => clearTimeout(limit));
    } catch (error) {
      console.warn(`[cezar] manager ${id} connector probe: ${error instanceof Error ? error.message : String(error)}`);
    }
    const current = this.deps.store.get(id);
    return current ? this.connectorsOf(current, runner) : undefined;
  }

  /**
   * One approved call, and nothing else: a one-shot session whose only allowed tool is that one,
   * fenced by a `PreToolUse` hook that denies any input but the approved one.
   */
  private async callConnector(id: string, action: ConnectorCall): Promise<{ ok: boolean; result: string }> {
    const { store } = this.deps;
    const manager = store.get(id);
    if (!manager) return { ok: false, result: 'manager not found' };
    if (manager.inactive) return { ok: false, result: 'This manager is inactive: reactivate it to run the call.' };
    const runner = await this.runnerOf(manager);
    if (runner !== 'claude') return { ok: false, result: CONNECTORS_CLAUDE_ONLY };
    const name = action.connectorName ?? connectorDisplayName(action.connector, store.state(id).connectors);
    const unavailable = { ok: false, result: `${name} is temporarily unavailable. Try again when it reconnects.` };
    const tool = connectorToolName(action.connector, action.tool);
    const approved = canonicalJson(action.args);
    const profile = await resolveProfileEnvForRoot(undefined, runner, manager.agentProfile);
    const fence = connectorCallFence(tool, action.args);
    const inputs = new Map<string, unknown>();
    const results: Array<{ input: unknown; result: string; isError: boolean }> = [];
    let gone = false;
    let text = '';
    let error: string | undefined;
    let session: AgentSession | undefined;
    const stop = () => {
      if (!session) return;
      if (session.hardStop) session.hardStop();
      else session.interrupt();
    };
    try {
      session = (this.deps.runnerFor ?? createRunner)(runner).startSession({
        systemPrompt: 'You run one tool call the user approved in cezar, exactly as approved, and nothing else.',
        userPrompt: connectorCallPrompt(tool, action.args),
        // The user approved this exact call; instructions must not rewrite it after the fact.
        globalInstructions: false,
        cwd: store.workdir(id),
        allowedTools: [tool],
        env: { ...profile.env, CEZ_MANAGER_ID: id },
        claudeSettings: fence.settings,
        ...(manager.model && !agentModelsLocked() ? { model: manager.model } : {}),
      }, (event) => {
        switch (event.type) {
          case 'mcp-servers': {
            const server = this.observeConnectors(id, event)?.servers.find((candidate) => candidate.key === action.connector);
            // `pending` may still connect within the session; anything else will not.
            if (!server || (server.status !== 'pending' && (server.status !== 'connected' || !event.tools.includes(tool)))) {
              gone = true;
              stop();
            }
            break;
          }
          case 'tool-call':
            if (event.tool === tool) inputs.set(event.id, event.input);
            break;
          case 'tool-result':
            if (inputs.has(event.toolCallId)) results.push({ input: inputs.get(event.toolCallId), result: event.result, isError: event.isError });
            break;
          case 'text':
            text += event.text;
            break;
          case 'error':
            error = event.message;
            break;
          default:
            break;
        }
      }, { autoEndAfterFirstTurn: true });
      if (gone) stop();
      const limit = setTimeout(stop, CONNECTOR_CALL_LIMIT_MS);
      limit.unref?.();
      await session.result.catch((cause) => {
        error ??= cause instanceof Error ? cause.message : String(cause);
      }).finally(() => clearTimeout(limit));
    } finally {
      fence.cleanup();
    }
    const done = results.find((call) => !call.isError);
    if (done) {
      // The hook is the fence; this only says so loudly if it ever failed open.
      if (canonicalJson(done.input ?? {}) !== approved) return { ok: false, result: `The call ran with input other than the approved one. Check ${name} now.` };
      // The summary leads so the card reads as a sentence; the raw reply stays for the manager.
      const summary = text.split('\n').map((line) => line.trim()).find(Boolean)?.slice(0, 300);
      const raw = clipResult(done.result);
      return { ok: true, result: [summary, raw].filter(Boolean).join('\n') || `Called ${action.tool}.` };
    }
    if (gone || text.includes(CONNECTOR_UNAVAILABLE)) return unavailable;
    const failed = results.at(-1);
    if (failed) return { ok: false, result: clipResult(`The call failed: ${failed.result}`) };
    return { ok: false, result: error ? clipResult(`The call did not run: ${error}`) : 'The call did not run.' };
  }

  // ---- the agent's tools -------------------------------------------------------------------

  private async toolScope(id: string, projectId: string | undefined, write: boolean): Promise<{ manager: Manager; source?: ManagerProjectSource } | ManagerRefusal> {
    const manager = this.deps.store.get(id);
    if (!manager) return { error: 'manager not found', status: 404 };
    if (write && this.runtimes.get(id)?.active?.kind === 'watch') return { error: WATCH_REFUSAL, status: 409 };
    if (projectId === undefined) return { manager };
    const source = (await this.sources(manager)).find((candidate) => candidate.id === projectId);
    if (!source) return { error: `this manager is not connected to project ${projectId}`, status: 403 };
    return { manager, source };
  }

  /** A retry can come due or a credential can be replaced while the cockpit is offline.
   * Discover waits from approved plans on boot, then check only projects that still have one. */
  private async checkPendingPlans(): Promise<void> {
    if (this.checkingPlanWaits) return;
    const managers = this.deps.store.list();
    if (!managers.length) {
      this.discoverPlanWaits = false;
      return;
    }
    this.checkingPlanWaits = true;
    try {
      const sources = await this.deps.projects().catch(() => undefined);
      if (!sources) return;
      for (const source of sources) {
        if (this.disposed) return;
        if (this.discoverPlanWaits && managers.some(manager => connectedTo(manager, source.id))) this.projectsWithPlanWaits.add(source.id);
        if (!source.available || !this.projectsWithPlanWaits.has(source.id)) continue;
        try { await this.reconcilePlanWaits(source); }
        catch { this.projectsWithPlanWaits.add(source.id); } // An unavailable vault can recover on the next check.
      }
      this.discoverPlanWaits = false;
    } finally {
      this.checkingPlanWaits = false;
    }
  }

  async reconcilePlanWaits(source: Pick<ManagerProjectSource, 'id' | 'root' | 'dataDir'>): Promise<void> {
    const { store, secrets } = this.deps;
    if (this.disposed) return;
    const records = this.projectRecords(source);
    const plans = records.list().plans;
    this.projectsWithPlanWaits.delete(source.id);
    const waits = plans.flatMap(plan => {
      const key = followKey(source.id, plan.id);
      const wait = plan.status === 'blocked' ? plan.credentialWait : plan.status === 'active' ? plan.connectionRetry : undefined;
      if (!wait) return [];
      const credential = 'name' in wait;
      const ledger = `${credential ? 'credential' : 'connection'}:${key}:${wait.id}`;
      const receipts = credential ? 'credentialReceipts' as const : 'connectionRetryReceipts' as const;
      return [{ plan, key, ledger, wait, receipts }];
    });
    for (const manager of store.list()) {
      const active = new Set(waits.filter(wait => wait.plan.managerId === manager.id).map(wait => wait.ledger));
      this.pruneFollowups(manager.id, entry => (entry.ledger.startsWith(`credential:${source.id}/`)
        || entry.ledger.startsWith(`connection:${source.id}/`)) && !active.has(entry.ledger));
    }
    for (const { plan, key, ledger, receipts, wait } of waits) {
      const { id } = wait;
      const manager = store.get(plan.managerId);
      if (!manager || !connectedTo(manager, source.id) || store.state(manager.id)[receipts][key] === id) continue;
      this.projectsWithPlanWaits.add(source.id);
      if (manager.inactive || manager.followUp === false || managerAccessOf(manager, source.id) !== 'write') continue;
      if ('at' in wait && Date.parse(wait.at) > this.now()) continue;
      if ('name' in wait) {
        const written = await secrets?.agentCredentialWrite({ projectId: source.id, root: source.root }, wait.name);
        if (!written || written === wait.previousWrite) continue;
      }
      await records.withCurrentPlanWait(plan.id, id, () => {
        const current = store.get(manager.id);
        if (this.disposed || !current || current.inactive || current.followUp === false
          || !connectedTo(current, source.id) || managerAccessOf(current, source.id) !== 'write') return;
        if (store.state(manager.id)[receipts][key] === id) return;
        const line = 'name' in wait
          ? `The project vault has a new write for ${wait.name} in ${source.id}. Read plan ${plan.id}, verify access without printing the value, and continue the approved objective if access works.`
          : `The connection retry for plan ${plan.id} in ${source.id} is due. Check the current brief and retry the outstanding service request. If the service is still unavailable, schedule the next retry.`;
        store.updateState(manager.id, state => ({
          ...state, [receipts]: { ...state[receipts], [key]: id },
          followups: [...state.followups, { ledger, line }],
        }));
        this.scheduleFollowup(manager.id);
      });
    }
  }

  private projectRecords(source: Pick<ManagerProjectSource, 'root' | 'dataDir'>): ProjectManagerRecords {
    return new ProjectManagerRecords(source.dataDir ?? join(source.root, '.ai/cezar'));
  }

  async records(id: string, projectId?: string) {
    const manager = this.deps.store.get(id);
    if (!manager) return { error: 'manager not found', status: 404 } as const;
    const sources = (await this.sources(manager)).filter((source) => source.available);
    if (projectId !== undefined && !sources.some((source) => source.id === projectId)) {
      return { error: 'project is unavailable to this manager', status: 403 } as const;
    }
    return { projects: sources.filter((source) => projectId === undefined || source.id === projectId)
      .map((source) => ({ projectId: source.id, ...this.projectRecords(source).list(id) })) };
  }

  async changeRecord(id: string, projectId: string, command: ManagerRecordCommand) {
    const scope = await this.toolScope(id, projectId, true);
    if ('error' in scope) return scope;
    const source = scope.source!;
    if (scope.manager.inactive || !source.available || managerAccessOf(scope.manager, projectId) !== 'write') {
      return { error: 'this manager cannot modify project records', status: 403 } as const;
    }
    if (command.action === 'acknowledge-note') {
      const active = this.runtimes.get(id)?.active;
      const noteId = command.id;
      const requested = command.ownerRequestMessageId;
      const chat = active?.messageIds?.map(mid => this.deps.store.message(id, mid)).reverse().find(message =>
        message?.kind === 'user' && (!requested || message.id === requested)
        && message.text.split('\n').some(line => requestsNoteAcknowledgement(line, noteId)));
      let intent = chat?.id;
      if (!intent) {
        try {
          const openCode = this.deps.openCodeScreens;
          const claude = this.deps.claudeScreen?.(scope.manager);
          if (claude || openCode?.get(scope.manager)) {
            const client = claude ? await claude.currentClientInput(this.deps.store) : await openCode?.currentClientInput(scope.manager);
            if (client && requestsNoteAcknowledgement(client.text, noteId)) intent = client.id;
          } else {
            intent = await nativeNoteRequest(this.deps.store, id, noteId);
          }
        } catch { return { error: 'Could not confirm the current terminal request. Try again when the terminal is connected.', status: 503 } as const; }
      }
      if (!intent || (requested && intent !== requested)) {
        return { error: 'Marking a note read requires the client’s current message: /ack-note <id> or Mark note <id> as read.', status: 403 } as const;
      }
      command = { ...command, ownerRequestMessageId: intent };
    }
    try {
      const records = this.projectRecords(source);
      // `apply` syncs too, but would drop a file withdrawal's cancellation.
      await this.syncPlanFiles(projectId, records, () => source.runs());
      const runs = source.runs();
      const linked = new Set(runs.map((run) => run.id));
      const vault = this.deps.secrets;
      let cancelError: ManagerRefusal | undefined;
      const record = await records.apply(id, command, { type: 'manager', managerId: id }, (runId) => linked.has(runId), async record => {
        if (!('status' in record)) return;
        const prefix = `credential:${followKey(projectId, record.id)}:`;
        this.pruneFollowups(id, entry => entry.ledger.startsWith(prefix) && entry.ledger !== prefix + record.credentialWait?.id);
        const connection = `connection:${followKey(projectId, record.id)}:`;
        this.pruneFollowups(id, entry => entry.ledger.startsWith(connection) && entry.ledger !== connection + record.connectionRetry?.id);
        if (record.credentialWait || record.connectionRetry) this.projectsWithPlanWaits.add(projectId);
        if (record.status === 'active') return;
        const current = source.runs();
        this.pruneWithdrawnFollowups(id, projectId, records, current);
        if (command.action !== 'withdraw-plan') return;
        cancelError = await this.cancelWithdrawnWorkers(id, projectId, records, current, record);
      }, vault && (name => vault.agentCredentialWrite({ projectId, root: source.root }, name)));
      return cancelError ? { ...cancelError, record } : { record };
    } catch (error) {
      if (error instanceof ManagerRecordError) return { error: error.message, status: error.status };
      if (error instanceof SecretsError) return { error: error.message, status: 409 } as const;
      throw error;
    }
  }

  /** Call inside the records lock, so a second plan cannot acquire the worker midway. */
  private async cancelWithdrawnWorkers(id: string, projectId: string, records: ProjectManagerRecords, runs: RunRecord[],
    plan: Pick<ManagerPlan, 'id' | 'finishInFlight'>): Promise<ManagerRefusal | undefined> {
    let cancelError: ManagerRefusal | undefined;
    const owned = records.withdrawnWorkers(runs, plan.id);
    for (const run of runs) {
      if (!owned.has(run.id) || run.startedByManager?.id !== id) continue;
      if (plan.finishInFlight && (run.status === 'running' || descendantsOf(runs, run.id).some(child => child.status === 'running'))) continue;
      if (!LIVE_STATUSES.has(run.status) && !run.autoResumeAt) continue;
      const result = await this.cancelTask(id, { projectId, runId: run.id, reason: 'Client withdrew the project plan.' });
      if ('error' in result) cancelError ??= result;
    }
    return cancelError;
  }

  /** Sync the plan files; a plan set to `Status: withdrawn` ends its workers as `withdraw-plan` does.
   *  Repeats on every sync, since another writer may have stored the withdrawal; settled runs are skipped. */
  private async syncPlanFiles(projectId: string, records: ProjectManagerRecords, runs: () => RunRecord[]): Promise<void> {
    await records.syncFiles(async (withdrawn) => {
      const current = runs();
      for (const plan of withdrawn) {
        if (!current.some(run => run.startedByManager?.id === plan.managerId && (LIVE_STATUSES.has(run.status) || run.autoResumeAt))) continue;
        this.pruneWithdrawnFollowups(plan.managerId, projectId, records, current);
        const refusal = await this.cancelWithdrawnWorkers(plan.managerId, projectId, records, current, plan);
        if (refusal) console.warn(`[cezar] withdrawn plan ${plan.id}: ${refusal.error}`);
      }
    });
  }

  private async forward(path: string, init?: { method: string; body?: unknown; managerId?: string }): Promise<Response> {
    return this.deps.request(`/api/v1${path}`, {
      method: init?.method ?? 'GET',
      headers: {
        host: '127.0.0.1',
        ...(init?.managerId ? { 'x-cezar-manager-id': init.managerId } : {}),
        ...(init?.body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(init?.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });
  }

  /** Whether the project runs tasks in its checkout by default (spec 2026-10-20-trunk-based-projects).
   *  An unreadable config answers no: the request then goes out as asked. */
  private async inPlaceProject(prefix: string): Promise<boolean> {
    const response = await this.forward(`${prefix}/config`).catch(() => undefined);
    if (!response?.ok) return false;
    const config = (await response.json().catch(() => ({}))) as { taskWorkspace?: unknown };
    return config.taskWorkspace === 'in-place';
  }

  private static async refusalOf(response: Response): Promise<ManagerRefusal> {
    const body = (await response.json().catch(() => ({}))) as { error?: unknown };
    const status = response.status;
    return {
      error: typeof body.error === 'string' ? body.error : `${status} ${response.statusText}`,
      status: status === 400 || status === 403 || status === 404 || status === 409 ? status : 502,
    };
  }

  /** Tool reads and writes can discover a source after the turn started. */
  private rememberTaskSource(id: string, projectId: string, runId: string): void {
    const active = this.runtimes.get(id)?.active;
    if (active && !active.sourceTasks?.some((entry) => entry.projectId === projectId && entry.runId === runId)) {
      active.sourceTasks = [...(active.sourceTasks ?? []), { projectId, runId }];
    }
  }

  async taskDetail(id: string, projectId: string, runId: string): Promise<ManagerTaskDetail | ManagerRefusal> {
    const scope = await this.toolScope(id, projectId, false);
    if ('error' in scope) return scope;
    const source = scope.source;
    const runs = source?.runs() ?? [];
    const rows = taskDetailRows(runs, runId);
    if (!source || !rows) return { error: 'task not found', status: 404 };
    this.rememberTaskSource(id, projectId, rows.task.runId);
    const lastMessage = lastAssistantText(source.root, rows.task.runId);
    const run = runs.find((candidate) => candidate.id === rows.task.runId);
    const requestId = activeTaskRequestId(run);
    const managerMayAnswer = Boolean(
      scope.manager.autonomous && !scope.manager.inactive && requestId && managerAccessOf(scope.manager, projectId) === 'write'
      && !run?.asks?.some((ask) => ask.requestId === requestId && ask.closed),
    );
    const ci = run?.activity === 'monitoring' ? run.ciWait : undefined;
    const steering: NonNullable<ManagerTaskDetail['steering']> = [
      ...(run?.deferredManagerSteers ?? []).filter((entry) => entry.managerId === id)
        .map((entry) => ({ id: entry.id, status: 'queued' as const })),
      ...(run?.managerSteerReceipts ?? []).filter((entry) => entry.managerId === id)
        .map(({ id, status, reason }) => ({ id, status, ...(reason ? { reason } : {}) })),
    ];
    return {
      ...rows,
      ...(lastMessage ? { lastMessage } : {}),
      ...(requestId ? { openQuestion: { requestId, managerMayAnswer } } : {}),
      ...(ci ? { waitingForCi: { pr: ci.pr, headSha: ci.headSha, deadline: new Date(ci.deadline).toISOString() } } : {}),
      ...(steering.length ? { steering } : {}),
    };
  }

  /** The user's own chat message, read off the log: `fromMessage` copies it verbatim, attachments too. */
  private forwardOf(id: string, ref: string): Forward | ManagerRefusal {
    const { store } = this.deps;
    const newestFirst = [...store.messages(id)].reverse();
    const wanted = ref === 'last' ? this.runtimes.get(id)?.active?.messageIds?.at(-1) : ref;
    const message = wanted ? newestFirst.find((candidate) => candidate.id === wanted) : newestFirst.find((candidate) => candidate.kind === 'user');
    if (message?.kind !== 'user') return { error: ref === 'last' ? 'there is no user message to forward' : `no user message ${ref} in this chat`, status: 404 };
    const images: AttachmentInput[] = [];
    const skipped: string[] = [];
    let total = 0;
    for (const attachment of message.attachments ?? []) {
      const label = attachment.name ?? attachment.file;
      let data: string;
      try {
        data = readFileSync(join(store.attachmentsDir(id), attachment.file)).toString('base64');
      } catch {
        skipped.push(label);
        continue;
      }
      // The bounds `POST /runs` and `/messages` hold an attachment list to (`attachmentInputSchema`).
      if (data.length > ATTACHMENT_BASE64_LIMIT || total + data.length > MAX_ATTACHMENTS_TOTAL_BASE64 || images.length >= MAX_ATTACHMENTS_PER_MESSAGE) {
        skipped.push(label);
        continue;
      }
      total += data.length;
      images.push({ mediaType: attachment.mediaType, data, ...(attachment.name ? { name: attachment.name } : {}) });
    }
    return {
      text: message.text,
      images,
      forwarded: { messageId: message.id, chars: message.text.length, attachments: images.length, ...(skipped.length > 0 ? { skipped } : {}) },
    };
  }

  /** The text a task receives: the model's words, then the forwarded message. Placeholders refused. */
  private composed(id: string, written: string | undefined, input: { fromMessage?: string; allowPlaceholder?: boolean }): { text: string; forward?: Forward } | ManagerRefusal {
    const forward = input.fromMessage !== undefined ? this.forwardOf(id, input.fromMessage) : undefined;
    if (forward && 'error' in forward) return forward;
    // A forward brings the content itself, so only bare text can have lost it to a placeholder.
    const marker = forward || input.allowPlaceholder ? undefined : placeholderIn(written);
    if (marker) return { error: placeholderRefusal(marker), status: 400 };
    const text = forward ? withForwarded(written, forward.text, forward.images.length) : written ?? '';
    if (text.length > FORWARD_TEXT_LIMIT) {
      return { error: `the text and the forwarded message come to ${text.length} characters; a task takes at most ${FORWARD_TEXT_LIMIT}. Shorten your part, or forward without one.`, status: 400 };
    }
    return { text, ...(forward ? { forward } : {}) };
  }

  /** `retry`: the task being retried — its pair ranks first while still allowed, and its model and effort stay only on its runner. */
  async createTask(id: string, input: ManagerCreateTaskInput, retry?: RetriedTaskAgent): Promise<ManagerCreateTaskResponse | ManagerRefusal> {
    const scope = await this.toolScope(id, input.projectId, true);
    if ('error' in scope) return scope;
    if (!input.requestId) return this.startManagerTask(id, input, scope, retry);
    return withTaskRequest(this.deps.store.dir(id), input.requestId, input, () => {
      const run = scope.source?.runs().find(candidate => candidate.startedByManager?.id === id
        && candidate.startedByManager.requestId === input.requestId);
      if (!run) return undefined;
      // Authorship survives an explicit unfollow. Repair only a dispatch whose bookkeeping never finished.
      if (!Object.hasOwn(this.deps.store.state(id).created, followKey(input.projectId, run.id))) {
        this.recordFollow(id, input.projectId, run.id, run.createdAt, true);
      }
      this.rememberTaskSource(id, input.projectId, run.id);
      return { projectId: input.projectId, runId: run.id };
    }, async reserve => {
      const result = await this.startManagerTask(id, input, scope, retry, reserve);
      const source = scope.source;
      if (!('error' in result) && source) {
        await this.linkPlanStep(id, input.projectId, this.projectRecords(source), () => source.runs(), input.requestId, result.runId, 'in-progress');
      }
      return result;
    });
  }

  /** Link a run started as `<plan-id>.<step-id>` to that step. The task already runs, so a failure only warns. */
  private async linkPlanStep(id: string, projectId: string, records: ProjectManagerRecords, runs: () => RunRecord[],
    requestId: string | undefined, runId: string, state: 'in-progress' | 'awaiting-verification' | 'blocked'): Promise<void> {
    const step = planStepOf(requestId);
    if (!step || this.disposed) return;
    try {
      await this.syncPlanFiles(projectId, records, runs);
      await records.linkStep(id, step.planId, step.stepId, runId, state);
    } catch (error) {
      console.warn(`[cezar] manager ${id} plan step ${requestId}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** `<data dir>/plans/<id>.md` when the request ID names a step of this manager's file-backed plan. */
  private planFileOf(id: string, source: ManagerProjectSource, requestId: string | undefined): { path: string; stepId: string } | undefined {
    const step = planStepOf(requestId);
    if (!step) return undefined;
    const plan = this.projectRecords(source).list(id).plans.find(item => item.id === step.planId && item.file !== undefined);
    if (!plan?.steps.some(item => item.id === step.stepId)) return undefined;
    return { path: join(source.dataDir ?? join(source.root, '.ai/cezar'), 'plans', `${plan.id}.md`), stepId: step.stepId };
  }

  private async startManagerTask(id: string, input: ManagerCreateTaskInput, scope: { manager: Manager; source?: ManagerProjectSource },
    retry?: RetriedTaskAgent, reserve?: () => Promise<void>): Promise<ManagerCreateTaskResponse | ManagerRefusal> {
    const readOnly = managerAccessOf(scope.manager, input.projectId) === 'read';
    if (readOnly) {
      if (input.dispatch || (input.workflow && input.workflow !== 'quick-task')) {
        return { error: `${input.projectId} is read-only for this manager: only a plain read-only task can start there`, status: 403 };
      }
    }
    const composed = this.composed(id, input.task, input);
    if ('error' in composed) return composed;
    const { forward } = composed;
    const planFile = scope.source && this.planFileOf(id, scope.source, input.requestId);
    const task = planFile
      ? [composed.text, `Plan: \`${planFile.path}\`. Your step is \`${planFile.stepId}\`. Read the plan first.`].filter(Boolean).join('\n\n')
      : composed.text;
    if (task.length > FORWARD_TEXT_LIMIT) {
      return { error: `the task and its plan line come to ${task.length} characters; a task takes at most ${FORWARD_TEXT_LIMIT}. Shorten your part.`, status: 400 };
    }
    const workflowName = input.workflow ?? 'quick-task';
    const root = scope.source?.root;
    const workflowCatalog = root ? (await loadWorkflows(root)).workflows : [];
    const workflowDef = workflowCatalog.find((w) => w.name === workflowName);
    const workflowCompatible = (candidateRunner: RunnerId) =>
      readOnly || workflowSupportsBackend(workflowDef, candidateRunner, workflowCatalog);
    const agents = scope.manager.taskAgents?.filter((agent): agent is ManagerTaskAgent & { runner: RunnerId } => isRunnerId(agent.runner));
    const preferred = root && existsSync(root) ? (await loadConfig(root)).defaultRunner : await this.runnerOf(scope.manager);
    const matching = agents?.filter((agent) => (!input.runner || agent.runner === input.runner)
      && (input.agentProfile === undefined || agent.agentProfile === input.agentProfile));
    if (matching?.length === 0) {
      return { error: 'Choose an agent account from the manager’s selected accounts for new tasks', status: 403 };
    }
    const compatibleAgents = agents?.filter((agent) => workflowCompatible(agent.runner));
    const candidates = matching?.filter((agent) => workflowCompatible(agent.runner));
    if (matching && candidates?.length === 0) {
      const refusal = noCompatibleRunnerRefusal(workflowDef, matching.map((agent) => agent.runner), workflowCatalog);
      return { error: refusal ?? `No allowed agent supports workflow "${workflowName}"`, status: 400 };
    }
    const now = this.now();
    let choice: TaskAgentChoice | undefined;
    let fallbackOptions: AccountOption[] | undefined;
    let allowedOptions: AccountOption[] | undefined;
    /** The runner picked when every listed account has capacity: --model/--effort are refused, not dropped, there. */
    let firstRunner: string | undefined;
    // Roles on the list switch on routing (spec 2026-11-25-manager-task-routing); none keeps the original order.
    const roles = agents && routedByRoles(scope.manager) ? roleRouting(scope.manager) : undefined;
    if (compatibleAgents && candidates) {
      // The manager's settings are the default: a retried task's own account, then its own runner, then list order.
      // With roles, list order is the order (Backup rows are used top to bottom).
      const rank = (agent: ManagerTaskAgent) => (roles ? 0 : retry?.allowed && agent.runner === retry.runner && agent.agentProfile === retry.agentProfile ? 0 : agent.runner === preferred ? 1 : 2);
      const ordered = [...candidates].sort((a, b) => rank(a) - rank(b));
      const load = roles ? this.deps.accountLoad?.() : undefined;
      const allowed = await Promise.all([...compatibleAgents].sort((a, b) => rank(a) - rank(b)).map(async (agent) => {
        const option = await this.accountOption(agent.runner, agent.agentProfile, root);
        if (!roles) return option;
        const usage = fiveHourUsedPercent(option.runner, option.account, now);
        return { ...option, role: agent.role ?? 'main', load: load?.get(`${option.runner}:${option.account}`) ?? 0, ...(usage !== undefined ? { usage } : {}) };
      }));
      allowedOptions = allowed;
      const options = ordered.map((agent) => allowed.find((option) => option.runner === agent.runner && option.agentProfile === agent.agentProfile)!);
      const own = roles && retry?.allowed && input.agentProfile === undefined
        ? options.find((option) => option.runner === retry.runner && option.agentProfile === retry.agentProfile && option.role === 'main')
        : undefined;
      // A retry keeps its own Main account while it is open: its cache is warm.
      const ownOpen = own && (own.until === undefined || own.until <= now) && (roles?.maxRunning === undefined || (own.load ?? 0) < roles.maxRunning);
      choice = ownOpen ? { chosen: own, reason: `retry: its own account ${own.runner} · ${own.label}` } : chooseTaskAgent(options, {
        explicitAccount: input.agentProfile !== undefined, fromSettings: true, allowed, now,
        ...(roles ? { roles } : {}),
        ...(input.runner && candidates.length < compatibleAgents.length ? { narrowedBy: `--runner ${input.runner}` } : {}),
      });
      firstRunner = options[0]?.runner;
      const picked = choice.chosen;
      // An explicit --runner or --account keeps a usage-limit fallback on that runner, as does "same agent only".
      const sameRunner = input.runner !== undefined || input.agentProfile !== undefined || scope.manager.taskLimitSwitch === 'same-agent';
      // The whole list, the task's own account included: admission skips whichever account just ran
      // out, so a dispatched child on another listed account still falls back to this one.
      // "Wait for the reset" records an empty list: the task keeps the reset-time auto-resume.
      fallbackOptions = scope.manager.taskLimitSwitch === 'wait' ? [] : allowed.filter((option, index) => (!sameRunner || option.runner === picked.runner)
        && allowed.findIndex((other) => other.runner === option.runner && other.account === option.account) === index);
    }
    const candidateRunner = choice?.chosen.runner ?? scope.manager.taskRunner ?? input.runner ?? preferred;
    if (!isRunnerId(candidateRunner)) return { error: `unknown runner: ${candidateRunner}`, status: 400 };
    let runner = candidateRunner;
    let agentProfile = choice ? choice.chosen.agentProfile : input.agentProfile;
    if (root && preferred === 'codex' && !retry && !scope.manager.taskRunner &&
      !input.runner && !input.model && !input.effort && input.agentProfile === undefined && !agentModelsLocked(root)) {
      const models = (await loadWorkspaceConfig()).factory?.models;
      const high = models?.highReasoning;
      if (high && (!allowedOptions || allowedOptions.some((entry) => entry.runner === high.runner))) {
        const codex = allowedOptions?.filter((entry) => entry.runner === 'codex') ?? [await this.accountOption('codex', undefined, root)];
        if (codex.length) {
          const source = chooseTaskAgent(codex, { explicitAccount: false, fromSettings: !!allowedOptions, now }).chosen;
          const { profile } = await resolveProfileEnvForRoot(root, 'codex', source.account);
          const account = await ledgerAccountRef('codex', profile);
          if (accountUsageAbove(readLedger(1, now), account, now, models?.switchAbove)) {
            const workflow = (await loadWorkflows(root)).workflows.find((entry) => entry.name === (input.workflow ?? 'quick-task'));
            const steps = workflow?.steps.filter((step) => !step.command) ?? [];
            if (steps.length && steps.every((step) => !step.model && !step.runner)) {
              const highOptions = allowedOptions?.filter((entry) => entry.runner === high.runner) ?? [await this.accountOption(high.runner, undefined, root)];
              choice = chooseTaskAgent(highOptions, { explicitAccount: false, fromSettings: !!allowedOptions, now });
              choice.reason = `OpenAI account usage crossed the configured threshold; ${choice.reason}`;
              runner = choice.chosen.runner;
              agentProfile = choice.chosen.agentProfile;
              fallbackOptions = allowedOptions ? highOptions : [];
              input = { ...input, model: high.model };
              firstRunner = runner;
            }
          }
        }
      }
    }
    if (!readOnly) {
      const workflowRefusal = readOnlyWorkflowRefusal(workflowDef, runner, workflowCatalog);
      if (workflowRefusal) return { error: workflowRefusal, status: 400 };
    }
    const accountIssue = await this.accountIssue(runner, agentProfile);
    if (accountIssue) return accountIssue;
    choice ??= chooseTaskAgent([await this.accountOption(runner, agentProfile, root)], { explicitAccount: agentProfile !== undefined, fromSettings: false, now });
    // --model/--effort are checked on the runner the task really landed on. A runner the flags did not
    // pin (a limit skip off the first listed runner, a retry on another runner) drops only what fails
    // there; anywhere else a bad flag is refused with the valid choices, as before.
    const unpinned = (firstRunner !== undefined && !input.runner && firstRunner !== runner)
      || (retry?.runner !== undefined && retry.runner !== runner);
    // Default models from Settings → Agents (when not locked) and per-row pins on `taskAgents`.
    const modelsLocked = agentModelsLocked(root);
    const projectConfig = !modelsLocked && root ? await loadConfig(root).catch(() => undefined) : undefined;
    const defaultModelFor = (candidateRunner: RunnerId, candidateProfile?: string): string | undefined => {
      if (modelsLocked) return undefined;
      const row = agents?.find((agent) => agent.runner === candidateRunner && agent.agentProfile === candidateProfile);
      if (row?.model) return row.model;
      if (projectConfig?.defaultModelsAuto?.[candidateRunner]) return undefined;
      return projectConfig?.defaultModels?.[candidateRunner];
    };
    // Antigravity's effort is a model variant: --effort becomes the matching model id. Asked for
    // explicitly (--runner antigravity, an antigravity --model, the first listed agent) a missing
    // variant is refused; reached by a limit fallback it takes the closest variant, or is dropped.
    let effortNote: string | undefined;
    // The flags as typed: fallback entries on other runners carry these, not antigravity's variant.
    const requested = input;
    if (runner === 'antigravity' && input.effort) {
      const models = await this.antigravityModels();
      const viaFallback = unpinned && input.runner !== 'antigravity' && !(input.model && isAntigravityModel(input.model, models ?? []));
      if (viaFallback) {
        const mapped = closestAntigravityEffort({ effort: input.effort, model: await this.antigravityDefault(defaultModelFor(runner, agentProfile), root), models });
        effortNote = mapped.note;
        input = { ...input, ...(mapped.model ? { model: mapped.model } : {}), effort: undefined };
      } else {
        const mapped = await this.antigravityEffort(input.model, input.effort, defaultModelFor(runner, agentProfile), root, models);
        if ('error' in mapped && !retry) return mapped;
        // A retry's flags are the old run's, so one that cannot apply here is dropped, as below.
        effortNote = 'error' in mapped ? `--effort ${input.effort} dropped: ${mapped.error}` : mapped.note;
        input = { ...input, ...('error' in mapped ? {} : { model: mapped.model }), effort: undefined };
      }
      choice = { ...choice, reason: `${choice.reason}; ${effortNote}` };
    }
    let carried = input;
    if (input.model || input.effort) {
      const issue = await this.modelIssue(runner, input.model, input.effort);
      if (issue && !unpinned) return issue;
      if (issue) {
        // Dropped only when another allowed runner can use it: a flag the manager typed that no listed
        // runner accepts (a typo) is refused with the valid choices, as when nothing moved. A retry's
        // flags are the old run's, so they are only ever dropped.
        const runners = retry ? [] as RunnerId[] : [...new Set((compatibleAgents ?? []).map((agent) => agent.runner))].filter((other) => other !== runner);
        const usable = async (check: (other: RunnerId) => Promise<ManagerRefusal | undefined>) => {
          for (const other of runners) if (!(await check(other))) return true;
          return false;
        };
        const refusedHere = (model?: string, effort?: string) => this.modelIssue(runner, model, effort);
        // Refused as if nothing had moved: the valid choices of the first listed runner, not the landed one.
        const asFirst = (firstRunner ?? runner) as RunnerId;
        if (!retry && input.model && (await refusedHere(input.model)) && !(await usable((other) => this.modelIssue(other, input.model, undefined)))) {
          return (await this.modelIssue(asFirst, input.model, undefined)) ?? issue;
        }
        if (!retry && input.effort && (await refusedHere(undefined, input.effort)) && !(await usable((other) => this.modelIssue(other, undefined, input.effort)))) {
          return (await this.modelIssue(asFirst, undefined, input.effort)) ?? issue;
        }
        const model = input.model && !(await this.modelIssue(runner, input.model, undefined)) ? input.model : undefined;
        const effort = input.effort && !(await this.modelIssue(runner, model, input.effort)) ? input.effort : undefined;
        carried = { ...input, model, effort };
        const dropped = [input.model && !model && `--model ${input.model}`, input.effort && !effort && `--effort ${input.effort}`].filter(Boolean).join(' and ');
        choice = { ...choice, reason: `${choice.reason}; ${dropped} dropped: not valid on ${runner}` };
      }
    }
    const effectiveModel = carried.model ?? defaultModelFor(runner, agentProfile);
    // A fallback entry carries the requested model only where that runner accepts it, else its row/settings default.
    const modelValidOn = new Map<string, boolean>();
    const fallback: Array<{ provider: RunnerId; profileId: string; model?: string }> | undefined = fallbackOptions && [];
    for (const option of fallbackOptions ?? []) {
      if (requested.model && !modelValidOn.has(option.runner)) modelValidOn.set(option.runner, !(await this.modelIssue(option.runner, requested.model, undefined)));
      const entryModel = requested.model
        ? (modelValidOn.get(option.runner) ? requested.model : undefined)
        : defaultModelFor(option.runner, option.agentProfile);
      fallback!.push({ provider: option.runner, profileId: option.account, ...(entryModel ? { model: entryModel } : {}) });
    }
    const agentNote = `Agent chosen by manager ${scope.manager.name}: ${choice.chosen.runner} · ${choice.chosen.label} — ${choice.reason}`;
    const prefix = `/p/${encodeURIComponent(input.projectId)}`;
    // A dispatch root always gets its own worktree, which overrides a trunk-based project's in-place
    // workspace: no Commit to the base branch, no auto-land. The project's model wins over the flag.
    const dispatchIgnored = input.dispatch === true && (await this.inPlaceProject(prefix));
    const dispatch = input.dispatch === true && !dispatchIgnored;
    // Before the request: anything the run does after it starts is news to this manager.
    const followedAt = this.iso();
    if (reserve) await reserve();
    const response = await this.forward(`${prefix}/runs`, {
      method: 'POST',
      body: {
        workflow: input.workflow ?? 'quick-task',
        task,
        ...(forward && forward.images.length > 0 ? { images: forward.images } : {}),
        ...(input.artifactIds?.length ? { artifacts: input.artifactIds.map((publishedId) => ({ publishedId })) } : {}),
        ...(readOnly ? { readOnly: true, enforceReadOnly: true } : {}),
        runner,
        ...(agentProfile !== undefined ? { agentProfile } : {}),
        ...(effectiveModel ? { model: effectiveModel } : {}),
        ...(carried.effort ? { reasoningEffort: carried.effort } : {}),
        ...(dispatch ? { dispatch: {} } : {}),
        ...(input.secrets !== undefined ? { secrets: input.secrets } : {}),
        ...(input.budget !== undefined ? { budget: input.budget } : {}),
        startedByManager: { id: scope.manager.id, name: scope.manager.name, ...(input.requestId ? { requestId: input.requestId } : {}) },
        managerAgent: {
          note: agentNote.slice(0, 500),
          ...(fallback ? { fallback: fallback.slice(0, 10) } : {}),
          // The queue may move a routed task to an account that frees up; an explicit --account or
          // --runner stays, since the queue's targets span every agent on the list.
          ...(roles && input.agentProfile === undefined && input.runner === undefined ? { routed: true } : {}),
        },
      },
    });
    if (!response.ok) return ManagerEngine.refusalOf(response);
    const run = (await response.json()) as { id: string };
    this.recordFollow(id, input.projectId, run.id, followedAt, true);
    this.deps.telemetry?.track('manager_task_started', managerWorkflowLabel(input.workflow));
    if (input.title) {
      await this.forward(`${prefix}/runs/${encodeURIComponent(run.id)}`, { method: 'PATCH', body: { title: input.title } }).catch(() => undefined);
    }
    this.rememberTaskSource(id, input.projectId, run.id);
    const named = `${input.title ?? ''}\n${input.task ?? ''}`;
    this.managerActed(id, { tasks: taskSources(named).map((task) => followKey(task.projectId, task.runId)), prs: prRefs(named) }, 'you started a task on it since');
    return {
      projectId: input.projectId,
      runId: run.id,
      ...(forward ? { forwarded: forward.forwarded } : {}),
      ...(dispatchIgnored || effortNote ? { notice: [dispatchIgnored && `dispatch ignored: ${input.projectId} runs tasks in place`, effortNote].filter(Boolean).join('; ') } : {}),
      agent: {
        runner: choice.chosen.runner,
        ...(choice.chosen.agentProfile !== undefined ? { agentProfile: choice.chosen.agentProfile } : {}),
        account: choice.chosen.account,
        label: choice.chosen.label,
        reason: choice.reason,
        ...(choice.queuedUntil !== undefined ? { queuedUntil: new Date(choice.queuedUntil).toISOString() } : {}),
      },
      ...(choice.warning ? { warning: choice.warning } : {}),
    };
  }

  /** One account's usage-limit state, from the workspace holds; unknown = capacity. */
  private async accountOption(runner: RunnerId, agentProfile: string | undefined, repoRoot?: string): Promise<AccountOption> {
    const state = await this.deps.accountLimit?.(runner, agentProfile, repoRoot).catch(() => undefined);
    return {
      runner,
      ...(agentProfile !== undefined ? { agentProfile } : {}),
      account: state?.account ?? agentProfile ?? 'default',
      label: state?.label ?? agentProfile ?? 'automatic account',
      ...(state?.until !== undefined ? { until: state.until } : {}),
    };
  }

  async taskAccounts(id: string, projectId: string): Promise<ManagerAgentsResponse | ManagerRefusal> {
    const scope = await this.toolScope(id, projectId, false);
    if ('error' in scope) return scope;
    return { accounts: await this.accountStates(scope.manager, scope.source ? [scope.source] : []) };
  }

  /** The accounts new tasks may use and their limit state, for `cez-manager status`. */
  private async accountStates(manager: Manager, sources: ManagerProjectSource[]): Promise<ManagerAccountState[]> {
    const root = sources.find((source) => source.available)?.root;
    const agents = manager.taskAgents?.filter((agent): agent is ManagerTaskAgent & { runner: RunnerId } => isRunnerId(agent.runner))
      ?? [{ runner: manager.taskRunner && isRunnerId(manager.taskRunner) ? manager.taskRunner : await this.runnerOf(manager) }];
    const now = this.now();
    const rows = await Promise.all(agents.map(async (agent) => {
      if (await this.accountIssue(agent.runner, agent.agentProfile)) return undefined;
      const option = await this.accountOption(agent.runner, agent.agentProfile, root);
      return {
        runner: option.runner,
        ...(option.agentProfile !== undefined ? { agentProfile: option.agentProfile } : {}),
        account: option.account,
        label: option.label,
        ...(option.until !== undefined && option.until > now ? { outOfLimitsUntil: new Date(option.until).toISOString() } : {}),
      };
    }));
    return rows.filter((row) => row !== undefined);
  }

  /** A live task takes the message; a finished one is continued with it. */
  async taskMessage(id: string, input: ManagerTaskMessageInput): Promise<ManagerTaskMessageResponse | ManagerRefusal> {
    const scope = await this.toolScope(id, input.projectId, true);
    if ('error' in scope) return scope;
    // A write task told what to do next would be write access by proxy; so would an Ask task,
    // whose read-only tools some backends ignore.
    if (managerAccessOf(scope.manager, input.projectId) === 'read' && !scope.source?.runs().find((run) => run.id === input.runId)?.enforceReadOnly) {
      return { error: `${input.projectId} is read-only for this manager: it can only message read-only tasks`, status: 403 };
    }
    const composed = this.composed(id, input.text, input);
    if ('error' in composed) return composed;
    const { forward } = composed;
    let text = composed.text;
    let skillNotice: string | undefined;
    if (input.skill) {
      const run = scope.source?.runs().find((candidate) => candidate.id === input.runId);
      if (!run) return { error: 'task not found', status: 404 };
      const checkout = run.worktreePath ?? (run.worktree === false ? scope.source?.root : undefined);
      if (!checkout || !existsSync(checkout)) return { error: 'the task checkout is unavailable; wait for it to be prepared or restore it', status: 409 };
      const catalog = await discoverSteeringSkills(scope.source!.root, checkout, input.skill);
      const skill = catalog.find((entry) => entry.name === input.skill && !entry.kind && !entry.missingShared);
      if (!skill) return { error: `skill "${input.skill}" is unavailable in the task checkout; update that checkout or choose another skill`, status: 400 };
      const revision = skill.team?.commit ?? createHash('sha256').update(skill.body).digest('hex');
      skillNotice = `Selected skill ${skill.name} (${skill.source}, ${revision})`;
      text = `/${skill.name} ${text}\n\n${skillNotice}`;
    }
    const steeringId = randomUUID();
    const body = { text, idempotencyKey: steeringId, ...(forward && forward.images.length > 0 ? { images: forward.images } : {}) };
    this.rememberTaskSource(id, input.projectId, input.runId);
    // Recorded only once the task took the message: a refusal changed nothing to report.
    const sent = () => {
      this.managerActed(id, { tasks: [followKey(input.projectId, input.runId)] }, 'you messaged that task since');
      return { ok: true as const, ...(forward ? { forwarded: forward.forwarded } : {}), ...(skillNotice ? { notice: skillNotice } : {}) };
    };
    const path = `/p/${encodeURIComponent(input.projectId)}/runs/${encodeURIComponent(input.runId)}`;
    if (input.model || input.effort || input.freshContext) {
      // A live session cannot change engine or drop its conversation mid-turn: only a Continue can.
      const run = scope.source?.runs().find((candidate) => candidate.id === input.runId);
      if (!run) return { error: 'task not found', status: 404 };
      // An idle park has no live session, so a Continue may change its engine like a finished task's.
      if (LIVE_STATUSES.has(run.status) && !isIdleParked(run)) {
        const flags = [input.model || input.effort ? '--model and --effort' : '', input.freshContext ? '--fresh' : ''].filter(Boolean).join(' and ');
        return { error: `task ${input.runId} is ${run.status}: ${flags} apply only when continuing a finished task. Send the message without them, or wait for it to finish`, status: 409 };
      }
      let { model, effort } = input;
      let notice: string | undefined;
      if (effort && run.runner === 'antigravity') {
        const mapped = await this.antigravityEffort(model, effort, model ? undefined : run.model, scope.source?.root);
        if ('error' in mapped) return mapped;
        ({ model, note: notice } = mapped);
        effort = undefined;
      }
      const issue = model || effort ? await this.modelIssue(run.runner ?? 'claude', model, effort) : undefined;
      if (issue) return issue;
      const continued = await this.forward(`${path}/continue`, {
        method: 'POST',
        managerId: id,
        body: {
          ...body,
          ...(model ? { model } : {}),
          ...(effort ? { reasoningEffort: effort } : {}),
          ...(input.freshContext ? { freshContext: true } : {}),
        },
      });
      return continued.ok ? { ...sent(), steeringId, ...(notice ? { notice: [skillNotice, notice].filter(Boolean).join('\n') } : {}) } : ManagerEngine.refusalOf(continued);
    }
    const liveMessage = () => this.forward(`${path}/messages`, { method: 'POST', body, managerId: id });
    const delivered = await liveMessage().catch(liveMessage);
    if (delivered.ok) return { ...sent(), steeringId };
    if (delivered.status !== 409) return ManagerEngine.refusalOf(delivered);
    const continued = await this.forward(`${path}/continue`, { method: 'POST', body, managerId: id });
    return continued.ok ? { ...sent(), steeringId } : ManagerEngine.refusalOf(continued);
  }

  async answerTask(id: string, input: ManagerTaskAnswerInput): Promise<QuestionResult | ManagerRefusal> {
    const scope = await this.toolScope(id, input.projectId, true);
    if ('error' in scope) return scope;
    if (scope.manager.inactive || !scope.manager.autonomous || managerAccessOf(scope.manager, input.projectId) !== 'write') {
      return { error: 'answering a task requires an active autonomous manager with project write access', status: 403 };
    }
    if (!this.deps.answerTaskQuestion) return { error: 'task questions are unavailable', status: 409 };
    return this.deps.answerTaskQuestion(
      questionKey({ kind: 'task', projectId: input.projectId, runId: input.runId, requestId: input.requestId }),
      input.text,
      { manager: { id, name: scope.manager.name, ...(input.reason ? { reason: input.reason } : {}) } },
    );
  }

  /** `--effort` on antigravity as the model variant that carries it (core/antigravity-effort.ts); a 400 naming the valid ones. */
  private async antigravityEffort(model: string | undefined, effort: string, defaultModel: string | undefined, root: string | undefined, models?: string[]): Promise<{ model: string; note: string } | ManagerRefusal> {
    models ??= await this.antigravityModels();
    const resolved = resolveAntigravityEffort({ effort, model, defaultModel: model ? undefined : await this.antigravityDefault(defaultModel, root), models });
    return 'error' in resolved ? { error: resolved.error, status: 400 } : resolved;
  }

  private async antigravityModels(): Promise<string[] | undefined> {
    const response = await this.forward(`/models?${new URLSearchParams({ runner: 'antigravity' })}`).catch(() => undefined);
    const catalog = response?.ok ? (await response.json().catch(() => undefined)) as TaskModelCatalog | undefined : undefined;
    return catalog?.models.map((entry) => entry.id);
  }

  /** With no Settings default, the family is the one agy itself would run. */
  private async antigravityDefault(defaultModel: string | undefined, root: string | undefined): Promise<string | undefined> {
    return defaultModel ?? (root ? (await readAgentModelSettings('antigravity', root).catch(() => undefined))?.model : undefined);
  }

  /** `--model`/`--effort` against the runner and the host's model catalog; a 400 naming the valid ones. */
  private async modelIssue(runner: string, model: string | undefined, effort: string | undefined): Promise<ManagerRefusal | undefined> {
    if (modelAlias(model)) return undefined;
    if (!isRunnerId(runner)) return undefined;
    let catalog: TaskModelCatalog | undefined;
    if ((MODEL_DISCOVERY_RUNNERS as readonly string[]).includes(runner)) {
      const response = await this.forward(`/models?${new URLSearchParams({ runner })}`).catch(() => undefined);
      if (response?.ok) catalog = (await response.json().catch(() => undefined)) as TaskModelCatalog | undefined;
    }
    const issue = taskModelIssue({ runner, model, effort, catalog });
    return issue ? { error: issue, status: 400 } : undefined;
  }

  async finishTask(id: string, input: ManagerFinishTaskInput): Promise<{ finished: true } | ManagerRefusal> {
    const scope = await this.toolScope(id, input.projectId, true);
    if ('error' in scope) return scope;
    if (scope.manager.inactive || !scope.manager.autonomous || managerAccessOf(scope.manager, input.projectId) !== 'write') {
      return { error: 'closing a task requires an active autonomous manager with project write access', status: 403 };
    }
    const run = scope.source?.runs().find((candidate) => candidate.id === input.runId);
    if (!run) return { error: 'task not found', status: 404 };
    if (run.archived || (run.status !== 'review' && run.startedByManager?.id !== id)) {
      return { error: 'this manager can accept an active review or close an idle task it started', status: 403 };
    }
    const path = `/p/${encodeURIComponent(input.projectId)}/runs/${encodeURIComponent(input.runId)}/finish`;
    const response = await this.forward(path, { method: 'POST', managerId: id });
    return response.ok ? { finished: true } : ManagerEngine.refusalOf(response);
  }

  /**
   * Stops a task and every task it dispatched through the cockpit's own cancel route. By default
   * only a task this manager started; `cancelAnyTask` widens that to its write projects.
   */
  async cancelTask(id: string, input: ManagerCancelTaskInput): Promise<ManagerCancelTaskResponse | ManagerRefusal> {
    const scope = await this.toolScope(id, input.projectId, true);
    if ('error' in scope) return scope;
    const { manager, source } = scope;
    if (managerAccessOf(manager, input.projectId) === 'read') {
      return { error: `${input.projectId} is read-only for this manager: it cannot cancel tasks there`, status: 403 };
    }
    const runs = source?.runs() ?? [];
    const run = findRun(runs, input.runId);
    if (!run) return { error: 'task not found', status: 404 };
    if (run.startedByManager?.id !== manager.id && manager.cancelAnyTask !== true) {
      return {
        error: `Your current settings allow you to cancel tasks you started. Task ${input.runId} requires "Cancel or switch any task".`,
        status: 403,
      };
    }
    const liveDescendants = descendantsOf(runs, run.id).filter((child) => LIVE_STATUSES.has(child.status)).map((child) => child.id);
    const response = await this.forward(`/p/${encodeURIComponent(input.projectId)}/runs/${encodeURIComponent(run.id)}/cancel`, {
      method: 'POST',
      body: { ...(input.reason ? { reason: input.reason } : {}), cancelledBy: manager.name },
    });
    if (!response.ok) return ManagerEngine.refusalOf(response);
    const { cancelled } = (await response.json()) as { cancelled: boolean };
    this.managerActed(id, { tasks: [followKey(input.projectId, run.id)] }, 'you cancelled that task since');
    const after = new Map((source?.runs() ?? []).map((candidate) => [candidate.id, candidate.status]));
    return {
      runId: run.id,
      cancelled,
      status: after.get(run.id) ?? run.status,
      children: liveDescendants.filter((childId) => after.get(childId) === 'cancelled'),
    };
  }

  /** Infrastructure findings go first to the autonomous manager responsible for the work. */
  reportInfrastructureCause(entry: QueuedCause, startedByManager?: string): void {
    if (this.disposed) return;
    const connected = this.deps.store.list().filter((manager) => connectedTo(manager, entry.projectId));
    const manager = connected.find(({ id }) => id === startedByManager)
      ?? connected.find(({ projects }) => projects !== 'all') ?? connected[0];
    if (!manager) return;
    const messageId = `factory-infra:${entry.id}`;
    if (this.deps.store.message(manager.id, messageId)) return;
    const guidance = firstLine(entry.cause.fix, REPORT_REASON_LIMIT);
    const delegated = !manager.inactive && manager.autonomous === true && managerAccessOf(manager, entry.projectId) === 'write';
    const text = `[[task:${entry.projectId}/${entry.runId}]]\n\n${delegated
      ? 'Scoring flagged an infrastructure issue. Investigate it and resolve it within your project scope.'
      : "Scoring found an infrastructure issue that needs the owner's attention."}${guidance ? `\n\n${guidance}` : ''}`;
    this.postDirect(manager.id, {
      messageId, turn: 'watch',
      text,
      ...(delegated ? {} : { headline: 'Infrastructure issue from task scoring' }),
      fields: {},
      attentionKeys: [],
    });
    if (!delegated) return;
    if (manager.followUp === false) {
      this.addNote(manager.id, text);
      return;
    }
    this.deps.store.updateState(manager.id, (state) => ({
      ...state,
      followups: [...state.followups, { ledger: messageId, line: text }],
    }));
    this.scheduleFollowup(manager.id);
  }

  reportHarnessRelease(projectId: string, report: HarnessReleaseReport): boolean {
    if (this.disposed) return false;
    const manager = this.deps.store.list().find((entry) => mainProjectId(entry) === projectId);
    if (!manager) return false;
    const messageId = `factory-release:${report.id}`;
    if (this.deps.store.message(manager.id, messageId)) return true;
    const current = report.version ?? report.commit.slice(0, 7);
    const headline = `Harness release ${report.result.replaceAll('-', ' ')}`;
    const text = [
      `${headline} for ${current}${report.previous ? ` (previous ${report.previous})` : ''}.`,
      ...(report.benchmark ? [
        `Benchmark ${report.benchmark.passRate}%, baseline ${report.benchmark.baseline}%, tolerance ${report.benchmark.tolerance} points.`,
      ] : []),
      ...report.changes.map((change) => `- ${change}`),
    ].join('\n');
    this.postDirect(manager.id, { messageId, turn: 'watch', text, headline, fields: {}, attentionKeys: [] });
    if (!this.keepsFollowups(manager)) {
      this.addNote(manager.id, `${headline}. Cezar posted the report in this chat.`);
      return true;
    }
    this.deps.store.updateState(manager.id, (state) => ({
      ...state,
      followups: [...state.followups, { ledger: messageId, line: text.slice(0, FOLLOWUP_EXCERPT_LIMIT) }],
    }));
    this.scheduleFollowup(manager.id);
    return true;
  }

  async publishedArtifacts(id: string, projectId: string): Promise<{ artifacts: unknown[] } | ManagerRefusal> {
    const scope = await this.toolScope(id, projectId, false);
    if ('error' in scope) return scope;
    const response = await this.forward(`/p/${encodeURIComponent(projectId)}/published-artifacts`);
    if (!response.ok) return ManagerEngine.refusalOf(response);
    return { artifacts: (await response.json()) as unknown[] };
  }

  async scores(id: string, input: ManagerScoresQuery): Promise<ScoresResponse | ManagerRefusal> {
    const scope = await this.toolScope(id, input.projectId, false);
    if ('error' in scope) return scope;
    const query = new URLSearchParams({ groupBy: input.groupBy });
    if (input.since) query.set('since', input.since);
    const response = await this.forward(`/p/${encodeURIComponent(input.projectId)}/scores?${query}`);
    return response.ok ? (await response.json()) as ScoresResponse : ManagerEngine.refusalOf(response);
  }

  async improve(id: string, projectId: string): Promise<AutomationRunResponse | ManagerRefusal> {
    const scope = await this.toolScope(id, projectId, true);
    if ('error' in scope) return scope;
    if (managerAccessOf(scope.manager, projectId) === 'read') return { error: 'This project is read-only for this manager.', status: 403 };
    const response = await this.forward('/p/' + encodeURIComponent(projectId) + '/automations/' +
      FACTORY_IMPROVEMENT_AUTOMATION_ID + '/run?fromManager=1', { method: 'POST' });
    return response.ok ? automationRunResponseSchema.parse(await response.json()) : ManagerEngine.refusalOf(response);
  }

  async raiseTaskBudget(id: string, input: ManagerTaskBudgetInput): Promise<RunBudgetResponse | ManagerRefusal> {
    const scope = await this.toolScope(id, input.projectId, true);
    if ('error' in scope) return scope;
    if (managerAccessOf(scope.manager, input.projectId) === 'read') {
      return { error: 'This project is read-only for this manager.', status: 403 };
    }
    const run = findRun(scope.source?.runs() ?? [], input.runId);
    if (!run) return { error: 'task not found', status: 404 };
    if (run.startedByManager?.id !== id) {
      return { error: 'Only the manager that started this task can raise its budget.', status: 403 };
    }
    const response = await this.forward(`/p/${encodeURIComponent(input.projectId)}/runs/${encodeURIComponent(run.id)}/budget`, {
      method: 'PATCH', body: input.budget,
    });
    if (!response.ok) return ManagerEngine.refusalOf(response);
    return (await response.json()) as RunBudgetResponse;
  }

  async switchTask(id: string, input: ManagerSwitchTaskInput): Promise<ManagerCreateTaskResponse | ManagerRefusal> {
    const scope = await this.toolScope(id, input.projectId, true);
    if ('error' in scope) return scope;
    const run = findRun(scope.source?.runs() ?? [], input.runId);
    if (!scope.source || !run) return { error: 'task not found', status: 404 };
    return this.changeTaskAgent(scope.manager, scope.source.root, run, input);
  }

  private async changeTaskAgent(manager: Manager, repoRoot: string, run: RunRecord, input: ManagerSwitchTaskInput): Promise<ManagerCreateTaskResponse | ManagerRefusal> {
    const { projectId } = input;
    if (managerAccessOf(manager, projectId) === 'read') {
      return { error: `${projectId} is read-only for this manager: it cannot switch task agents there`, status: 403 };
    }
    if (run.startedByManager?.id !== manager.id && manager.cancelAnyTask !== true) {
      return { error: `Your current settings allow you to switch agents on tasks you started. Task ${run.id} requires "Cancel or switch any task".`, status: 403 };
    }
    const current = taskAgentSelection(run, run.runner ?? (await loadConfig(repoRoot)).defaultRunner);
    const runner = input.runner ?? current.runner;
    if (!isRunnerId(runner)) return { error: `unknown runner: ${runner}`, status: 400 };
    const currentAccount = runner === current.runner ? current.agentProfile : undefined;
    const candidates = manager.taskAgents?.filter((agent) => agent.runner === runner);
    // An account-less entry allows the project's resolved account, just as in fallback admission.
    const automatic = candidates?.some((agent) => agent.agentProfile === undefined)
      ? (await this.accountOption(runner, undefined, repoRoot)).account
      : undefined;
    const allowed = candidates?.map((agent) => agent.agentProfile ?? automatic ?? DEFAULT_AGENT_ACCOUNT_ID);
    const preferredAccount = runner === current.runner ? currentAccount ?? automatic : undefined;
    const agentProfile = input.agentProfile ?? (allowed
      ? allowed.find((account) => account === preferredAccount) ?? allowed[0]
      : currentAccount);
    if ((allowed && (agentProfile === undefined || !allowed.includes(agentProfile)))
      || (!allowed && manager.taskRunner && manager.taskRunner !== runner)) {
      return { error: 'Choose an agent account from the manager’s selected accounts for new tasks', status: 403 };
    }
    const accountIssue = await this.accountIssue(runner, agentProfile);
    if (accountIssue) return accountIssue;
    // Send only explicit pins. The workflow resolves inherited pins independently for each step.
    let { model, effort } = input;
    let effortNote: string | undefined;
    if (effort && runner === 'antigravity') {
      // The family is the task's own model when it stays on antigravity.
      const mapped = await this.antigravityEffort(model, effort, model || run.runner !== 'antigravity' ? undefined : run.model, repoRoot);
      if ('error' in mapped) return mapped;
      ({ model, note: effortNote } = mapped);
      effort = undefined;
    }
    const issue = model || effort ? await this.modelIssue(runner, model, effort) : undefined;
    if (issue) return issue;
    const response = await this.forward(`/p/${encodeURIComponent(projectId)}/runs/${encodeURIComponent(run.id)}/switch-agent`, {
      method: 'POST',
      body: {
        runner, agentProfile, model,
        reasoningEffort: effort,
        changedBy: manager.name,
      },
    });
    if (!response.ok) return ManagerEngine.refusalOf(response);
    const { summary } = (await response.json()) as SwitchRunAgentResponse;
    this.rememberTaskSource(manager.id, projectId, run.id);
    this.managerActed(manager.id, { tasks: [followKey(projectId, run.id)] }, 'you switched that task’s agent since');
    return { projectId, runId: run.id, notice: effortNote ? `${summary} (${effortNote})` : summary };
  }

  /** With agent flags, reopen the same failed task. A plain retry repeats the workflow from scratch. */
  async retryTask(id: string, input: ManagerRetryTaskInput): Promise<ManagerCreateTaskResponse | ManagerRefusal> {
    const scope = await this.toolScope(id, input.projectId, true);
    if ('error' in scope) return scope;
    const run = findRun(scope.source?.runs() ?? [], input.runId);
    if (!scope.source || !run) return { error: 'task not found', status: 404 };
    if (run.status !== 'failed' && run.status !== 'cancelled') {
      return { error: `task ${input.runId} is ${run.status}: only a failed or cancelled task can be retried. Use \`task say\` to continue it`, status: 409 };
    }
    if (input.runner || input.agentProfile || input.model || input.effort) {
      return this.changeTaskAgent(scope.manager, scope.source.root, run, input);
    }
    if (run.workflow === '(planned)') return { error: 'an inline plan cannot be retried: start a new task with its objective instead', status: 409 };
    const effort = run.reasoningEffort && (['low', 'medium', 'high', 'max'] as const).find((level) => level === run.reasoningEffort);
    const allowed = scope.manager.taskAgents
      ? scope.manager.taskAgents.some((agent) => agent.runner === run.runner && agent.agentProfile === run.agentProfile)
      : !scope.manager.taskRunner || scope.manager.taskRunner === run.runner;
    // With an allowed-accounts list the retry takes the manager's default (limit-aware), its old account first.
    const pinned = allowed && !scope.manager.taskAgents;
    const created = await this.createTask(id, {
      projectId: input.projectId,
      task: run.task,
      // The task text was checked when it first started; a placeholder there is the user's own.
      allowPlaceholder: true,
      workflow: run.workflow,
      ...(run.titleOrigin === 'user' ? { title: run.title } : {}),
      ...(pinned && run.runner ? { runner: run.runner } : {}),
      ...(pinned && run.agentProfile ? { agentProfile: run.agentProfile } : {}),
      ...(run.model ? { model: run.model } : {}),
      ...(effort ? { effort } : {}),
      ...(run.secretNames !== undefined ? { secrets: run.secretNames } : {}),
      ...(run.budget !== undefined ? { budget: run.budget } : {}),
    }, { runner: run.runner, agentProfile: run.agentProfile, allowed });
    if (!('error' in created)) this.managerActed(id, { tasks: [followKey(input.projectId, run.id)] }, 'you retried that task since');
    return created;
  }

  private async checkScopeAction(id: string, action: ProjectScopeAction): Promise<ManagerRefusal | { manager: Manager; projects: string[] }> {
    if (action.type === 'attach-project') {
      const listing = await this.projectListing(id, true);
      if ('error' in listing) return listing;
      if (!listing.projects.some((project) => project.id === action.projectId)) {
        return { error: 'registered project not found', status: 404 };
      }
    }
    const manager = this.deps.store.get(id);
    if (!manager) return { error: 'manager not found', status: 404 };
    if (manager.projects === 'all') return { error: 'Change the all-projects scope in manager settings first.', status: 409 };
    const connected = manager.projects.includes(action.projectId);
    if (action.type === 'attach-project') {
      if (connected) return { error: 'Project is already attached. Change its access in manager settings.', status: 409 };
      return { manager, projects: [...manager.projects, action.projectId] };
    }
    if (!connected) return { error: 'Project is not attached.', status: 409 };
    if (manager.projects.length === 1) return { error: 'A manager must keep at least one project.', status: 409 };
    const projects = manager.projects.filter((project) => project !== action.projectId);
    return await this.mainProjectRefusal(manager, projects) ?? { manager, projects };
  }

  /** Spec 2026-12-08-terminal-only-managers rules 7 and 8: the main project stays until another is chosen, and is never shared. */
  private async mainProjectRefusal(manager: Manager, projects: Manager['projects']): Promise<ManagerRefusal | undefined> {
    if (projects === 'all') return;
    const currentMain = mainProjectId(manager);
    // A one-project manager swapping its only project chooses a new main, as before
    // ('a project disconnected after the proposal cannot be merged' relies on it).
    if (currentMain !== undefined && manager.projects.length > 1 && !projects.includes(currentMain)) {
      return { error: `${await this.projectLabel(currentMain)} is this manager's main project. Choose another main project first.`, status: 409 };
    }
    return projects[0] === currentMain ? undefined : this.homeConflictRefusal(manager.id, projects);
  }

  /** Spec 2026-12-08-terminal-only-managers rule 8: no two active managers share a main project. */
  private async homeConflictRefusal(managerId: string, projects: Manager['projects']): Promise<ManagerRefusal | undefined> {
    const conflict = this.homeConflictOf(managerId, projects);
    if (conflict) return { error: homeConflictError(await this.projectLabel(conflict.mainId), conflict.other.name), status: 409 };
  }

  private homeConflictOf(managerId: string, projects: Manager['projects']): { mainId: string; other: Manager } | undefined {
    const mainId = projects === 'all' ? undefined : projects[0];
    const other = mainId === undefined ? undefined : homeConflict(managerId, mainId, this.deps.store.list());
    return other && mainId ? { mainId, other } : undefined;
  }

  private async projectLabel(projectId: string): Promise<string> {
    return (await this.deps.projects().catch(() => [])).find((source) => source.id === projectId)?.name || projectId;
  }

  /** Checked against the forge now, so a card never offers a merge that was already impossible. */
  private async stampAction(id: string, action: ManagerActionRequest): Promise<ManagerActionRequest | ManagerRefusal> {
    if (action.type === 'add-project') {
      const target = checkoutRef(action.target)?.cloneUrl
        ?? (isAbsolutePath(action.target) || /^~[/\\]/.test(action.target) ? action.target : undefined);
      if (!target || /[\p{Cc}]/u.test(target)) {
        return { error: 'Give an absolute folder path or a GitHub or Azure Repos URL.', status: 400 };
      }
      return { ...action, target };
    }
    if (isProjectScopeAction(action)) {
      const checked = await this.checkScopeAction(id, action);
      return 'error' in checked ? checked : action;
    }
    if (action.type === 'add-job') return action;
    // Claude's server name, never the agent's: the card is what the user decides on.
    if (action.type === 'connector-call') return { ...action, connectorName: connectorDisplayName(action.connector, this.deps.store.state(id).connectors).slice(0, 200) };
    const prefix = `/p/${encodeURIComponent(action.projectId)}`;
    if (action.type === 'remove-artifact') {
      const response = await this.forward(`${prefix}/published-artifacts`);
      if (!response.ok) return ManagerEngine.refusalOf(response);
      const entries = (await response.json()) as Array<{ id: string; label: string }>;
      const entry = entries.find(({ id }) => id === action.artifactId);
      if (!entry) return { error: 'published artifact not found', status: 404 };
      return { ...action, label: entry.label };
    }
    if (action.type === 'merge-pr') {
      // A reviewed head is compared with the live forge, never a cached read (factory D6, v5.39).
      const response = await this.forward(`${prefix}/github/prs/${action.number}/merge-state${action.headSha !== undefined ? '?refresh=1' : ''}`);
      if (!response.ok) return ManagerEngine.refusalOf(response);
      const body = (await response.json()) as { available: boolean; reason?: string; mergeState?: { title: string; state: string; headSha: string } };
      if (!body.available || !body.mergeState) return { error: body.reason ?? 'GitHub merge is unavailable', status: 409 };
      if (body.mergeState.state !== 'open') return { error: `#${action.number} is already ${body.mergeState.state}`, status: 409 };
      // A supplied head is the reviewed one: a precondition, never restamped (factory D6, v5.39).
      if (action.headSha !== undefined) {
        if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(action.headSha)) return { error: '--head must be the full commit SHA that was reviewed', status: 400 };
        if (action.headSha.toLowerCase() !== body.mergeState.headSha.toLowerCase()) {
          return { error: `#${action.number}'s head moved: reviewed ${action.headSha.slice(0, 12)}, now ${body.mergeState.headSha.slice(0, 12)}. Review the new head first.`, status: 409 };
        }
      }
      // The forge's title, never the agent's: the card is what the user decides on.
      return { ...action, title: body.mergeState.title.slice(0, 1000), headSha: body.mergeState.headSha };
    }
    const response = await this.forward(`${prefix}/automations/${encodeURIComponent(action.automationId)}`);
    if (!response.ok) return ManagerEngine.refusalOf(response);
    const { automation } = (await response.json()) as { automation?: AutomationDefinition };
    if (!automation) return { error: 'automation not found', status: 404 };
    if (automation.enabled) return { error: 'that automation is already enabled', status: 409 };
    const { id: _id, revision: _revision, enabled: _enabled, createdAt: _createdAt, updatedAt: _updatedAt, ...definition } = automation;
    return { ...action, name: automation.name.slice(0, 1000), revision: automation.revision, summary: clipSummary(JSON.stringify(definition)) };
  }

  async propose(id: string, input: ManagerProposeActionInput): Promise<{ actionId: string; status: ManagerActionStatus; replaced?: string[]; alsoWaitingIn?: string[]; result?: string } | ManagerRefusal> {
    const scope = await this.toolScope(id, actionProject(input.action), true);
    if ('error' in scope) return scope;
    const refused = accessRefusal(scope.manager, input.action);
    if (refused) return { error: refused, status: 403 };
    if (input.action.type === 'connector-call') {
      if (managerConnectorToolMode(scope.manager.connectors?.[input.action.connector], input.action.tool) === 'allow') {
        return { error: `${connectorToolName(input.action.connector, input.action.tool)} is granted without asking: call it directly instead of proposing it`, status: 400 };
      }
      if ((await this.runnerOf(scope.manager)) !== 'claude') return { error: CONNECTORS_CLAUDE_ONLY, status: 409 };
    }
    const action = await this.stampAction(id, input.action);
    if ('error' in action) return action;
    const stillAutonomous = () => this.deps.store.get(id)?.autonomous === true;
    if (stillAutonomous() && input.action.type === 'merge-pr' && !input.action.headSha) {
      return { error: 'No reviewed head SHA was passed. Retry with --head <full sha> of the reviewed head.', status: 409 };
    }
    // From here to `publish` nothing awaits, so two racing proposals see each other's card.
    const same = (other: ManagerActionRequest) => actionKey(other) === actionKey(action) && sameMethod(other, action);
    const pending = this.deps.store.messages(id).find((message) => message.kind === 'action' && message.status === 'pending' && same(message.action));
    const running = this.deps.store.messages(id).find((message) =>
      message.kind === 'action' && message.status === 'running' && same(message.action));
    if (running) return { actionId: running.id, status: 'running' };
    if (pending?.kind === 'action') {
      if (stillAutonomous()) return this.runAutonomous(id, pending.id, []);
      return { actionId: pending.id, status: 'pending' };
    }
    // One waiting card per PR or automation: a new head, method or revision replaces the older card.
    const replaced: string[] = [];
    for (const older of this.deps.store.messages(id)) {
      if (older.kind !== 'action' || older.status !== 'pending' || cardSubject(older.action) === undefined || cardSubject(older.action) !== cardSubject(action)) continue;
      this.settleAction(id, older, 'dismissed', replacedBy(action));
      replaced.push(older.id);
    }
    const alsoWaitingIn = this.alsoWaitingIn(id, action);
    const message: ManagerMessage = {
      id: randomUUID(),
      seq: this.deps.store.nextSeq(id),
      at: this.iso(),
      kind: 'action',
      sourceTasks: this.actionSources(action, input.reason ?? '', scope.source?.runs() ?? []),
      action,
      ...(input.reason ? { reason: input.reason } : {}),
      status: 'pending',
    };
    this.publish(id, message, true);
    if (action.type === 'merge-pr') this.managerActed(id, { prs: [{ projectId: action.projectId, number: action.number }] }, `you proposed merging #${action.number} since`);
    this.deps.telemetry?.track('manager_action_proposed', managerActionLabel(action));
    this.emitChange(id);
    if (stillAutonomous()) return this.runAutonomous(id, message.id, replaced);
    // An approval always waits on the user, so it never needs the agent's judgement.
    this.alert(id, message, `Needs your approval: ${describeAction(action)}`, 'approval');
    return { actionId: message.id, status: 'pending', ...(replaced.length ? { replaced } : {}), ...(alsoWaitingIn.length ? { alsoWaitingIn } : {}) };
  }

  /** Autonomous: the card is the record, not a question — it runs now, as an approval would. */
  private async runAutonomous(id: string, actionId: string, replaced: string[]): Promise<{ actionId: string; status: ManagerActionStatus; replaced?: string[]; result?: string }> {
    const decided = await this.decide(id, actionId, 'approve', {}, false, true);
    const settled = this.deps.store.message(id, actionId);
    const status = settled?.kind === 'action' ? settled.status : 'failed';
    const result = settled?.kind === 'action' ? settled.result : 'error' in decided ? decided.error : undefined;
    return { actionId, status, ...(result ? { result } : {}), ...(replaced.length ? { replaced } : {}) };
  }

  /**
   * A card's Source task, never the turn's context (a task read or followed earlier names an
   * unrelated card): a merge card takes the task that opened or declared its PR, plus any task the
   * reason names that carries the same PR; other cards only what their reason names.
   */
  private actionSources(action: ManagerActionRequest, reason: string, runs: RunRecord[]): ManagerTaskSource[] {
    const named = taskSources(reason);
    if (action.type !== 'merge-pr') return named;
    const tied = runs
      .map((run) => ({ run, tie: prTie(run, action.number) }))
      .filter((entry): entry is { run: RunRecord; tie: 0 | 1 | 2 } => entry.tie !== undefined);
    const owner = tied
      .filter((entry) => entry.tie < 2)
      .sort((a, b) => a.tie - b.tie || Number(Boolean(a.run.archived)) - Number(Boolean(b.run.archived)) || (a.run.createdAt < b.run.createdAt ? 1 : a.run.createdAt > b.run.createdAt ? -1 : 0))[0]?.run;
    const sources = owner ? [{ projectId: action.projectId, runId: owner.id }] : [];
    for (const source of named) {
      if (source.projectId !== action.projectId || sources.some((entry) => entry.runId === source.runId)) continue;
      if (tied.some((entry) => entry.run.id === source.runId)) sources.push(source);
    }
    return sources;
  }

  /** Other managers' chats with a card waiting on the same PR or automation: allowed, but said. */
  private alsoWaitingIn(id: string, action: ManagerActionRequest): string[] {
    const subject = cardSubject(action);
    if (subject === undefined) return [];
    return this.deps.store.list()
      .filter((manager) => manager.id !== id && this.deps.store.messages(manager.id).some((message) => message.kind === 'action' && message.status === 'pending' && cardSubject(message.action) === subject))
      .map((manager) => manager.name);
  }

  /** Cards stored before one-per-PR (or written by two cockpits at once): the newest stays waiting. */
  private collapseDuplicateCards(id: string): void {
    const newest = new Map<string, Extract<ManagerMessage, { kind: 'action' }>>();
    const cards = this.deps.store.messages(id).filter((message): message is Extract<ManagerMessage, { kind: 'action' }> => message.kind === 'action' && message.status === 'pending');
    for (const card of cards) {
      const subject = cardSubject(card.action);
      if (subject === undefined) continue;
      const kept = newest.get(subject);
      if (!kept || card.seq > kept.seq) newest.set(subject, card);
    }
    for (const card of cards) {
      const subject = cardSubject(card.action);
      const kept = subject === undefined ? undefined : newest.get(subject);
      if (kept && kept.id !== card.id) this.settleAction(id, card, 'dismissed', replacedBy(kept.action));
    }
  }

  /** Apply a decision from the cockpit or the autonomous action path. */
  async decide(
    id: string,
    actionId: string,
    decision: 'approve' | 'reject' | 'dismiss',
    ctx: ManagerTelemetryContext = {},
    onlyIfStale = false,
    autonomous = false,
  ): Promise<{ ok: true } | ManagerRefusal> {
    const manager = this.deps.store.get(id);
    if (!manager) return { error: 'manager not found', status: 404 };
    let message = this.deps.store.message(id, actionId);
    if (message?.kind !== 'action') return { error: 'action not found', status: 404 };
    if (message.status !== 'pending') return { error: `this action is already ${message.status}`, status: 409 };
    if (decision === 'dismiss') {
      const stale = message.action.type === 'merge-pr'
        ? await this.closedPr(message.action)
        : message.action.type === 'enable-automation' ? await this.outdatedEnable(message.action) : undefined;
      if (onlyIfStale && !stale) return { error: 'this proposal is still current', status: 409 };
      // Re-read after the forge call: another tab may have decided meanwhile.
      const current = this.deps.store.message(id, actionId);
      // That read itself may have closed the card (`pullRequestClosed`): the dismissal asked for is done.
      if (stale && current?.kind === 'action' && current.status === 'dismissed') return { ok: true as const };
      if (current?.kind !== 'action' || current.status !== 'pending') return { error: 'this action was already decided', status: 409 };
      message = current;
      if (!onlyIfStale) this.deps.telemetry?.track('manager_action_decided', `${managerActionLabel(message.action)}:dismiss`, ctx);
      this.settleAction(id, message, 'dismissed', stale ?? 'Dismissed');
      return { ok: true as const };
    }
    // A connector call is a model session: it waits on the card until the manager is reactivated.
    if (decision === 'approve' && message.action.type === 'connector-call' && manager.inactive) return { error: MANAGER_INACTIVE, status: 409 };
    const type = managerActionLabel(message.action);
    this.deps.telemetry?.track('manager_action_decided', `${type}:${decision}`, ctx);
    const proposedAt = Date.parse(message.at);
    if (Number.isFinite(proposedAt)) this.deps.telemetry?.timing('manager_action_decision', Math.max(0, this.now() - proposedAt), { operation: type, target: decision, outcome: 'ok' });
    const settle = (status: ManagerActionStatus, result: string) => this.settleAction(id, message, status, result);
    if (decision === 'reject') {
      settle('rejected', 'Rejected');
      return { ok: true as const };
    }
    this.publish(id, { ...message, status: 'running' }, true);
    const projectId = actionProject(message.action);
    let outcome: { ok: boolean; result: string; dismissed?: boolean };
    try {
      const connected = projectId === undefined || (await this.sources(manager)).some((source) => source.id === projectId);
      // Read fresh: access may have been lowered while the card waited.
      const refused = accessRefusal(this.deps.store.get(id) ?? manager, message.action);
      const revoked = autonomous && this.deps.store.get(id)?.autonomous !== true;
      outcome = revoked
        ? { ok: false, result: 'Autonomous mode was disabled before the action ran.' }
        : !connected
        ? { ok: false, result: `This manager is no longer connected to ${projectId}.` }
        : refused
          ? { ok: false, result: refused }
          : await this.perform(id, message.action, ctx, autonomous);
    } catch (cause) {
      // `running` has no other exit but a restart.
      outcome = { ok: false, result: cause instanceof Error ? cause.message : String(cause) };
    }
    settle(outcome.dismissed ? 'dismissed' : outcome.ok ? 'done' : 'failed', outcome.result);
    return { ok: true as const };
  }

  private settleAction(id: string, message: Extract<ManagerMessage, { kind: 'action' }>, status: ManagerActionStatus, result: string): void {
    // Deleted while the action ran: writing the result would recreate its directory.
    if (!this.deps.store.get(id)) return;
    this.publish(id, { ...message, status, result }, true);
    this.addNote(id, `${describeAction(message.action)}: ${result}`);
    this.emitChange(id);
  }

  /** Why a merge card is moot ("#12 was already merged"), or `undefined` while its PR is open or unknown. */
  private async closedPr(action: Extract<ManagerActionRequest, { type: 'merge-pr' }>): Promise<string | undefined> {
    const state = await this.prStateOf(action.projectId, action.number);
    return state ? `#${action.number} was already ${state}` : undefined;
  }

  /** `merged`/`closed` as the forge says now, or `undefined` while open or unknown. */
  private async prStateOf(projectId: string, number: number): Promise<'merged' | 'closed' | undefined> {
    try {
      const response = await this.forward(`/p/${encodeURIComponent(projectId)}/github/prs/${number}/merge-state?refresh=1`);
      if (!response.ok) return undefined;
      const body = (await response.json()) as { available?: boolean; mergeState?: { state?: string } };
      const state = body.available ? body.mergeState?.state : undefined;
      return state === 'merged' || state === 'closed' ? state : undefined;
    } catch {
      return undefined;
    }
  }

  /** Watch checks close merge cards whose PR left the open list, confirmed one by one: the list is capped. */
  private async dismissStaleMerges(id: string, snapshot: ManagerSnapshot): Promise<void> {
    const open = new Map(snapshot.projects.filter((project) => project.available && !project.prsUnavailable).map((project) => [project.projectId, new Set(project.prs.map((pr) => pr.number))]));
    const suspects = this.deps.store.messages(id).filter((message): message is Extract<ManagerMessage, { kind: 'action' }> =>
      message.kind === 'action' && message.status === 'pending' && message.action.type === 'merge-pr' &&
      open.get(message.action.projectId)?.has(message.action.number) === false);
    for (const message of suspects) {
      if (message.action.type !== 'merge-pr') continue;
      const stale = await this.closedPr(message.action);
      const current = this.deps.store.message(id, message.id);
      if (stale && current?.kind === 'action' && current.status === 'pending') this.settleAction(id, current, 'dismissed', stale);
    }
  }

  /**
   * cezar just read from GitHub that a PR left the open state (a chip's status, a merge-state read,
   * a poll): close every pending merge card for it, without asking GitHub again. Only a pending
   * card settles, so a second signal for the same PR changes nothing and tells the manager nothing.
   * `verify`: an automation poll reads `origin`, which in a fork clone is not the repo the card's
   * number belongs to, so its signal only triggers the card's own stale check.
   */
  async pullRequestClosed(root: string, number: number, state: 'merged' | 'closed', verify = false): Promise<void> {
    await this.expireAsksForPr(root, number, state, verify);
    const pending = this.deps.store.list().flatMap((manager) => this.deps.store.messages(manager.id)
      .filter((message) => message.kind === 'action' && message.status === 'pending' && message.action.type === 'merge-pr' && message.action.number === number)
      .map((message) => ({ id: manager.id, message })));
    if (pending.length === 0) return;
    const target = resolve(root);
    const projects = new Set((await this.deps.projects()).filter((project) => resolve(project.root) === target).map((project) => project.id));
    for (const { id, message } of pending) {
      if (message.kind !== 'action' || message.action.type !== 'merge-pr' || !projects.has(message.action.projectId)) continue;
      const current = this.deps.store.message(id, message.id);
      if (current?.kind !== 'action' || current.status !== 'pending') continue;
      if (verify) await this.decide(id, current.id, 'dismiss', {}, true);
      else this.settleAction(id, current, 'dismissed', `#${number} was already ${state}`);
    }
  }

  /** Why an enable card is moot (edited, deleted, already on), or `undefined` while current or unknown. */
  private async outdatedEnable(action: Extract<ManagerActionRequest, { type: 'enable-automation' }>): Promise<string | undefined> {
    try {
      const response = await this.forward(`/p/${encodeURIComponent(action.projectId)}/automations/${encodeURIComponent(action.automationId)}`);
      if (response.status === 404) return 'Automation was deleted since the proposal';
      if (!response.ok) return undefined;
      const { automation } = (await response.json()) as { automation?: { revision?: number; enabled?: boolean } };
      if (!automation) return undefined;
      if (automation.enabled) return 'Automation is already enabled';
      return automation.revision !== action.revision ? `Automation changed since the proposal (rev ${action.revision} -> ${automation.revision})` : undefined;
    } catch {
      return undefined;
    }
  }

  /** Watch checks close enable cards whose automation was edited, deleted or enabled meanwhile. */
  private async dismissStaleEnables(id: string, snapshot: ManagerSnapshot): Promise<void> {
    const available = new Set(snapshot.projects.filter((project) => project.available).map((project) => project.projectId));
    const suspects = this.deps.store.messages(id).filter((message): message is Extract<ManagerMessage, { kind: 'action' }> =>
      message.kind === 'action' && message.status === 'pending' && message.action.type === 'enable-automation' && available.has(message.action.projectId));
    for (const message of suspects) {
      if (message.action.type !== 'enable-automation') continue;
      const stale = await this.outdatedEnable(message.action);
      const current = this.deps.store.message(id, message.id);
      if (stale && current?.kind === 'action' && current.status === 'pending') this.settleAction(id, current, 'dismissed', stale);
    }
  }

  private findCheckout(listing: ManagerProjectsResponse, url: string) {
    return listing.projects.find((row) => !row.unregistered && checkoutRef(row.repoUrl ?? '')?.cloneUrl === url);
  }

  private async addProject(id: string, target: string, autonomous: boolean): Promise<{ ok: boolean; result: string }> {
    const canAdd = (manager: Manager): boolean => !autonomous || (manager.autonomous === true && manager.access !== 'read');
    const before = this.deps.store.get(id);
    if (!before || !canAdd(before)) return { ok: false, result: 'Manager permissions changed. Propose the project again.' };

    const ref = checkoutRef(target);
    const listing = ref ? await this.projectListing(id, true) : undefined;
    if (listing && 'error' in listing) return { ok: false, result: listing.error };
    let project = listing && ref ? this.findCheckout(listing, ref.cloneUrl) : undefined;
    if (!project) {
      const response = await this.forward(ref ? '/projects/checkout' : '/projects', {
        method: 'POST', body: ref ? { url: ref.cloneUrl } : { root: target },
      });
      if (!response.ok && (ref || response.status !== 409)) {
        return { ok: false, result: (await ManagerEngine.refusalOf(response)).error };
      }
      const registered = registerProjectResponseSchema.safeParse(await response.json().catch(() => undefined));
      if (!registered.success) return { ok: false, result: 'Could not register that project.' };
      project = { ...registered.data.project, access: null, supervisors: [] };
    }

    const { id: projectId, root } = project;
    const current = this.deps.store.get(id);
    if (!current || !canAdd(current) || (autonomous && managerAccessOf(current, projectId) === 'read')) {
      return { ok: false, result: `Registered ${projectId} at ${root}. This manager does not have write access there.` };
    }
    if (!connectedTo(current, projectId) || managerAccessOf(current, projectId) === 'read') {
      this.deps.store.update(id, (manager) => ({
        ...manager,
        projects: manager.projects === 'all' || manager.projects.includes(projectId) ? manager.projects : [...manager.projects, projectId],
        projectAccess: { ...manager.projectAccess, [projectId]: 'write' },
        updatedAt: this.iso(),
      }));
      this.reschedule();
    }

    if (this.charterStarts.has(projectId)) return { ok: true, result: `Attached ${projectId}. Another onboarding action is starting its charter task.` };
    this.charterStarts.add(projectId);
    try {
      return await this.startProjectCharter(id, projectId, root);
    } finally {
      this.charterStarts.delete(projectId);
    }
  }

  private async startProjectCharter(id: string, projectId: string, root: string): Promise<{ ok: boolean; result: string }> {
    if (await hasCommittedCharter(root)) return { ok: true, result: `Attached ${projectId}. Its charter is already committed.` };
    const title = 'Draft the project charter';
    const source = (await this.deps.projects()).find((entry) => entry.id === projectId);
    const existing = source?.runs().find((run) => run.title === title && !run.archived && run.status !== 'failed' && run.status !== 'cancelled');
    if (existing) return { ok: true, result: `Attached ${projectId}. Charter task: [[task:${projectId}/${existing.id}]].` };
    const task = await this.createTask(id, {
      projectId, title, secrets: [],
      task: 'Draft .ai/project.md using this repository’s README, AGENTS.md, planning docs and recent history. Include Vision, Goals, Non-goals, Backlog, Progress and Open questions. Link existing roadmaps and flag decisions the owner must make. Change only the charter and return it to the supervising manager for review.',
    });
    return 'error' in task
      ? { ok: false, result: `Attached ${projectId} at ${root}. Charter task could not start: ${task.error}. Retry using this folder path.` }
      : { ok: true, result: `Attached ${projectId}. Charter task: [[task:${projectId}/${task.runId}]].` };
  }

  private async perform(id: string, action: ManagerActionRequest, ctx: ManagerTelemetryContext, autonomous: boolean): Promise<{ ok: boolean; result: string; dismissed?: boolean }> {
    if (action.type === 'add-project') return this.addProject(id, action.target, autonomous);
    if (isProjectScopeAction(action)) {
      const checked = await this.checkScopeAction(id, action);
      if ('error' in checked) return { ok: false, result: checked.error };
      const { manager, projects } = checked;
      if (autonomous && scopeChangeExceedsGrant(manager, action)) {
        return { ok: false, result: 'This manager cannot change its own read-only project grant.' };
      }
      const projectAccess = action.type === 'attach-project'
        ? { ...manager.projectAccess, [action.projectId]: action.access }
        : { ...manager.projectAccess };
      // Keep a read-only override so detaching and reattaching cannot grant write.
      if (action.type === 'detach-project' && projectAccess[action.projectId] !== 'read') delete projectAccess[action.projectId];
      const updated = this.deps.store.update(id, (current) => ({
        ...current, projects, projectAccess, updatedAt: this.iso(),
      }));
      if (!updated) return { ok: false, result: 'manager not found' };
      this.deps.telemetry?.track('manager_settings_changed', 'projects', ctx);
      this.reschedule();
      return { ok: true, result: action.type === 'attach-project'
        ? `Attached ${action.projectId} with ${action.access} access`
        : `Detached ${action.projectId}` };
    }
    if (action.type === 'connector-call') return this.callConnector(id, action);
    if (action.type === 'add-job') {
      // Counted from now: an approved job must not fire seconds after the click.
      const added = this.addJob(id, { name: action.name, prompt: action.prompt, everyMinutes: action.everyMinutes, enabled: true, lastRunAt: this.iso() });
      return 'error' in added ? { ok: false, result: added.error } : { ok: true, result: `Added job ${action.name}` };
    }
    const prefix = `/p/${encodeURIComponent(action.projectId)}`;
    if (action.type === 'remove-artifact') {
      const response = await this.forward(`${prefix}/published-artifacts/${action.artifactId}`, { method: 'DELETE' });
      if (response.ok) return { ok: true, result: `Removed ${action.label ?? action.artifactId}` };
      return { ok: false, result: (await ManagerEngine.refusalOf(response)).error };
    }
    if (action.type === 'enable-automation') {
      const current = await this.forward(`${prefix}/automations/${encodeURIComponent(action.automationId)}`);
      if (!current.ok) return { ok: false, result: (await ManagerEngine.refusalOf(current)).error };
      const { automation } = (await current.json()) as { automation?: { revision?: number } };
      if (automation?.revision !== action.revision) return { ok: false, result: 'This automation changed after the proposal. Ask for a new one.' };
      const response = await this.forward(`${prefix}/automations/${encodeURIComponent(action.automationId)}/enable`, { method: 'POST' });
      if (response.ok) return { ok: true, result: `Enabled ${action.name ?? action.automationId}` };
      return { ok: false, result: (await ManagerEngine.refusalOf(response)).error };
    }
    const state = await this.forward(`${prefix}/github/prs/${action.number}/merge-state?refresh=1`);
    const body = (await state.json().catch(() => ({}))) as { available?: boolean; reason?: string; mergeState?: { state?: string; headSha: string; defaultMethod: 'merge' | 'squash' | 'rebase' | null; methods: Array<'merge' | 'squash' | 'rebase'> } };
    if (!body.available || !body.mergeState) return { ok: false, result: body.reason ?? 'GitHub merge is unavailable' };
    const prState = body.mergeState.state;
    if (prState === 'merged' || prState === 'closed') return { ok: false, dismissed: true, result: `#${action.number} was already ${prState}` };
    const method = action.method ?? body.mergeState.defaultMethod ?? body.mergeState.methods[0];
    if (!method) return { ok: false, result: 'This repository allows no merge method.' };
    // The head the user was shown: a push after the proposal refuses instead of merging unseen code.
    const merged = await this.forward(`${prefix}/github/prs/${action.number}/merge`, {
      method: 'POST',
      body: { method, expectedHeadSha: action.headSha ?? body.mergeState.headSha },
    });
    if (merged.ok) return { ok: true, result: `Merged #${action.number}` };
    return { ok: false, result: (await ManagerEngine.refusalOf(merged)).error };
  }

  /** Reached only from an approved `add-job`; the cockpit edits jobs through `update`. */
  private addJob(id: string, input: Omit<ManagerJob, 'id'>): ManagerJob | ManagerRefusal {
    const manager = this.deps.store.get(id);
    if (!manager) return { error: 'manager not found', status: 404 };
    if (manager.jobs.length >= 32) return { error: 'a manager holds at most 32 jobs', status: 409 };
    const job: ManagerJob = { ...input, id: randomUUID() };
    this.deps.store.update(id, (manager) => ({ ...manager, jobs: [...manager.jobs.filter((other) => other.id !== job.id), job], updatedAt: this.iso() }));
    this.reschedule();
    this.emitChange(id);
    return job;
  }

  async removeJob(id: string, jobId: string): Promise<{ ok: true } | ManagerRefusal> {
    const scope = await this.toolScope(id, undefined, true);
    if ('error' in scope) return scope;
    if (!scope.manager.jobs.some((job) => job.id === jobId)) return { error: 'job not found', status: 404 };
    this.deps.store.update(id, (manager) => ({ ...manager, jobs: manager.jobs.filter((job) => job.id !== jobId), updatedAt: this.iso() }));
    this.reschedule();
    this.emitChange(id);
    return { ok: true as const };
  }
}

const firstFreeAvatar = (managers: readonly Manager[]): number => {
  const taken = new Set(managers.map((manager) => manager.avatar));
  const free = Array.from({ length: 64 }, (_, index) => index).find((index) => !taken.has(index));
  return free ?? managers.length % 64;
};

const SUMMARY_LIMIT = 8_000;

/** Long on purpose: the end of a definition is its prompt, and a card must not hide that. */
const clipSummary = (text: string): string =>
  text.length > SUMMARY_LIMIT ? `${text.slice(0, SUMMARY_LIMIT)}… (cut, open the automation to read it all)` : text;

const pendingAction = (message: ManagerMessage): boolean => message.kind === 'action' && message.status === 'pending';

const LIVE_STATUSES: ReadonlySet<string> = new Set(['queued', 'running', 'waiting']);

/** Every task a run dispatched, recursively (`dispatch.parentRunId`). */
function descendantsOf(runs: RunRecord[], rootId: string): RunRecord[] {
  const found: RunRecord[] = [];
  const seen = new Set([rootId]);
  for (let frontier = [rootId]; frontier.length > 0;) {
    const children = runs.filter((run) => run.dispatch?.parentRunId !== undefined && frontier.includes(run.dispatch.parentRunId) && !seen.has(run.id));
    for (const child of children) seen.add(child.id);
    found.push(...children);
    frontier = children.map((child) => child.id);
  }
  return found;
}

/** The question alone: the rest of a watch or job reply stays out of the session that can act. */
const askNote = (message: Extract<ManagerMessage, { kind: 'assistant' }>): string =>
  `Your ${message.turn} turn asked the user, who answers in their next message: ${(message.ask?.questions ?? []).map((question) => `${question.header}: ${question.question}`).join(' / ')}`.slice(0, 2_000);

type ProjectScopeAction = Extract<ManagerActionRequest, { type: 'attach-project' | 'detach-project' }>;
const isProjectScopeAction = (action: ManagerActionRequest): action is ProjectScopeAction =>
  action.type === 'attach-project' || action.type === 'detach-project';

const scopeChangeExceedsGrant = (manager: Manager, action: ProjectScopeAction): boolean =>
  action.type === 'attach-project' && action.access === 'write' && managerAccessOf(manager, action.projectId) === 'read';

const actionProject = (action: ManagerActionRequest): string | undefined =>
  action.type === 'add-job' || action.type === 'add-project' || action.type === 'connector-call' || isProjectScopeAction(action) ? undefined : action.projectId;

/** Also read at the decision: a grant revoked while the card waited fails it. */
const accessRefusal = (manager: Manager, action: ManagerActionRequest): string | undefined => {
  if (action.type === 'connector-call') {
    return managerConnectorToolMode(manager.connectors?.[action.connector], action.tool) === 'deny'
      ? `${action.tool} on ${action.connectorName ?? action.connector} is not granted to this manager: the user can grant it in its settings under Connectors.`
      : undefined;
  }
  const projectId = actionProject(action);
  return projectId !== undefined && managerAccessOf(manager, projectId) === 'read'
    ? `${projectId} is read-only for this manager: it cannot merge or enable anything there.`
    : undefined;
};

const actionKey = (action: ManagerActionRequest): string => {
  // The stamped facts count: a stale card must not stand in for what changed since.
  if (action.type === 'merge-pr') return `merge:${action.projectId}:${action.number}:${action.headSha}`;
  if (action.type === 'enable-automation') return `enable:${action.projectId}:${action.automationId}:${action.revision}`;
  if (action.type === 'connector-call') return `connector:${action.connector}:${action.tool}:${canonicalJson(action.args)}`;
  if (action.type === 'remove-artifact') return `artifact:${action.projectId}:${action.artifactId}`;
  if (isProjectScopeAction(action)) return `${action.type}:${action.projectId}:${action.type === 'attach-project' ? action.access : ''}`;
  if (action.type === 'add-project') return `add-project:${action.target}`;
  return `job:${action.name}:${action.everyMinutes}:${action.prompt}`;
};

/** What one waiting card may exist for: a PR or an automation. Other kinds may repeat. */
const cardSubject = (action: ManagerActionRequest): string | undefined => {
  if (action.type === 'merge-pr') return `merge:${action.projectId}:${action.number}`;
  if (action.type === 'enable-automation') return `enable:${action.projectId}:${action.automationId}`;
  return undefined;
};

const sameMethod = (a: ManagerActionRequest, b: ManagerActionRequest): boolean =>
  a.type !== 'merge-pr' || b.type !== 'merge-pr' || a.method === b.method;

/** The closed card's line, in the dismissed wording of #2241/#2292. */
const replacedBy = (action: ManagerActionRequest): string => {
  if (action.type === 'merge-pr') return `Replaced by a newer proposal${action.headSha ? ` for head ${action.headSha.slice(0, 12)}` : ''}${action.method ? ` (${action.method})` : ''}`;
  if (action.type === 'enable-automation') return `Replaced by a newer proposal (revision ${action.revision})`;
  return 'Replaced by a newer proposal';
};

export const describeAction = (action: ManagerActionRequest): string => {
  if (action.type === 'merge-pr') return `Merge of ${action.projectId}#${action.number}`;
  if (action.type === 'enable-automation') return `Enabling automation ${action.name ?? action.automationId}`;
  if (action.type === 'connector-call') return `Calling ${action.tool} on ${action.connectorName ?? action.connector}`;
  if (action.type === 'remove-artifact') return `Removing project file ${action.label ?? action.artifactId}`;
  if (action.type === 'attach-project') return `Attaching ${action.projectId} with ${action.access} access`;
  if (action.type === 'detach-project') return `Detaching ${action.projectId}`;
  if (action.type === 'add-project') return `Adding project ${action.target}`;
  return `Adding job ${action.name}`;
};

const RESULT_LIMIT = 4_000;

const clipResult = (text: string): string =>
  text.length > RESULT_LIMIT ? `${text.slice(0, RESULT_LIMIT)}… (cut)` : text.trim();

/** True when `test` holds for any item, asked one at a time. */
async function someAsync<T>(items: T[], test: (item: T) => Promise<boolean>): Promise<boolean> {
  for (const item of items) if (await test(item)) return true;
  return false;
}
