# Manager Skills, Native Plans and Client Questions Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give a terminal manager:
- a shared client and manager framing,
- `client-intake` and `escalate-to-client` skills,
- markdown plan and note files,
- native manager skills,
- question and turn-end checks that keep it from stalling on the client during delivery.

**Architecture:**
- **Files and records.** Plan and note files live in `<root>/.ai/cezar/{plans,notes}/`. `ProjectManagerRecords.list()` stays a synchronous read that overlays the files on `records.json` in memory. A new async `syncFiles()` writes overlaid plans and notes into `records.json` under the existing records lock. Hooks, session start, task creation and `apply()` call it.
- **Hooks.** Hooks read plan status from local files only, and share one decision module (`escalation-check.ts`).
- **Per-agent glue.** Thin adapters translate Codex, Claude Code and OpenCode hook payloads and replies.
- **Codex question mirroring.** It goes through new cockpit routes, because the Codex proxy can run in either the cockpit or the CLI process.

**Tech Stack:** TypeScript (strict ESM, Node 24), zod, hono, vitest, Codex 0.172 hooks and app-server proxy, Claude Code hooks via the claude-bridge, OpenCode 2.3.2 plugin hooks.

**Spec:** `docs/superpowers/specs/2026-12-05-manager-native-skills-and-plans-design.md`

## Global Constraints

- **Scope.** Targets the long-running terminal session only. Background (non-terminal) manager turns keep their prompt exactly as it is.
  - Autonomous background chat turns use the same `full` branch of `managerSystemPrompt` (`engine.ts:3310`). So every new role text is gated on `options.terminalTool !== undefined`. Only `terminalRole` sets that option.
  - Bundled skill changes do reach background managers, which the spec accepts.
- **Running tools.**
  - Prefix commands with `PATH=/home/mlei4/.nvm/versions/node/v24.21.0/bin:$PATH`.
  - Run vitest through `npm test -- <path>`, never `npx vitest`.
  - When app-detection tests time out, retry on `PATH=/home/mlei4/.nvm/versions/node/v24.21.0/bin:/usr/local/bin:/usr/bin:/bin`.
- **API shapes.** Every new route shape is a zod schema in `packages/contract`, chained into its family and validated with `src/server/validators.ts`. Every new route goes into `BACKWARD_COMPATIBILITY.md` §2 (`bc-route-inventory.test.ts`).
  - Exception: the claude-bridge request schema already lives in `claude-screen.ts` (`claudeBridgeRequest`). Extend it there.
- **New state paths.** A new path under `.ai/cezar/` goes into `DATA_GITIGNORE_ENTRIES` in the same commit.
- **Plan files.**
  - Statuses: `draft`, `approved`, `done`, `withdrawn`.
  - Path: `<root>/.ai/cezar/plans/<plan-id>.md`. The plan ID is the file name and matches `^[a-z0-9][a-z0-9-]{0,79}$`.
  - Step IDs match `^[a-z0-9][a-z0-9-]{0,79}$` with no `.`, so a request ID `<plan-id>.<step-id>` splits unambiguously.
  - File `approved` maps to record `active`. A record already `blocked` by a credential wait stays `blocked`.
- **Note files.** `<root>/.ai/cezar/notes/<note-id>.md`, with the same ID rule.
- **Cezar never writes a plan or note file.**
- **Mode line copy, verbatim.**
  - Planning: `No plan is approved. You are planning with the client.`
  - Delivering: `Plans <ids> are approved. You are delivering them. New work from the client goes through intake.`
  - `<ids>` is backticked IDs joined by `, `.
- **Escalation text.** `ESCALATION_MESSAGE` is the spec section 9 owner's message, verbatim.
- **Hook behavior.**
  - Every hook fails open: unreadable input or files means allow.
  - At most one push back per turn per check.
- **Skills.**
  - The skill description prefix is `For this project's Cezar manager only: `.
  - `MANAGER_FRAMING` is the spec section 1 text.
- **Role length.** The terminal role stays roughly the length set in `fc5abc16`.
- **Comments.** One or two lines, on why.
- **Credit.** Credit Firstmate `23e5584714e6765cc223a1740d385d0e85f8ad8e` (MIT) wherever its logic or tests are carried over.

## Review Focus

