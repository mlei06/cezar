# Manager Skills, Native Plans and Client Questions Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give a terminal manager a shared client and manager framing, `client-intake` and `escalate-to-client` skills, markdown plan and note files, native manager skills, and question and turn-end checks that keep it from stalling on the client during delivery.

**Architecture:** Plan and note markdown files live in `<root>/.ai/cezar/{plans,notes}/`. `ProjectManagerRecords` derives its records from them under its existing file lock, so the files are what the manager edits and the records stay Cezar's state. Hooks read plan status straight from local files and share one decision module (`escalation-check.ts`). Thin per-harness adapters translate Codex, Claude Code and OpenCode hook payloads and responses.

**Tech Stack:** TypeScript (strict ESM, Node 24), zod, vitest, Codex 0.172 hooks and app-server proxy, Claude Code hooks via the claude-bridge, OpenCode plugins.

**Spec:** `docs/superpowers/specs/2026-12-05-manager-native-skills-and-plans-design.md`

## Global Constraints

- Targets the long-running terminal session only. Background (non-terminal) manager turns stay exactly as they are.
- Run tools with `PATH=/home/mlei4/.nvm/versions/node/v24.21.0/bin:$PATH`. Run vitest through `npm test -- <path>`, never `npx vitest`. Use `PATH=/home/mlei4/.nvm/versions/node/v24.21.0/bin:/usr/local/bin:/usr/bin:/bin` when app-detection tests time out.
- Every API shape is a zod schema in `packages/contract` with an inferred type. Routes are chained links validated by the middleware in `src/server/validators.ts`.
- A new state path under `.ai/cezar/` goes into `DATA_GITIGNORE_ENTRIES` in the same commit.
- Plan statuses: `draft`, `approved`, `done`, `withdrawn`. Plan path `<root>/.ai/cezar/plans/<plan-id>.md`. The plan ID is the file name. Note path `<root>/.ai/cezar/notes/<note-id>.md`.
- Cezar never writes a plan or note file.
- Mode line copy, verbatim: `No plan is approved. You are planning with the client.` and `Plans <ids> are approved. You are delivering them. New work from the client goes through intake.` Format `<ids>` as backticked IDs joined by `, `.
- The owner's message in spec section 9 is used verbatim as `ESCALATION_MESSAGE`.
- Every hook fails open: unreadable input or files means allow.
- At most one push back per turn per check.
- The skill description prefix is `For this project's Cezar manager only: `.
- Keep the terminal role roughly the length set in `fc5abc16`. Comments are one or two lines on why.
- Credit Firstmate `23e5584714e6765cc223a1740d385d0e85f8ad8e` (MIT) wherever its logic or tests are carried over.

## Review Focus

1. **A malformed plan file:** no `Status:` line, an unknown status, or a duplicate step ID. Expect the existing record to stay unchanged, sync to skip that file, and session context to name the file and the problem. Test in Task 3.
2. **A plan file deleted or renamed after approval.** Expect the record to stay, never silently withdrawn, and session context to report the missing file. Test in Task 3.
3. **A hook runs while the cockpit is down, or `records.json` is missing or corrupt.** Expect the check to read only files and to allow the question or turn end. Test in Task 7.
4. **The same question asked again in the next turn, or reworded within one turn.** Expect at most one push back per turn and never a trap. Test in Task 7.
5. **Two cockpits sharing `~/.cezar` (4317 and 4321) sync the same files at once.** Expect one record per file and no lost revision. Test in Task 3.

---

### Task 1: Contract and gitignore for plan files

**Files:**
- Modify: `packages/contract/src/manager-records.ts`
- Modify: `packages/cezar/src/data-gitignore.ts:16-30`
- Test: `packages/contract/src/manager-records.test.ts` (create if missing), `packages/cezar/src/data-gitignore.test.ts`

**Interfaces:**
- Produces:
  - `managerPlanSchema.status` gains `'draft'`.
  - The step state enum gains `'awaiting-verification'`.
  - Plans gain an optional `file: string`, the path relative to the data dir, such as `plans/crit-search.md`.
  - Notes gain an optional `file: string`.
  - `DATA_GITIGNORE_ENTRIES` includes `'plans/'` and `'notes/'`.