1. **A malformed plan file:** no `Status:` line, an unknown status, a duplicate step ID, or an empty goal. Expect `list()` to show the last good record or nothing, and `planFileProblems()` and session context to name the file and the problem. Test in Task 3.
2. **A plan file deleted or renamed after approval.** Expect a plan already written to `records.json` to stay, never silently withdrawn, and session context to report it missing. Test in Task 3.
3. **A hook runs while the cockpit is down, or `records.json` is missing or corrupt.** Expect the checks to decide from files and to allow when unsure. Test in Task 7.
4. **The same question in the next turn, or reworded within one turn.** Expect one push back per turn and never a trap. Test in Task 7.
5. **Two cockpits sharing `~/.cezar` (4317 and 4321) run `syncFiles` on the same project at once.** Expect one record per file and no lost revision. Test in Task 3.

---

### Task 1: Records contract, gitignore and the brief view

**Files:**
- Modify: `packages/contract/src/manager-records.ts`
- Modify: `packages/cezar/src/data-gitignore.ts` (`DATA_GITIGNORE_ENTRIES`)
- Modify: `packages/web/src/routes/manager/manager-records.tsx` (status label at `:63`, groups at `:114-116`)
- Modify: `BACKWARD_COMPATIBILITY.md` (manager records line, about `:170`)
- Test: create `packages/contract/src/manager-records.test.ts`; `packages/cezar/src/data-gitignore.test.ts`; the existing `manager-records.tsx` test, or create `manager-records.test.tsx`

**Interfaces:**
- Produces:
  - Plan `status` adds `'draft'`.
  - The step state enum adds `'awaiting-verification'`.
  - Plans and notes gain an optional `file: string`, the path relative to the data dir (for example `plans/crit-search.md`).
  - `DATA_GITIGNORE_ENTRIES` adds `'plans/'` and `'notes/'`.

- [ ] **Step 1: Write failing tests:**
  - `accepts a draft plan backed by a file`: status `draft`, `file: 'plans/x.md'`, one step `awaiting-verification`.
  - `still parses a plan without a file`.
  - `data-gitignore.test.ts` asserts `plans/` and `notes/` are listed.
  - The web test `shows draft plans in their own group and labels an awaiting step "Awaiting check"`.
- [ ] **Step 2: Run** `npm test -- packages/contract/src/manager-records.test.ts packages/cezar/src/data-gitignore.test.ts packages/web/src/routes/manager`. Expected: FAIL.
- [ ] **Step 3: Implement** the schema fields, the gitignore entries, a "Drafts" group with a "Draft" label, the "Awaiting check" label, and the BC line, which names the two new values and the `file` field.
- [ ] **Step 4: Run** the same tests, then `npm run typecheck` and `npm test -- packages/cezar/src/managers packages/cezar/src/server/contract-parity`. Expected: PASS.
- [ ] **Step 5: Commit** `Add draft plans, awaiting-verification steps and file links to manager records`.

### Task 2: Plan and note file parsers

**Files:**
- Create: `packages/cezar/src/managers/plan-file.ts`
- Create: `packages/cezar/src/managers/plan-file.test.ts`

**Interfaces:**
- Produces:
  - `type PlanFileStatus = 'draft' | 'approved' | 'done' | 'withdrawn'`
  - `interface PlanFileStep { id: string; title: string; checked: boolean }`
  - `interface ParsedPlanFile { id: string; title: string; status: PlanFileStatus; approval?: string; goal: string; prerequisites: string[]; steps: PlanFileStep[]; decisions: string[]; finishInFlight: boolean }`
  - `function parsePlanFile(text: string, fileName: string): ParsedPlanFile | { error: string }`
  - `interface ParsedNoteFile { id: string; title: string; body: string; planId?: string }`
  - `function parseNoteFile(text: string, fileName: string): ParsedNoteFile | { error: string }`

- [ ] **Step 1: Write failing tests:**
  - `parses the spec's plan shape`: the spec section 4 block, with `- [x]` on the second step. Expect the status, the steps `build-report` and `publish`, and checked `[false, true]`.
  - `rejects a missing or unknown status`: the error names the line.
  - `rejects duplicate or dotted step IDs`.
  - `rejects an empty goal or title`, which the records schema requires.
  - `reads withdrawal finishing`: `Finish running work: yes` under `Status: withdrawn` gives `true`. `no` or absent gives `false`.
  - `parses a note`: `# Title`, a body, and `Plan: crit-search`.
  - `takes the ID from the file name`: a name outside the ID rule gives `{ error }`.
- [ ] **Step 2: Run** `npm test -- packages/cezar/src/managers/plan-file.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Parse lines under `## ` headings.
  - A step line is `- [ ] <id>: <rest>` or `- [x] <id>: <rest>`. The title is `<rest>` up to ` Needs:` or the end of the line, trimmed of a trailing `.`.
  - Cap the title at 300 characters and the goal at 12,000, matching the records schema.
- [ ] **Step 4: Run** the tests. Expected: PASS.
- [ ] **Step 5: Commit** `Parse manager plan and note files`.

### Task 3: Records from files: overlay on read, write under lock

**Files:**
- Create: `packages/cezar/src/managers/plan-files.ts`
- Modify: `packages/cezar/src/managers/records.ts` (`list`, `apply`, `applyRecord`, `prepareRollback`)
- Test: `packages/cezar/src/managers/plan-files.test.ts`

**Interfaces:**
- Consumes: `parsePlanFile` and `parseNoteFile` (Task 2); the Task 1 fields.
- Produces:
  - `function resolvePlanFileOwner(root: string): string | undefined`. It returns the manager eligible to own the project's terminal: active, autonomous, exactly one project, write access. This is the same rule as `scopedTerminalOwner` minus the live-owner check. It reads the registry and `ManagerStore` synchronously.
  - `interface PlanFileProblem { file: string; error: string }`
  - `function overlayPlanFiles(dataDir: string, ownerId: string, data: ManagerRecords): { data: ManagerRecords; problems: PlanFileProblem[] }`. Pure. A file-backed plan takes from its file:
    - `objective` from the title,
    - `acceptance` from the goal,
    - `prerequisites`, `decisions` and step titles,
    - step `state` `done` when the box is checked, with evidence `Checked in plans/<id>.md`,
    - `nextAction` from the first unchecked step, or `Verify delivery` when every step is checked.

    The record keeps task links, waits, retries, `awaiting-verification` on unchecked steps, history and revision. A file with no record becomes a plan with `revision: 0`.
  - `ProjectManagerRecords.list(managerId?)` returns overlaid data when an owner resolves.
  - `ProjectManagerRecords.planFileProblems(): PlanFileProblem[]`
  - `ProjectManagerRecords.syncFiles(): Promise<PlanFileProblem[]>`. It takes the records lock and writes the overlay into `records.json`. Each changed plan gets a revision bump and a `file-sync` history entry. Missing files are reported, not deleted.
  - `apply()` runs the same sync step inside its lock before applying. `applyRecord` refuses `create-plan`, `update-plan`, `update-step` with `state`, `complete-plan` and `withdraw-plan` on a file-backed plan. It answers 409 with a message containing `edit plans/<id>.md`. `wait-for-credential`, `retry-connection` and `update-step` with only `taskIds` stay allowed.
  - `prepareRollback()` maps `awaiting-verification` to `in-progress`, drops `draft` plans from disk and strips `file`, so the previous release parses the file.

- [ ] **Step 1: Write failing tests:**
  - `overlays a new draft file as a draft plan`.
  - `approval reads as active and a blocked record stays blocked`.
  - `checked boxes read as done steps`.
  - `done and withdrawn map to the record statuses`.
  - `syncFiles writes overlaid plans with a file-sync history entry`.
  - `the file wins on shown fields`: a JSON `update-plan` is refused with `edit plans/a.md`, and `wait-for-credential` still succeeds.
  - `note files become notes and keep read receipts`.
  - `a malformed file keeps the last good record and is reported` (Review Focus 1).
  - `a deleted file keeps its written record and is reported missing` (Review Focus 2).
  - `two concurrent syncFiles write one record` (Review Focus 5): two instances on one dir under `Promise.all`.
  - `rollback leaves records the previous schema parses`.