- [ ] **Step 1: Write failing tests.** In `manager-records.test.ts`, add `it('accepts a draft plan backed by a file')`: parse a plan with `status: 'draft'`, `file: 'plans/x.md'`, and one step with `state: 'awaiting-verification'`, then expect success. Also add `it('still parses a plan without a file')`. In `data-gitignore.test.ts`, assert that the entries contain `'plans/'` and `'notes/'`.
- [ ] **Step 2: Run** `npm test -- packages/contract/src/manager-records.test.ts packages/cezar/src/data-gitignore.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the schema fields and the gitignore entries. Make `file` optional so old records parse.
- [ ] **Step 4: Run** the same tests, plus `npm test -- packages/cezar/src/managers packages/web/src/routes/manager`, then `npm run typecheck`. Expected: PASS. Fix web code that switches exhaustively on plan status or step state (`manager-records.tsx`): a draft shows as "Draft" and an awaiting step shows as "Awaiting check".
- [ ] **Step 5: Commit** `Add draft plans, awaiting-verification steps and file links to manager records`.

### Task 2: Plan and note file parsers

**Files:**
- Create: `packages/cezar/src/managers/plan-file.ts`
- Create: `packages/cezar/src/managers/plan-file.test.ts`

**Interfaces:**
- Produces:
  - `type PlanFileStatus = 'draft' | 'approved' | 'done' | 'withdrawn'`
  - `interface PlanFileStep { id: string; title: string; checked: boolean }`
  - `interface ParsedPlanFile { id: string; title: string; status: PlanFileStatus; approval?: string; goal?: string; prerequisites: string[]; steps: PlanFileStep[]; decisions: string[]; finishInFlight?: boolean }`
  - `function parsePlanFile(text: string, fileName: string): ParsedPlanFile | { error: string }`
  - `interface ParsedNoteFile { id: string; title: string; body: string; planId?: string }`
  - `function parseNoteFile(text: string, fileName: string): ParsedNoteFile | { error: string }`

- [ ] **Step 1: Write failing tests:**
  - `parses the spec's plan shape`: use the block from spec section 4 with two steps, one `- [x]`. Expect `status`, the step IDs `build-report` and `publish`, and `checked` values `[false, true]`.
  - `rejects a missing or unknown status`: expect `{ error }` naming the line.
  - `rejects duplicate step IDs`: expect `{ error }`.
  - `reads withdrawal finishing`: a `Finish running work: yes` line under `Status: withdrawn` sets `finishInFlight: true`; `no` or absent sets `false`.
  - `parses a note`: `# Title`, a body, and `Plan: crit-search`.
  - `takes the ID from the file name`: `crit-search.md` gives `crit-search`. A name outside `[a-z0-9-]{1,80}` gives `{ error }`.
- [ ] **Step 2: Run** `npm test -- packages/cezar/src/managers/plan-file.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement both parsers.** Use line-based parsing on `## ` headings. A step line is `- [ ] <id>: <rest>` or `- [x] <id>: <rest>`. The title is the step text up to the first `. Needs:` or the end of the line.
- [ ] **Step 4: Run** the tests. Expected: PASS.
- [ ] **Step 5: Commit** `Parse manager plan and note files`.

### Task 3: Derive records from plan and note files

**Files:**
- Create: `packages/cezar/src/managers/plan-files.ts`
- Modify: `packages/cezar/src/managers/records.ts` (`list`, `apply`, `applyRecord`)
- Test: `packages/cezar/src/managers/plan-files.test.ts`

**Interfaces:**
- Consumes: `parsePlanFile`, `parseNoteFile` (Task 2); the schema fields from Task 1.
- Produces:
  - `function resolvePlanFileOwner(root: string): string | undefined`. It returns the ID of the manager eligible to own the project's terminal: autonomous, exactly one project, write access. It uses the same eligibility as `scopedTerminalOwner` and reads the registry and `ManagerStore` synchronously.
  - `interface PlanFileProblem { file: string; error: string }`
  - `ProjectManagerRecords.syncFiles(ownerId: string): PlanFileProblem[]`, called inside the existing lock by `list()` and `apply()` whenever an owner resolves.
  - `ProjectManagerRecords.problems(): PlanFileProblem[]`, the result of the last sync.