- [ ] **Step 2: Run** `npm test -- packages/cezar/src/managers/plan-files.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `plan-files.ts` and wire it into `records.ts`. `list()` must stay synchronous and never write.
- [ ] **Step 4: Run** the tests, then `npm test -- packages/cezar/src/managers packages/cezar/src/server`. Expected: PASS.
- [ ] **Step 5: Commit** `Derive manager plan and note records from markdown files`.

### Task 4: Link tasks to plan steps and give workers the plan path

**Files:**
- Modify: `packages/cezar/src/managers/engine.ts` (`createTask` at about `:4432`, `postTaskEvent` at about `:2904`)
- Modify: `packages/cezar/src/managers/records.ts`
- Test: `packages/cezar/src/managers/plan-step-link.test.ts`

**Interfaces:**
- Consumes: `syncFiles` and the overlay (Task 3); `run.startedByManager.requestId` (existing).
- Produces:
  - `function planStepOf(requestId: string | undefined): { planId: string; stepId: string } | undefined`. It splits on the last `.` and validates both IDs.
  - `ProjectManagerRecords.linkStep(managerId: string, planId: string, stepId: string, runId: string, state: 'in-progress' | 'awaiting-verification' | 'blocked'): Promise<void>`. It runs under the lock and syncs first.

- [ ] **Step 1: Write failing tests:**
  - `a request ID names a plan step`: `planStepOf('crit-search.build-report')`. Plain request IDs and UUIDs give `undefined`.
  - `starting a task links it to the step`: with a file-backed plan, `createTask({ requestId: 'a.s1' })` adds the run to `s1.taskIds` and sets `in-progress`.
  - `the worker brief carries the plan path`: the dispatched text ends with `` Plan: `<abs path>/plans/a.md`. Your step is `s1`. Read the plan first. ``
  - `a retried request ID does not link twice`.
  - Settlement mapping:
    - `done` and `review` set `awaiting-verification`, never `done`.
    - `failed`, `cancelled` and `budget` set `blocked`.
    - `needs-you` changes nothing.
- [ ] **Step 2: Run** `npm test -- packages/cezar/src/managers/plan-step-link.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - In `createTask`, append the brief line after `composed` succeeds. Call `linkStep` once the run ID is known, inside the `withTaskRequest` path.
  - In `postTaskEvent`, call `linkStep` with the mapped state.
- [ ] **Step 4: Run** the tests and `npm test -- packages/cezar/src/managers`. Expected: PASS.
- [ ] **Step 5: Commit** `Link manager tasks to plan steps and hand workers the plan file`.

### Task 5: Mode line from local files

**Files:**
- Create: `packages/cezar/src/managers/plan-mode.ts`
- Test: `packages/cezar/src/managers/plan-mode.test.ts`

**Interfaces:**
- Consumes: the overlay and `PlanFileProblem` (Task 3).
- Produces:
  - `interface PlanMode { approved: string[]; jsonOnly: string[]; problems: PlanFileProblem[] }`
  - `function readPlanMode(dataDir: string, managerId: string): PlanMode`. It reads `plans/*.md` and `manager-records/records.json` directly. Plans whose record status is `active` or `blocked` count as approved. JSON-only ones are also listed in `jsonOnly`. A corrupt `records.json` reads as no records.
  - `function modeLine(mode: PlanMode): string`

- [ ] **Step 1: Write failing tests:**
  - `no plans means planning`.
  - `approved files and active JSON-only plans mean delivering`, with the exact delivering line.
  - `drafts do not count`.
  - `missing or corrupt records.json reads as no JSON plans` (Review Focus 3).
- [ ] **Step 2: Run** `npm test -- packages/cezar/src/managers/plan-mode.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the tests. Expected: PASS.
- [ ] **Step 5: Commit** `Read the manager's plan mode from local files`.

### Task 6: Framing, skills and the terminal role

**Files:**
- Create: `packages/cezar/manager-skills/client-intake/SKILL.md`, `packages/cezar/manager-skills/escalate-to-client/SKILL.md`
- Delete: `packages/cezar/manager-skills/resolve-task-question/`
- Modify: `packages/cezar/manager-skills/{manage-project,verify-task-result,recover-task,manage-harness}/SKILL.md`
- Modify: `packages/cezar/src/managers/prompts.ts` (`full` branch, gated on `terminalTool`), `packages/cezar/src/managers/terminal-cli.ts` (`terminalRole`, `emitContext`)
- Test: create `packages/cezar/src/managers/manager-skills.test.ts`; `packages/cezar/src/managers/terminal-registration.test.ts`; `packages/cezar/src/managers/prompts.test.ts`; `packages/cezar/src/managers/manager-cli.test.ts` (`guide` lists skills)

**Interfaces:**
- Consumes: `readPlanMode` and `modeLine` (Task 5); `syncFiles` (Task 3).
- Produces:
  - `export const MANAGER_FRAMING: string` in `prompts.ts`.
  - When `terminalTool` is set, the `full` branch:
    - opens with `MANAGER_FRAMING`,
    - uses note-file guidance instead of `create-note`,
    - points plan bookkeeping at plan files,
    - keeps `wait-for-credential` and `retry-connection`.
  - `terminalRole(project, toolPath)`:
    - drops `includePaths` from the skill index,
    - appends the charter pointer (`.ai/project.md`), the mode line, each approved plan's absolute path, a request to write files for `jsonOnly` plans, and `problems`,
    - keeps the `--brief` pointers for JSON-only records.
  - `emitContext` awaits `syncFiles()` before building the role, and fails open.