- [ ] **Step 1: Write failing tests** in `plan-files.test.ts` against a temporary data dir:
  - `creates a draft record from a new file`: expect one plan with `status: 'draft'` and `file: 'plans/a.md'`.
  - `activates on approval`: changing the file to `approved` gives an active plan, the revision goes up, and history shows a `file-sync` entry.
  - `maps checked steps to done`: no evidence is required for file-backed steps; the default evidence is `Checked in plans/a.md`.
  - `done and withdrawn`: `done` gives status `done`, and `withdrawn` gives status `withdrawn` with `finishInFlight`.
  - `the file wins on shown fields`: `apply(update-plan, objective)` on a file-backed plan throws `ManagerRecordError` 409 with a message containing `edit plans/a.md`. `wait-for-credential` still succeeds.
  - `creates a note record from a note file and keeps read receipts`.
  - `keeps the record when the file is malformed` (Review Focus 1): `problems()` names the file.
  - `keeps the record when the file disappears` (Review Focus 2): `problems()` reports `missing`.
  - `two syncs at once write one record` (Review Focus 5): run two `ProjectManagerRecords` instances on one dir with `Promise.all`; expect one plan.
- [ ] **Step 2: Run** `npm test -- packages/cezar/src/managers/plan-files.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `plan-files.ts` and wire it into `records.ts`.
  - Map file fields to records: `objective` from the title, `acceptance` from **Goal and success**, plus `prerequisites`, `decisions` and `steps`.
  - In `applyRecord`, refuse JSON commands that change a file-backed plan's objective, acceptance, status or steps. `wait-for-credential`, `retry-connection` and task links stay allowed.
- [ ] **Step 4: Run** the tests, then `npm test -- packages/cezar/src/managers`. Expected: PASS.
- [ ] **Step 5: Commit** `Derive manager plan and note records from markdown files`.

### Task 4: Link tasks to plan steps and give workers the plan path

**Files:**
- Modify: `packages/cezar/src/managers/engine.ts` (`createTask` at about `:4432`, `postTaskEvent` at about `:2904`)
- Modify: `packages/cezar/src/managers/records.ts`
- Test: `packages/cezar/src/managers/plan-step-link.test.ts`

**Interfaces:**
- Consumes: `syncFiles`, plus the `file` and `'awaiting-verification'` fields (Tasks 1 and 3).
- Produces:
  - `function planStepOf(requestId: string | undefined): { planId: string; stepId: string } | undefined`, which splits on the last `.`.
  - `ProjectManagerRecords.linkStep(managerId: string, planId: string, stepId: string, runId: string, settled: boolean): void`

- [ ] **Step 1: Write failing tests:**
  - `a request ID names a plan step`: `planStepOf('crit-search.build-report')`. A plain request ID gives `undefined`.
  - `starting a task links it to the step`: an engine test with a file-backed plan. `createTask` with `requestId: 'a.s1'` adds the run to step `s1`'s `taskIds` and sets the step `in-progress`.
  - `the worker brief carries the plan path`: the dispatched task text ends with `Plan: <abs path to plans/a.md>. Your step is s1. Read the plan first.`
  - `a settled task leaves its step awaiting verification`: after `postTaskEvent` with a done state, the step is `awaiting-verification`, not `done`.
- [ ] **Step 2: Run** `npm test -- packages/cezar/src/managers/plan-step-link.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - In `createTask`, after `composed`, append the brief line when the step resolves to a file-backed plan.
  - In `postTaskEvent`, call `linkStep(..., settled = true)` for a terminal task state when `run.startedByManager.requestId` names a step.
- [ ] **Step 4: Run** the tests and `npm test -- packages/cezar/src/managers`. Expected: PASS.
- [ ] **Step 5: Commit** `Link manager tasks to plan steps and hand workers the plan file`.

### Task 5: Mode line and plan state for hooks

**Files:**
- Create: `packages/cezar/src/managers/plan-mode.ts`
- Test: `packages/cezar/src/managers/plan-mode.test.ts`

**Interfaces:**
- Consumes: `parsePlanFile` (Task 2); `PlanFileProblem` (Task 3).
- Produces:
  - `interface PlanMode { approved: string[]; jsonOnly: string[]; problems: PlanFileProblem[] }`
  - `function readPlanMode(dataDir: string, managerId: string): PlanMode`. It reads `plans/*.md` and `manager-records/records.json` directly and never touches the cockpit. Active JSON-only plans count as approved and are also listed in `jsonOnly`.
  - `function modeLine(mode: PlanMode): string`, using the exact copy from Global Constraints.

- [ ] **Step 1: Write failing tests:**
  - `no plans means planning`: expect the exact planning line.
  - `approved files and JSON-only active plans mean delivering`: expect `` Plans `a`, `legacy-id` are approved. You are delivering them. New work from the client goes through intake. ``
  - `drafts do not count`.
  - `missing or corrupt records.json reads as no JSON plans` (Review Focus 3).
- [ ] **Step 2: Run** `npm test -- packages/cezar/src/managers/plan-mode.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `readPlanMode` and `modeLine`.
- [ ] **Step 4: Run** the tests. Expected: PASS.
- [ ] **Step 5: Commit** `Read the manager's plan mode from local files`.

### Task 6: Shared framing, skills and the terminal role

**Files:**
- Create: `packages/cezar/manager-skills/client-intake/SKILL.md`, `packages/cezar/manager-skills/escalate-to-client/SKILL.md`
- Delete: `packages/cezar/manager-skills/resolve-task-question/`
- Modify: `packages/cezar/manager-skills/{manage-project,verify-task-result,recover-task,manage-harness}/SKILL.md`
- Modify: `packages/cezar/src/managers/prompts.ts` (`full` branch only), `packages/cezar/src/managers/terminal-cli.ts` (`terminalRole`)
- Test: `packages/cezar/src/managers/manager-skills.test.ts`, `packages/cezar/src/managers/terminal-registration.test.ts`

**Interfaces:**
- Consumes: `readPlanMode`, `modeLine` (Task 5); `problems()` (Task 3).
- Produces:
  - `export const MANAGER_FRAMING: string` in `prompts.ts`, holding the spec section 1 text.
  - `terminalRole(project, toolPath)` output contains, in order: `MANAGER_FRAMING`, the existing role body without its skill path list, a charter pointer to `.ai/project.md`, the mode line, each approved plan's absolute file path, a request to write files for `jsonOnly` plans, and any plan file problems.

- [ ] **Step 1: Write failing tests:**
  - `every bundled skill opens with the framing`: for each `manager-skills/*/SKILL.md`, the body after the frontmatter starts with `MANAGER_FRAMING`.
  - `every bundled description starts with the manager prefix`.
  - `resolve-task-question is no longer bundled`, while a user override with that name still loads.
  - In `terminal-registration.test.ts`, `the role states the mode and plan paths`: a project with an approved plan file has a role containing the delivering line and the plan path. A fresh project contains the planning line. Neither contains `Procedures at`.
  - `the role stays short`: the fresh role is at most 110% of its length at `fc5abc16`. Record the measured baseline in the test.
- [ ] **Step 2: Run** `npm test -- packages/cezar/src/managers/manager-skills.test.ts packages/cezar/src/managers/terminal-registration.test.ts`. Expected: FAIL.
- [ ] **Step 3: Write the skills.**
  - `client-intake` follows spec section 2 steps 1 to 7, including the deployment-credential example.
  - `escalate-to-client` follows spec section 3: the backup sequence, the Firstmate-derived list of what goes to the client with a credit link, and worker answers through `task answer`.
  - Trim `manage-project` to delegation plus plan-file use.
  - `verify-task-result` asks for a browser walkthrough with a screenshot per step, saved as task files.
  - Apply `~/.codex/skills/technical-writing`.
  - Update `terminalRole`.
- [ ] **Step 4: Run** the tests and `npm test -- packages/cezar/src/managers`. Expected: PASS. Update snapshot-style tests that pinned old skill text.
- [ ] **Step 5: Commit** `Add client intake and escalation skills with shared manager framing`.

### Task 7: Escalation decisions shared by every adapter

**Files:**
- Create: `packages/cezar/src/managers/escalation-check.ts`
- Test: `packages/cezar/src/managers/escalation-check.test.ts`