- [ ] **Step 1: Write failing tests:**
  - `every bundled skill opens with the framing`: the body after the frontmatter starts with `MANAGER_FRAMING`.
  - `every bundled description starts with the manager prefix`.
  - `resolve-task-question is not bundled and a user override still loads`.
  - `background prompts are unchanged`: `managerSystemPrompt(..., { full: true })` without `terminalTool` equals its pre-change output. Pin it with a stored fixture.
  - `the role states the mode and plan paths`: an approved file gives the delivering line and the path. A fresh project gives the planning line and no `Procedures at`. A JSON-only plan still shows `--brief`.
  - `the fresh role stays short`: the fresh role length is at most the measured `fc5abc16` length plus 900 characters. Record both numbers in the test.
- [ ] **Step 2: Run** `npm test -- packages/cezar/src/managers/manager-skills.test.ts packages/cezar/src/managers/terminal-registration.test.ts packages/cezar/src/managers/prompts.test.ts`. Expected: FAIL.
- [ ] **Step 3: Write the skills and role.** Follow `~/.codex/skills/technical-writing`.
  - **`client-intake`:** spec section 2 steps 1 to 7, the deployment-credential example, and the plan file shape from spec section 4.
  - **`escalate-to-client`:** spec section 3, the backup sequence, the Firstmate-derived list with a credit link, and `task answer`.
  - **`manage-project`:** delegation, `--request-id <plan-id>.<step-id>`, and plan-file edits replacing `--apply update-plan` and `withdraw-plan`.
  - **`verify-task-result`:** a browser walkthrough with one screenshot per step saved as task files, then the manager checks the step's box.
- [ ] **Step 4: Run** the tests and `npm test -- packages/cezar/src/managers`. Expected: PASS.
- [ ] **Step 5: Commit** `Add client intake and escalation skills with shared manager framing`.

### Task 7: Escalation decisions

**Files:**
- Create: `packages/cezar/src/managers/escalation-check.ts`
- Test: `packages/cezar/src/managers/escalation-check.test.ts`

**Interfaces:**
- Consumes: `readPlanMode` and `modeLine` (Task 5).
- Produces:
  - `export const ESCALATION_MESSAGE: string`
  - `type CheckDecision = { allow: true } | { allow: false; reason: string }`, where `reason = modeLine(mode) + '\n\n' + ESCALATION_MESSAGE`.
  - `function questionCheck(input: { dataDir: string; managerId: string; stateDir: string; turnKey: string }): CheckDecision`. It denies the first question in a turn while delivering. State lives in `<stateDir>/escalation-<sha256(turnKey)>.json`.
  - `function turnEndCheck(input: { dataDir: string; managerId: string; stateDir: string; turnKey: string; lastMessage?: string; continued?: boolean }): CheckDecision`. It denies once per `turnKey` when delivering and `waitsOnClient(lastMessage)`. `continued: true`, Codex's `stop_hook_active`, always allows.
  - `function waitsOnClient(text: string | undefined): boolean`. True when the last paragraph ends in `?`, or asks the client or user to provide, confirm, approve, choose or decide.

- [ ] **Step 1: Write failing tests**, adapted from `firstmate/tests/fm-turnend-guard.test.sh` with a credit comment:
  - `planning allows questions`.
  - `delivery denies the first question with the owner's message`, then `allows the repeat`.
  - `a new turn gets one more push back` (Review Focus 4).
  - `turn end pushes back once, allows the second stop, and allows when continued`.
  - `a final report that waits on nothing passes`.
  - `missing state dir, corrupt records or unreadable plan files allow` (Review Focus 3).
  - `waitsOnClient` table: "Should I proceed?" is true. "Could you confirm the region before I continue." is true. "Deployed and verified at 14:02." is false.