**Interfaces:**
- Consumes: `readPlanMode`, `modeLine` (Task 5).
- Produces:
  - `export const ESCALATION_MESSAGE: string`, the spec section 9 text, verbatim.
  - `type CheckDecision = { allow: true } | { allow: false; reason: string }`. The `reason` is `modeLine + '\n\n' + ESCALATION_MESSAGE`.
  - `function questionCheck(input: { dataDir: string; managerId: string; stateDir: string; turnKey: string }): CheckDecision`. It denies the first question of a turn while a plan is approved, and allows later ones in that turn. The state lives in `<stateDir>/escalation-<turnKey>.json`.
  - `function turnEndCheck(input: { dataDir: string; managerId: string; stateDir: string; turnKey: string; lastMessage: string | undefined }): CheckDecision`. It pushes back once per turn when a plan is approved and `waitsOnClient(lastMessage)`.
  - `function waitsOnClient(text: string | undefined): boolean`. True when the final paragraph ends with `?`, or asks the client to provide, confirm, approve or decide.

- [ ] **Step 1: Write failing tests**, adapting `firstmate/tests/fm-turnend-guard.test.sh` cases with a credit comment:
  - `planning allows questions`.
  - `delivery denies the first question with the owner's message`, then `allows the repeat in the same turn`.
  - `a new turn gets one more push back` (Review Focus 4).
  - `turn end pushes back once when waiting`, and `allows the second stop`.
  - `turn end allows a final report that waits on nothing`.
  - `missing state dir or records still decide from files, and unreadable input allows` (Review Focus 3).
  - `waitsOnClient` table: "Should I proceed?" is true. "Could you confirm the region before I continue." is true. "Deployed and verified at 14:02." is false.
- [ ] **Step 2: Run** `npm test -- packages/cezar/src/managers/escalation-check.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** with atomic state writes. Prune state files older than 24 hours on each call.
- [ ] **Step 4: Run** the tests. Expected: PASS.
- [ ] **Step 5: Commit** `Decide manager question and turn-end checks from plan state`.

### Task 8: Harness adapter interface and native skills at enrollment

**Files:**
- Create: `packages/cezar/src/managers/harness-adapter.ts`
- Modify: `packages/cezar/src/managers/terminal-cli.ts` (`configureTerminalHook`)
- Modify: `packages/cezar/src/managers/manager-skills.ts`
- Test: `packages/cezar/src/managers/harness-adapter.test.ts`, `packages/cezar/src/managers/terminal-registration.test.ts`

**Interfaces:**
- Consumes: `questionCheck`, `turnEndCheck` (Task 7); `provisionManagerSkills`; `excludeFromGit` from `skills-remote.ts`.
- Produces:
  - `type HarnessId = 'codex' | 'claude' | 'opencode'`
  - `interface HookReply { exitCode: number; stdout?: string; stderr?: string }`
  - `interface HarnessHookAdapter { readonly harness: HarnessId; questionTurnKey(payload: unknown): string | undefined; turnEnd(payload: unknown): { turnKey: string; lastMessage?: string } | undefined; reply(decision: CheckDecision): HookReply }`
  - `function hookAdapter(harness: HarnessId): HarnessHookAdapter`
  - `function unlinkManagerSkills(workdir: string): void`

  Codex and Claude reply with exit code 2 and the reason on stderr to deny. OpenCode returns a reply its plugin turns into a thrown error or a follow-up. A bad payload gives `undefined`, and the caller allows.
- [ ] **Step 1: Write failing tests:**
  - `codex and claude deny with exit 2 and the reason on stderr`.
  - `a payload without session or turn fields reads as undefined`.
  - `the claude turn key ignores stop_hook_active`: two Stop payloads in one Claude turn after an `asyncRewake` give the same key. Use the transcript-derived turn key, following Firstmate's cooperative mode.
  - `enrollment links the manager skills and keeps them out of git`: after `configureTerminalHook(root, 'install')` in a git repo, `.claude/skills/client-intake` and `.agents/skills/client-intake` are symlinks, and `git status --porcelain` is empty for them. After `'remove'`, they are gone.
- [ ] **Step 2: Run** `npm test -- packages/cezar/src/managers/harness-adapter.test.ts packages/cezar/src/managers/terminal-registration.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** On install, call `provisionManagerSkills(root)` and `excludeFromGit(root, '/.claude/skills/<name>')` plus the `.agents` equivalent for each skill. On remove, call `unlinkManagerSkills(root)`.
- [ ] **Step 4: Run** the tests. Expected: PASS.
- [ ] **Step 5: Commit** `Add the manager harness hook adapter and link manager skills at enrollment`.

### Task 9: Codex hooks and question mirroring

**Files:**
- Modify: `packages/cezar/src/managers/terminal-cli.ts` (`configureTerminalHook`, `runTerminalCommand`, `emitContext`)
- Modify: `packages/cezar/src/managers/terminal-hook.ts` (`hookCommand`, `hasTerminalHook`)
- Modify: `packages/cezar/src/managers/codex-terminal-launch.ts`
- Modify: `packages/cezar/src/core/codex-app-server-runner.ts`: export the `requestUserInput` mapping at about `:898` as `codexQuestionsOf(params: unknown)`
- Modify: `packages/cezar/src/managers/engine.ts`: terminal native question cards
- Test: `packages/cezar/src/managers/codex-terminal-hooks.test.ts`, `packages/cezar/src/managers/terminal-delivery.test.ts`

**Interfaces:**
- Consumes: `hookAdapter('codex')`, `questionCheck`, `turnEndCheck`, `terminalRole`; the existing `AskMessage` with `nativeQuestion: true`.
- Produces:
  - CLI subcommands `manager terminal pretool` and `manager terminal stop`, which read the hook payload on stdin.
  - `.codex/hooks.json` gains a cezar-owned `PreToolUse` group with matcher `request_user_input` and a `Stop` group.
  - `ManagerEngine.openTerminalQuestion(id: string, request: { requestId: string; questions: ManagerAsk['questions'] }, answer: (answers: unknown) => void): void`
  - `ManagerEngine.closeTerminalQuestion(id: string, requestId: string): void`

- [ ] **Step 1: Verify with live Codex 0.172** in a disposable trusted project:
  - Does `PreToolUse` fire for `request_user_input`?
  - Does `SessionStart` fire on `/clear` and after compaction, and with what `source` value?

  Record the results in `docs/managers/harness/codex.md` (create it): version, mechanism and evidence. If `PreToolUse` does not fire, the question check runs in the proxy: deny by answering the server request with the reason as an error the model sees. Pick that branch in Step 3.
- [ ] **Step 2: Write failing tests:**
  - `install adds cezar PreToolUse and Stop hooks and keeps user hooks`.
  - `pretool denies the first delivery question` and `stop pushes back once`. Run both through `runTerminalCommand` with fixture payloads and a temp data dir.
  - `session start context includes the mode line on clear and compact sources`.
  - `the proxy turns a foreground requestUserInput into a card, sends the cockpit answer as the JSON-RPC response, and closes the card when serverRequest/resolved arrives first`. Use a fake daemon socket.
  - `a worker report that arrives while the question waits reaches the session after the answer` (spec acceptance 8): delivery holds until the request resolves.
- [ ] **Step 3: Run** `npm test -- packages/cezar/src/managers/codex-terminal-hooks.test.ts packages/cezar/src/managers/terminal-delivery.test.ts`. Expected: FAIL.
- [ ] **Step 4: Implement.**
  - The proxy watches daemon frames for `item/tool/requestUserInput` on the foreground thread, maps them with `codexQuestionsOf` and calls `openTerminalQuestion`.
  - A cockpit answer sends `{ id, result }` to the daemon.
  - `serverRequest/resolved` calls `closeTerminalQuestion`.
  - The manager screen shows "Waiting on you" while a terminal question card is open. Reuse the existing open-card state.
- [ ] **Step 5: Run** the tests and `npm test -- packages/cezar/src/managers packages/cezar/src/server/terminal-routes.test.ts`. Expected: PASS.
- [ ] **Step 6: Commit** `Check and mirror Codex manager questions and turn ends`.

### Task 10: Claude Code hooks and question mirroring