- [ ] **Step 2: Run** `npm test -- packages/cezar/src/managers/escalation-check.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** with atomic writes. Prune state files older than 24 hours.
- [ ] **Step 4: Run** the tests. Expected: PASS.
- [ ] **Step 5: Commit** `Decide manager question and turn-end checks from plan state`.

### Task 8: Hook adapter and native skills at enrollment

**Files:**
- Create: `packages/cezar/src/managers/harness-adapter.ts`
- Modify: `packages/cezar/src/managers/terminal-cli.ts` (`configureTerminalHook`), `packages/cezar/src/managers/manager-skills.ts`
- Test: `packages/cezar/src/managers/harness-adapter.test.ts`, `packages/cezar/src/managers/terminal-registration.test.ts`

**Interfaces:**
- Consumes: `CheckDecision` (Task 7); `provisionManagerSkills(workdir, sources)`; `excludeFromGit(repoRoot, pattern)` from `skills-remote.ts`.
- Produces:
  - `type HarnessId = 'codex' | 'claude' | 'opencode'`
  - `interface HookReply { exitCode: number; stdout?: string; stderr?: string }`
  - `interface HarnessHookAdapter { readonly harness: HarnessId; questionTurnKey(payload: unknown): string | undefined; turnEnd(payload: unknown): { turnKey: string; lastMessage?: string; continued?: boolean } | undefined; reply(decision: CheckDecision): HookReply }`
  - `function hookAdapter(harness: HarnessId): HarnessHookAdapter`
  - `function unlinkManagerSkills(workdir: string): void`
  - Turn keys:
    - Codex: `session_id + ':' + turn_id`, with `continued = stop_hook_active`.
    - Claude: `session_id` plus the UUID of the latest user entry in `transcript_path`. Claude never reports `continued`, because it sets `stop_hook_active` after every `asyncRewake`. Firstmate hit the same trap (`bin/fm-turnend-guard.sh`, `--claude` mode); Cezar keys on the turn instead of copying Firstmate's auto-arm handshake.
    - OpenCode: `sessionID + ':' + messageID`.

- [ ] **Step 1: Write failing tests:**
  - `codex and claude deny with exit 2 and the reason on stderr; allow is exit 0 with no output`.
  - `a payload missing session fields gives undefined`.
  - `two Claude stops after an asyncRewake share one turn key`, using a fixture transcript.
  - `enrollment links the manager skills and keeps them out of git`: after `configureTerminalHook(root, 'install')` in a git repo, `.claude/skills/client-intake` and `.agents/skills/client-intake` are symlinks and `git status --porcelain` lists neither. After `'remove'`, both are gone.
  - `a user skill with the same name is left alone`.
- [ ] **Step 2: Run** `npm test -- packages/cezar/src/managers/harness-adapter.test.ts packages/cezar/src/managers/terminal-registration.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - On install, call `provisionManagerSkills(root)`, then `excludeFromGit(root, '/.claude/skills/<name>')` and the `.agents` equivalent for each linked skill.
  - On remove, call `unlinkManagerSkills(root)`. It removes only symlinks that point into a `manager-skills` folder.
- [ ] **Step 4: Run** the tests. Expected: PASS.
- [ ] **Step 5: Live check: workers don't pick up manager skills.**
  - Start a Claude worker and a Codex worker task in this project. Their worktrees sit under `.ai/cezar/worktrees/`.
  - Confirm `client-intake` is absent from each worker's skill list.
  - If either agent finds skills above its worktree root, stop and report it before continuing. The fallback is linking at claim time plus one restart.
- [ ] **Step 6: Commit** `Add the manager hook adapter and link manager skills at enrollment`.

### Task 9: Codex hooks and question mirroring

**Files:**
- Modify: `packages/cezar/src/managers/terminal-cli.ts` (`configureTerminalHook`, `runTerminalCommand`)
- Modify: `packages/cezar/src/managers/terminal-hook.ts` (owned hook commands)
- Modify: `packages/cezar/src/managers/codex-terminal-launch.ts` (`openCodexTerminalConnection` daemon and client frames)
- Modify: `packages/cezar/src/core/codex-app-server-runner.ts`. Export the `requestUserInput` mapping near `:898` as `codexQuestionsOf(params: unknown): ManagerAsk['questions'] | undefined`, and its answer encoder as `codexUserInputResult(answers: unknown): unknown`.
- Modify: `packages/contract/src/managers.ts`, `packages/cezar/src/server/server.ts` (manager family), `packages/cezar/src/managers/engine.ts`, `BACKWARD_COMPATIBILITY.md` §2
- Create: `docs/managers/harness/codex.md`
- Test: create `packages/cezar/src/managers/codex-terminal-hooks.test.ts`; `packages/cezar/src/managers/terminal-delivery.test.ts`; `packages/cezar/src/server/contract-parity.managers.test.ts`; `packages/cezar/src/server/bc-route-inventory.test.ts`