**Files:**
- Modify: `packages/cezar/src/managers/claude-screen.ts` (settings at about `:93`)
- Modify: `packages/cezar/src/managers/claude-bridge.ts`
- Modify: the server's `/workspace/managers/:id/claude-bridge` route and its contract schema (`ClaudeBridgeRequest`)
- Test: `packages/cezar/src/managers/claude-screen.test.ts` (or the existing Claude bridge test file)

**Interfaces:**
- Consumes: `hookAdapter('claude')`, `questionCheck`, `turnEndCheck`, `openTerminalQuestion`, `closeTerminalQuestion`.
- Produces:
  - Bridge actions `pretool` and `stop-check`.
  - Settings gain `PreToolUse: [{ matcher: 'AskUserQuestion', hooks: [hook('pretool')] }]`. The existing `Stop` hook list runs `stop-check` before `wait`.

- [ ] **Step 1: Spike** answering `AskUserQuestion` from the cockpit on Claude Code 2.1.337. Try a blocking `PreToolUse` hook that returns `updatedInput` with answers while the terminal dialog is also open. Then try denying with the client's answer as the reason, delivered through the existing inbox. Keep whichever lets either surface answer and leaves the other closed. Record the result in `docs/managers/harness/claude.md`.
- [ ] **Step 2: Write failing tests:**
  - `claude settings register PreToolUse for AskUserQuestion and run stop-check before wait`.
  - `stop-check pushes back once per turn even when stop_hook_active is true after an asyncRewake`.
  - `pretool denies the first delivery question with the owner's message`.
  - `a passed question becomes a card and the chosen answer path resumes the session`.
  - `session start on clear and compact re-sends the role with the mode line`: the bridge `register` action returns `terminalRole` output for `source` values `clear` and `compact`.
- [ ] **Step 3: Run** the Claude tests. Expected: FAIL.
- [ ] **Step 4: Implement** the bridge actions, the route branches (schema first in `packages/contract`), and the mechanism from Step 1.
- [ ] **Step 5: Run** the tests and `npm test -- packages/cezar/src/managers packages/cezar/src/server`. Expected: PASS.
- [ ] **Step 6: Commit** `Check and mirror Claude manager questions and turn ends`.

### Task 11: OpenCode hooks

**Files:**
- Modify: `packages/cezar/src/managers/opencode-admission-plugin.ts`, `packages/cezar/src/managers/opencode-screens.ts`
- Test: the existing OpenCode plugin test file

**Interfaces:**
- Consumes: `hookAdapter('opencode')`, `questionCheck`, `turnEndCheck`.
- Produces: `tool.execute.before` for OpenCode's question tool runs `questionCheck`. The idle event runs `turnEndCheck` and, on push back, sends one follow-up message through the existing screen delivery.

- [ ] **Step 1: Write failing tests:** `the plugin throws the owner's message on the first delivery question`, and `an idle turn waiting on the client gets one follow-up`.
- [ ] **Step 2: Run** them. Expected: FAIL.
- [ ] **Step 3: Implement.** Record the mechanism and version in `docs/managers/harness/opencode.md`.
- [ ] **Step 4: Run** the tests and `npm test -- packages/cezar/src/managers`. Expected: PASS.
- [ ] **Step 5: Commit** `Check OpenCode manager questions and turn ends`.

### Task 12: Docs, validation and live acceptance

**Files:**
- Modify: `docs/site/content/docs/03-features/tasks-and-sessions/managers.mdx`
- Modify: `AGENTS.md` (managers routing row: plan files, hooks)
- Modify: `docs/superpowers/plans/2026-12-03-terminal-first-managers.md` (release evidence paragraph)

- [ ] **Step 1: Update docs.** Cover plan and note files, the intake and escalation behavior, and native skills. Run `npm run docs:check`. Expected: `Checked … pages`.
- [ ] **Step 2: Run the full gate:** `npm run typecheck`, `npm test`, `npm run test:unit`, `npm run build`, `npm run test:package`. Expected: all pass. App-detection timeouts must pass on the Linux-only PATH.
- [ ] **Step 3: Run spec acceptance cases 1 to 9 live** on Claude Code in a disposable project and on QDTS for case 9. Run Codex after its usage limit resets on 2026-12-11. Record each result with its evidence in the terminal-first plan's release evidence.
- [ ] **Step 4: Commit** `Document manager plan files and record acceptance`.