**Interfaces:**
- Consumes: `hookAdapter('codex')`, `questionCheck`, `turnEndCheck`, `syncFiles`, `terminalProject`, `localCockpitOrigin`; the existing `AskMessage` with `nativeQuestion: true` and its answer path near `engine.ts:1820`.
- Produces:
  - **CLI.** `manager terminal pretool` and `manager terminal stop` read the hook payload on stdin. They resolve the project from `cwd`, call `syncFiles` (fail open), decide, and print through `reply`.
  - **Hooks file.** `.codex/hooks.json` gains cezar-owned `PreToolUse` (matcher `request_user_input`) and `Stop` groups. `configureTerminalHook('auto')` upgrades existing installs, and `remove` drops all three groups.
  - **Routes**, contract first:
    - `POST /api/v1/workspace/managers/:id/terminal-questions` with body `{ generation, threadId, requestId, questions }` and reply `{ cardId }`.
    - `GET /api/v1/workspace/managers/:id/terminal-questions/:requestId/answer?generation=` long-polls for at most 25 s. It replies `{ answers }`, `204` while pending, or `410` once closed.
    - `DELETE /api/v1/workspace/managers/:id/terminal-questions/:requestId` closes the card.
    - Each route verifies the terminal owner the same way `terminal-owner` does.
  - **Engine.** `ManagerEngine.openTerminalQuestion(id: string, request: { generation: string; requestId: string; questions: ManagerAsk['questions'] }): { cardId: string }`, `answerOf(id, requestId): unknown | undefined`, `closeTerminalQuestion(id, requestId): void`. They reuse the `nativeQuestion` card, and answering it stores the answer for the long poll.
  - **Proxy.** It watches daemon frames for `item/tool/requestUserInput` on the foreground thread.
    - It posts the question and long-polls for the answer.
    - On an answer, it sends `{ id, result: codexUserInputResult(answers) }` to the daemon.
    - When the TUI's own response to that `id` passes client to daemon, or `serverRequest/resolved` arrives, it closes the card.
    - It works the same in the cockpit and CLI processes. With no cockpit origin, it mirrors nothing.

- [ ] **Step 1: Live checks on Codex 0.172**, in a disposable trusted project. Record each answer, with its evidence, in `docs/managers/harness/codex.md`:
  1. Does `PreToolUse` fire for `request_user_input`, and does it carry `turn_id`?
  2. Does `Stop` carry `turn_id`, `last_assistant_message` and `stop_hook_active`?
  3. Does `SessionStart` fire after `/clear` and after compaction?
  4. Does a proxy-sent response close the TUI's question dialog?
  5. Does adding hook groups trigger Codex's hook-review prompt?

  If question 1 is no, the question check runs in the proxy: answer the request with an error carrying `reason`, and keep `pretool` unregistered. If question 3 is no for compaction, record it as a known gap; the turn-end reason still carries the mode line. If question 5 is yes, the docs in Task 12 say so.
- [ ] **Step 2: Write failing tests:**
  - `install adds the cezar PreToolUse and Stop groups and keeps user hooks; remove drops them`.
  - `pretool denies the first delivery question; stop pushes back once and allows when stop_hook_active`, run through `runTerminalCommand` with fixture payloads.
  - `session-start context contains the mode line`.
  - `the proxy mirrors a foreground requestUserInput, relays the cockpit answer, and closes the card when the TUI answers first`, using a fake daemon and fake client socket.
  - `a follow-up queued while the question waits is delivered after it resolves` (spec acceptance 8).
  - Contract-parity and route-inventory pass for the three routes.
- [ ] **Step 3: Run** `npm test -- packages/cezar/src/managers/codex-terminal-hooks.test.ts packages/cezar/src/managers/terminal-delivery.test.ts packages/cezar/src/server`. Expected: FAIL.
- [ ] **Step 4: Implement.** While a terminal question card is open, the manager screen shows "Waiting on you", reusing the open-card state.
- [ ] **Step 5: Run** the same tests and `npm test -- packages/cezar/src/managers`. Expected: PASS.
- [ ] **Step 6: Commit** `Check and mirror Codex manager questions and turn ends`.

### Task 10: Claude Code hooks and question mirroring

**Files:**
- Modify: `packages/cezar/src/managers/claude-screen.ts` (`claudeBridgeRequest` at `:27`, settings at about `:93`, `handle` at about `:196`)
- Modify: `packages/cezar/src/managers/claude-bridge.ts`
- Create: `docs/managers/harness/claude.md`
- Test: `packages/cezar/src/managers/claude-screen.test.ts` (it also covers the bridge; there is no separate bridge test file)

**Interfaces:**
- Consumes: `hookAdapter('claude')`, `questionCheck`, `turnEndCheck`, `syncFiles`, `openTerminalQuestion`, `closeTerminalQuestion`, `terminalRole`.
- Produces:
  - `claudeBridgeRequest` gains `{ action: 'pretool', ...actor, turnKey: string, questions: unknown }` and `{ action: 'stop-check', ...actor, turnKey: string, text: string }`. Replies use the existing `reply` shape plus `deny?: string`.
  - The settings add `PreToolUse: [{ matcher: 'AskUserQuestion', hooks: [hook('pretool')] }]`, and add `hook('stop-check')` to the existing `Stop` group.
  - `register` keeps returning `terminalRole(...)` for every `SessionStart` source, so `clear` and `compact` re-send the role and mode line.

- [ ] **Step 1: Spike on Claude Code 2.1.337:** how can a cockpit answer reach a waiting `AskUserQuestion`?
  - Option A: a `pretool` hook that blocks until either the cockpit or the terminal answers, then returns `updatedInput` with the answers.
  - Option B: deny with the cockpit answer as the reason, delivered through the existing inbox ticket.

  Keep whichever lets either surface answer and leaves the other closed. Record it in `docs/managers/harness/claude.md`.
- [ ] **Step 2: Write failing tests:**
  - `settings register PreToolUse for AskUserQuestion and stop-check in the Stop group`.
  - `stop-check pushes back once per turn even after an asyncRewake`.
  - `pretool denies the first delivery question with the owner's message`.
  - `a passed question becomes a card and the chosen answer path resumes the session`.
  - `register returns the role with the mode line for clear and compact sources`.
- [ ] **Step 3: Run** `npm test -- packages/cezar/src/managers/claude-screen.test.ts`. Expected: FAIL.
- [ ] **Step 4: Implement** the bridge actions, the `handle` branches, and the mechanism from Step 1.
- [ ] **Step 5: Run** the same tests and `npm test -- packages/cezar/src/managers packages/cezar/src/server`. Expected: PASS.
- [ ] **Step 6: Commit** `Check and mirror Claude manager questions and turn ends`.

### Task 11: OpenCode hooks

**Files:**
- Modify: `packages/cezar/src/managers/opencode-admission-plugin.ts`, `packages/cezar/src/managers/opencode-screens.ts`
- Create: `docs/managers/harness/opencode.md`
- Test: `packages/cezar/src/managers/opencode-terminal.test.ts`

**Interfaces:**
- Consumes: `hookAdapter('opencode')`, `questionCheck`, `turnEndCheck`.
- Produces: whichever of these OpenCode 2.3.2's plugin API supports.
  - A before-tool hook on its question tool that throws `reason`.
  - An idle hook that runs `turnEndCheck` and, on push back, sends one follow-up through the existing screen delivery.

- [ ] **Step 1: Live check:** which plugin hooks does 2.3.2 offer for tool calls and idle sessions, and what is its question tool named? The current plugin only uses `session.hook('prompt')`. Record the answers. A hook that doesn't exist is recorded as a gap, not faked.
- [ ] **Step 2: Write failing tests** for each supported hook: `the first delivery question throws the owner's message`, and `an idle turn waiting on the client gets one follow-up`.
- [ ] **Step 3: Run** `npm test -- packages/cezar/src/managers/opencode-terminal.test.ts`. Expected: FAIL.
- [ ] **Step 4: Implement.**
- [ ] **Step 5: Run** the tests and `npm test -- packages/cezar/src/managers`. Expected: PASS.
- [ ] **Step 6: Commit** `Check OpenCode manager questions and turn ends`.

### Task 12: Docs, the full gate and live acceptance

**Files:**
- Modify: `docs/site/content/docs/03-features/tasks-and-sessions/managers.mdx`
- Modify: `AGENTS.md` (the managers routing row: plan and note files, hooks, native skills)
- Modify: `docs/superpowers/plans/2026-12-03-terminal-first-managers.md` (release evidence)

- [ ] **Step 1: Update the docs.** Cover plan and note files, intake and escalation, native skills, and the hook-review prompt if Task 9 found one. Run `npm run docs:check`. Expected: `Checked … pages`.
- [ ] **Step 2: Run the full gate:** `npm run typecheck`, `npm test`, `npm run test:unit`, `npm run build`, `npm run test:package`. Expected: all pass, with app-detection timeouts passing on the Linux-only PATH.
- [ ] **Step 3: Run spec acceptance cases 1 to 9 live.** Use Claude Code in a disposable project, and QDTS for case 9. Run Codex after its usage limit resets on 2026-12-11. Record each result and its evidence in the terminal-first plan's release evidence.
- [ ] **Step 4: Commit** `Document manager plan files and record acceptance`.
