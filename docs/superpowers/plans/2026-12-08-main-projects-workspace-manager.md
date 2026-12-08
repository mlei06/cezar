# Main projects, the workspace manager and manager messages: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every manager runs its terminal in its main project with its other projects as extra folders. An always-present Workspace manager lives in `~/cezar/workspace` and replaces the workspace operator. Managers can message and start each other.

**Architecture:** A single pure helper, `managerHome`, replaces every "exactly one project" check at the terminal sites. The workspace manager is an ordinary manager record with `workspace: true` and a home folder outside the project registry. Manager-to-manager messages reuse the client `send` path with an origin field, and replies return through the existing follow-up queue.

**Tech Stack:** Strict TypeScript ESM, Hono and zod (`packages/contract`), vitest, React 19 with TanStack Query (`packages/web`).

**Spec:** `docs/superpowers/specs/2026-12-07-main-projects-workspace-manager-design.md`. Read it before each task.

## Global Constraints

- Every request and response shape is a zod schema in `packages/contract`. Routes are chained into `managersRoutes` (`server.ts` ~10748) and validated as middleware. Every route is under `/api/v1`. A new or removed route updates `BACKWARD_COMPATIBILITY.md` §2, or `bc-route-inventory.test.ts` fails.
- New contract fields are optional, so old `~/.cezar` records still parse.
- `CEZ_WORKSPACE_MANAGER=0` turns the workspace manager off, and so does `CEZ_MANAGERS=0`. Both go in `.env.example` and `docs/reference.md`, in the same commit that adds the code.
- The workspace folder is `~/cezar/workspace`, overridable by `CEZ_WORKSPACE_DIR`. It is created on demand, is not a git repository, and is never registered as a project.
- Never write into `~/.claude` or `~/.codex`. Never edit `~/.claude/settings.json`.
- Caller identity comes from the `CEZ_MANAGER_ID` in the tool's URL path. There is no per-manager secret.
- Fixed copy:
  - terminal prefix from the workspace manager: `From the Workspace manager, acting for the client:`
  - terminal prefix from another manager: `From the <name> manager (not the client):`
  - chat chip: `From <name>`
  - decided card: `Approved by Workspace` or `Rejected by Workspace`
- Run tools with `PATH=/home/mlei4/.nvm/versions/node/v24.21.0/bin:/usr/local/bin:/usr/bin:/bin`. Run tests only through `npm test -- <path>`.
- Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **A manager whose main project is missing or read-only.** It must get no terminal and a clear waiting reason, not a crash and not a terminal in another project. Task 1 adds a test.
2. **Detaching or unticking the main project.** It must be refused with a message saying to change the main project first, never silently promoting the next project. Task 4 adds a test.
3. **Two managers sharing a main project.** Exactly one owns the terminal, and the other's `connect-terminal` names the owner. Task 1 tests the choice and Task 2 tests the route.
4. **A message to a manager whose terminal is closed or waiting on a question.** It queues through `send`, and its reply still comes back once answered. Task 8 adds a test.
5. **`~/cezar/workspace` deleted while Cezar runs.** The next launch recreates it, and plan records show the files as gone without an error. Task 6 adds a test.

---

### Task 1: `managerHome` and terminal-owner selection

**Files:**
- Create: `packages/cezar/src/managers/home.ts`
- Create: `packages/cezar/src/managers/home.test.ts`
- Modify: `packages/cezar/src/paths.ts` (add `workspaceDir`)
- Modify: `packages/contract/src/managers.ts` (`managerSchema`: add `workspace: z.boolean().optional()`)

**Interfaces:**
- Produces:
  - `workspaceDir(env?: NodeJS.ProcessEnv): string`. Returns `CEZ_WORKSPACE_DIR`, else `join(homedir(), 'cezar', 'workspace')`. It goes through the same home resolution `paths.ts` uses.
  - `type ManagerHome = { root: string; projectId?: string; extraRoots: string[] }`
  - `managerHome(manager: Manager, projects: readonly { id: string; root: string; status?: string }[]): ManagerHome | undefined`
  - `mainProjectId(manager: Manager): string | undefined`. Returns `projects[0]` when the list is not `'all'`.
  - `terminalOwner(projectId: string, managers: readonly Manager[], current?: string): Manager | undefined`. Candidates are active, autonomous managers whose main project is `projectId` with write access. It returns `current` if `current` is a candidate, otherwise the oldest by `createdAt`.
  - `ensureWorkspaceDir(): Promise<string>`. It runs `mkdir -p` and returns the path.
- Rules for `managerHome`:
  - The workspace manager gets `{ root: workspaceDir(), extraRoots: [] }`.
  - A manager with `'all'` and no workspace flag gets `undefined`.
  - Otherwise the main project must be registered and available, with `managerAccessOf(manager, id) === 'write'`. Its `extraRoots` are the other listed projects' roots that are registered and available, in list order, excluding the main root.

- [ ] **Step 1: Write the failing tests** in `home.test.ts`:
  - `one project → root of it, no extras`
  - `main project with three others → extraRoots in list order, missing project skipped`
  - `workspace manager → workspaceDir(), no projectId, no extras`
  - `read-only main project → undefined`
  - `unregistered or missing main project → undefined`
  - `'all' non-workspace → undefined`
  - `terminalOwner keeps current owner; else oldest createdAt; ignores inactive and non-autonomous`
  - `workspaceDir honours CEZ_WORKSPACE_DIR`
- [ ] **Step 2:** Run `npm test -- packages/cezar/src/managers/home.test.ts`. Expected: FAIL, the module is not found.
- [ ] **Step 3:** Implement the helpers above. Add the contract field.
- [ ] **Step 4:** Run the same test, then `npm run typecheck`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(managers): managerHome and terminal owner selection`.

### Task 2: Route every terminal site through the home

**Files:**
- Modify: `packages/cezar/src/managers/terminal-cli.ts:43-60` (`terminalProject`), `:161` (`terminalRole`)
- Modify: `packages/cezar/src/managers/plan-files.ts:25-31` (`resolvePlanFileOwner`)
- Modify: `packages/cezar/src/managers/terminal-delivery.ts:25-32` (`scopedTerminalOwner`)
- Modify: `packages/cezar/src/managers/claude-registration.ts:14-23`, `claude-screen.ts:175` (`matches`)
- Modify: `packages/cezar/src/managers/opencode-screens.ts:59-62,88-92`
- Modify: `packages/cezar/src/managers/engine.ts:1931` (`send` launching), `:2313` (`runFactoryReport`), `:990` and `:5178` (owner lookups)
- Modify: `packages/cezar/src/server/server.ts:10575` (`screenProject`), `:10977` (first-chat auto-connect), `:10641`
- Test: `packages/cezar/src/managers/terminal-registration.test.ts`, `terminal-delivery.test.ts`, `claude-screen.test.ts`, `plan-files.test.ts`, `engine.test.ts`, `packages/cezar/src/server/terminal-routes.test.ts`

**Interfaces:**
- Consumes: `managerHome`, `terminalOwner` and `mainProjectId` from Task 1.
- Produces:
  - `terminalProject(cwd, mode?)` returns `{ root, config, project: ProjectEntry | undefined, manager, dir, home: ManagerHome } | undefined`.
  - The manager is the one whose home root equals `realpath(cwd)`: for a project folder, the `terminalOwner` of that project; for `workspaceDir()`, the workspace manager.
  - The `.git` worktree check runs only when `home.projectId` is set.
  - `project` is `undefined` for the workspace home. Callers that need a project id read `home.projectId`.
  - `screenProject(id)` returns `{ manager, root, configured }` with `root = managerHome(...)?.root`.

- [ ] **Step 1: Write the failing tests**
  - `terminal-registration.test.ts`:
    - `terminalProject resolves a four-project manager from its main project folder`
    - `terminalProject does not resolve that manager from a secondary project folder`
    - `two managers with the same main project → the older one owns it`
  - `terminal-delivery.test.ts`: `scopedTerminalOwner accepts a multi-project manager whose main project matches`
  - `plan-files.test.ts`: `resolvePlanFileOwner finds a multi-project manager by its main root`
  - `terminal-routes.test.ts`:
    - `connect-terminal opens a Claude screen for a multi-project manager in its main root`
    - `connect-terminal for the non-owner of a shared main project answers waiting with the owner's name in the reason`
- [ ] **Step 2:** Run those files. Expected: FAIL. A multi-project manager resolves to `undefined` or `ordinary`.
- [ ] **Step 3:** Replace each `projects.length === 1 && projects[0] === X` check with `mainProjectId(manager) === X`, plus the home or owner check from Task 1. The non-owner waiting reason is exactly `<owner name> runs this project's terminal.`
- [ ] **Step 4:** Run the same files plus `packages/cezar/src/managers` and `packages/cezar/src/server/terminal-routes.test.ts`. Expected: PASS, with no regressions for single-project managers.
- [ ] **Step 5:** Commit: `feat(managers): terminals open in a manager's main project`.

### Task 3: Extra folders and role text

**Files:**
- Modify: `packages/cezar/src/managers/claude-screen.ts` (~150-163, `args`)
- Modify: `packages/cezar/src/managers/terminal-cli.ts:412-446` (`openCodexManager`)
- Modify: `packages/cezar/src/managers/terminal-options.ts:2` (`terminalRecoveryArgs`, allow `--add-dir <path>`)
- Modify: `packages/cezar/src/managers/terminal-cli.ts:161` (`terminalRole`) and `packages/cezar/src/managers/prompts.ts:25` (`managerSystemPrompt`)
- Test: `claude-screen.test.ts`, `codex-terminal-launch.test.ts`, `prompts.test.ts`, `terminal-registration.test.ts`

**Interfaces:**
- Consumes: `home.extraRoots` from Task 2's `terminalProject` and `screenProject`.
- Produces:
  - `terminalRole(project, toolPath)` passes every listed source, each `{ id, name, root }`, to `managerSystemPrompt`.
  - When `options.terminalTool` is set, the prompt renders `Main project: <id> (<name>) at <root>` and then `Other projects:` with one `- <id> (<name>) at <root>` line each.
  - The workspace manager renders `Projects:` with every registered project and its path, then the line `Run cez manager projects for the current list.`

- [ ] **Step 1: Write the failing tests**
  - `claude-screen: open passes --add-dir for each extra root, in order, and none for a single-project manager`
  - `codex: openCodexManager args include --add-dir <root> per extra root; terminalRecoveryArgs keeps --add-dir pairs`
  - `codex: the workspace manager launches with no --add-dir`
  - `prompts: terminal role names the main project and lists the others with paths`
  - `prompts: workspace role lists every project and the cez manager projects hint`
- [ ] **Step 2:** Run them. Expected: FAIL.
- [ ] **Step 3:** Append `'--add-dir', root` for each extra root to the Claude `args` and to the Codex `launchArgs`, before `resume`. OpenCode gets no extra folders; add a one-line comment saying it has no equivalent. Extend the role text.
- [ ] **Step 4:** Run them. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(managers): terminal reaches a manager's other projects`.

### Task 4: Main project rules and the Main project setting

**Files:**
- Modify: `packages/cezar/src/managers/engine.ts:5351-5365` (`checkScopeAction` detach), `:1483` (`update`), `:917` (`ensureProjectManagersNow` `named`)
- Modify: `packages/web/src/routes/manager/manager-settings.tsx:406`, `manager-pickers.tsx:85` (`ProjectsPicker`)
- Test: `engine.test.ts`, `manager-settings.test.tsx`, `manager-pickers.test.tsx`

**Interfaces:**
- Consumes: `mainProjectId` from Task 1.
- Produces:
  - Engine refusals, each a 409 with this exact text: `<name> is this manager's main project. Choose another main project first.`
    - Detaching the main project is refused with it.
    - An `update` whose `projects` drops the current main project is refused with it, unless the old main project is still in the new list.
  - Automatic creation's `named` set becomes the main projects of active managers only. A project that is only another manager's extra project gets its own manager the first time it is offered. The `auto-projects.json` "offered once" rule is unchanged.
  - Web: a `MainProjectSelect({ manager, onPatch })` in `manager-settings.tsx`, shown only when the list has two or more projects. Choosing one calls `onPatch({ projects: [chosen, ...rest] })`. The helper text below it is exactly `A running terminal keeps its folder until it restarts.`
  - `ProjectsPicker` disables the main project's checkbox and labels it `Main project`.

- [ ] **Step 1: Write the failing tests**
  - `engine: detach of the main project is refused with the message`
  - `engine: update that removes projects[0] is refused; reordering is allowed`
  - `engine: ensureProjectManagers creates a manager for a project that is only another manager's extra`
  - `web: MainProjectSelect moves the chosen id to the front`
  - `web: the main project checkbox is disabled`
- [ ] **Step 2:** Run them. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm test -- packages/cezar/src/managers/engine.test.ts packages/web/src/routes/manager`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(managers): main project setting and guards`.

### Task 5: The workspace manager record

**Files:**
- Modify: `packages/cezar/src/managers/engine.ts` (new `ensureWorkspaceManager`, beside `ensureProjectManagers` at `:884`, and called from `start()` at `:850`; `remove` at `:1658`; `update`)
- Modify: `packages/cezar/src/managers/store.ts` (add `workspaceManager(): Manager | undefined`)
- Modify: `packages/cezar/src/server/server.ts:10950` (delete route), `:10257` (pass `workspaceManager: process.env.CEZ_WORKSPACE_MANAGER !== '0'` and `singleProject` into the engine deps)
- Modify: `.env.example`, `docs/reference.md`, `AGENTS.md` (Zero config: an "Owner-approved (2026-12-07)" entry stating the spec's three costs)
- Test: `engine.test.ts`, `packages/cezar/src/server/managers-api.test.ts`

**Interfaces:**
- Consumes: the `workspace` field from Task 1.
- Produces:
  - `ensureWorkspaceManager(): Promise<string | undefined>`. It creates the record when none exists and returns the new id. The defaults:
    - `name: 'Workspace'`, `projects: 'all'`, `access: 'write'`
    - `autonomous: true`, `cronMinutes: 0`, `followUp: true`
    - `workspace: true`, `instructions: workspaceManagerGoal()`
  - It does nothing when the flag is off, on a single-project cockpit, or when one already exists.
  - `workspaceManagerGoal(): string` in `prompts.ts`. It names the role: coordinate every project, create projects, direct and message other managers, decide their approval cards, and do cross-project work itself.
  - `remove(id)` on the workspace manager returns a refusal, and the delete route answers 409 `The Workspace manager can't be deleted. Pause it instead.`
  - `update` refuses a change of `projects` or `workspace` on it, with 409 `The Workspace manager always covers all projects.`

- [ ] **Step 1: Write the failing tests**
  - `ensureWorkspaceManager creates one with the defaults, is idempotent, recreates after the record is removed from the store file`
  - `CEZ_WORKSPACE_MANAGER=0 and singleProject create none`
  - `DELETE /workspace/managers/<workspace id> → 409 with the message`
  - `PATCH projects on it → 409`
- [ ] **Step 2:** Run them. Expected: FAIL.
- [ ] **Step 3:** Implement. Document the env var and the AGENTS.md entry in this commit.
- [ ] **Step 4:** Run `npm test -- packages/cezar/src/managers/engine.test.ts packages/cezar/src/server/managers-api.test.ts`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(managers): always-present Workspace manager`.

### Task 6: The workspace home: terminal, records and shell

**Files:**
- Modify: `packages/cezar/src/managers/plan-files.ts` and the hook-side mode readers (`readPlanMode`, escalation and turn-end checks). They take a home root and a records directory instead of a project `dataDir`.
- Modify: `packages/cezar/src/server/server.ts`:
  - `connectManagerScreen` calls `ensureWorkspaceDir()` before launching.
  - New chained routes:
    - `GET /workspace/managers/:id/records`
    - `POST /workspace/managers/:id/shell`: a terminal session with `cwd` set to the manager's home. It is refused unless the manager is the workspace manager.
- Modify: `packages/contract/src/manager-records.ts` (reuse the existing records response schema)
- Modify: `packages/web/src/routes/manager/manager-view-state.ts` (`managerShellProjectId`) and the dock in `manager-chat.tsx`. For the workspace manager the dock uses a manager shell scope backed by the new shell route.
- Modify: `BACKWARD_COMPATIBILITY.md` §2 (the two routes)
- Test: `plan-files.test.ts`, `terminal-routes.test.ts`, `manager-terminal-tabs.test.tsx`

**Interfaces:**
- Consumes: `managerHome`, `ensureWorkspaceDir` and `terminalProject` from Tasks 1 and 2.
- Produces:
  - `managerRecordsDir(manager: Manager, projectDataDir?: string): string`. For a project home it is `<project dataDir>/manager-records`. For the workspace home it is `join(managersDir(), manager.id, 'records')`.
  - Web: `managerShellScope(manager): TerminalScope`. It returns `projectTerminalScope(mainProjectId)`, or a manager scope for the workspace manager.

- [ ] **Step 1: Write the failing tests**
  - `connect-terminal for the workspace manager creates ~/cezar/workspace (CEZ_WORKSPACE_DIR in test) and opens Claude there with no .git`
  - `terminalProject(workspaceDir) resolves the workspace manager`
  - `plan files written under the workspace home appear in GET records; deleting the folder shows them as gone`
  - `POST shell for a project manager → 409`
  - `web: the workspace manager's dock opens the manager shell scope`
- [ ] **Step 2:** Run them. Expected: FAIL.
- [ ] **Step 3:** Implement. The Codex trust review needs no new code: a first launch in a new root already runs it. Confirm that with the test.
- [ ] **Step 4:** Run the files plus `npm test -- packages/cezar/src/server/bc-route-inventory.test.ts packages/cezar/src/server/contract-parity.managers.test.ts`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(managers): workspace manager terminal, records and shell`.

### Task 7: Manager messages: origin, send and read

**Files:**
- Modify: `packages/contract/src/managers.ts`:
  - The user message (`:566`) gets `from: managerOriginSchema.optional()`.
  - New `managerOriginSchema = z.object({ managerId: z.string(), name: z.string(), workspace: z.boolean(), hop: z.number().int().min(1).max(3) })`.
  - New tool inputs: `managerSayInputSchema { target: string, text: string }` and `managerTargetQuerySchema { target: string, limit?: number }`.
- Modify: `packages/cezar/src/managers/engine.ts`:
  - `send` gets an optional `from?: ManagerOrigin` parameter, appended last. It is stored on the message.
  - Terminal delivery prefixes the text with the fixed copy from Global Constraints.
  - New `resolveTarget(target: string): Manager | ManagerRefusal`. It accepts a manager id, a manager name (case-insensitive), or `project:<id>`. A project resolves to its `terminalOwner`, otherwise its single active write manager. Several candidates refuse with their names listed. A paused target is refused with `<name> is paused. Ask the client to resume it.`
  - New `sayFrom(fromId: string, target: string, text: string): ManagerRefusal | { messageId: string; queued: boolean }`. A message to itself is refused.
  - New `messagesOf(target, limit): string`. It returns plain text, one `who: text` line per message, with the newest last.
  - New `managersOverview(): ManagerOverviewEntry[]`, one entry per manager: `{ id, name, workspace, mainProject?, projects, status, current?, terminalOpen, pendingCards: {actionId, type, summary}[] }`.
- Modify: `packages/cezar/src/managers/prompts.ts`. The role text for every manager gets the authority rules (spec goal 8), naming both prefixes.
- Modify: `packages/cezar/src/server/server.ts`. New chained tool routes:
  - `GET :id/managers`
  - `POST :id/say`
  - `GET :id/messages-of`
- Modify: `packages/cezar/src/managers/manager-cli.ts`. New commands:
  - `managers [--json]`
  - `manager say <target> "<text>" [--file path]`
  - `manager messages <target> [--limit n]`
  - The `--project id` form maps to `project:<id>`.
- Modify: `packages/web/src/routes/manager/` (the chat message row). It shows the `From <name>` chip.
- Modify: `BACKWARD_COMPATIBILITY.md` §2
- Test: `engine.test.ts`, `manager-cli.test.ts`, `managers-api.test.ts`, `contract-parity.managers.test.ts`, the web message-row test

**Interfaces:**
- Consumes: `terminalOwner` from Task 1.
- Produces: `sayFrom`, `resolveTarget`, `ManagerOrigin`, and the `from` field. Task 8 relies on these.

- [ ] **Step 1: Write the failing tests**
  - `say from a peer stores from {workspace:false, hop:1} and the terminal text starts "From the <name> manager (not the client):"`
  - `say from the workspace manager uses "From the Workspace manager, acting for the client:"`
  - `resolveTarget: id, name, project:<id>, ambiguous refusal, paused refusal, self refusal`
  - `say to a manager waiting on a question queues like a client message`
  - `cli: manager say --project qdts --file f.txt posts {target:'project:qdts', text}`
  - `web: a user message with from renders the "From QDTS" chip`
  - `prompts: every role contains both authority prefixes`
- [ ] **Step 2:** Run them. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the files plus the inventory and parity tests. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(managers): managers can message each other`.

### Task 8: Reply routing and loop bounds

**Files:**
- Modify: `packages/cezar/src/managers/store.ts` (`ManagerState`, `:93`). Add:
  - `inbound?: { messageId: string; from: ManagerOrigin }[]`
  - `outbound?: { to: string; messageId?: string; text: string; hop: number }[]`
- Modify: `packages/cezar/src/managers/engine.ts`: `sayFrom`, `publish` (`:1391`), `postTaskEvent`/`scheduleFollowup` (`:3069`, `:3161`)
- Test: `engine.test.ts`

**Interfaces:**
- Consumes: `sayFrom` and `ManagerOrigin` from Task 7.
- Rules:
  - **Hop.** The hop of a new `sayFrom` is the sender's highest unanswered `inbound` hop plus 1, or 1 when it has none. If that is greater than 3, it is refused with `This conversation between managers is already three messages deep. Ask the client instead.`
  - **One outstanding per pair.** If the sender has an `outbound` entry to the same target with a `messageId` still unanswered, the new message is stored in `outbound` without a `messageId` and returns `{ queued: true }`. It is sent when the earlier one is answered.
  - **Settle.** In `publish`, the first assistant message with `streaming !== true` for manager R, at a seq after an `inbound` entry's message, settles that entry. Cezar pops it and appends a follow-up to the sender's `state.followups` with:
    - ledger `manager-reply:<messageId>`
    - line `Reply from <R name>: <text clipped to 600 chars>… (cez manager messages <R name> for the rest)`
    - then calls `scheduleFollowup(senderId)`. The sender's matching `outbound` entry clears, and its next queued message is sent.
  - **No auto-start.** A routed reply only ever enters `followups`. It never calls `send` on anyone.
  - **Follow-up off.** The reply is still routed when the sender has `followUp: false`. That switch is only for task events.

- [ ] **Step 1: Write the failing tests**
  - `reply to a manager message arrives in the sender's followups with the clipped line`
  - `reply to a client message routes nothing`
  - `second say to the same target queues, then sends after the first reply`
  - `a fourth hop is refused with the message`
  - `routing a reply never publishes a user message on any manager`
  - `a message to a manager with a pending question still gets its reply routed after the answer`
- [ ] **Step 2:** Run `npm test -- packages/cezar/src/managers/engine.test.ts -t "manager message"`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the whole of `engine.test.ts`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(managers): route replies between managers with loop bounds`.

### Task 9: `manager start`, `decide` and `projects create`

**Files:**
- Modify: `packages/cezar/src/server/server.ts`. New chained tool routes:
  - `POST :id/start-manager`, body `{ target }`, local cockpit only
  - `POST :id/decide-other`, body `{ managerId, actionId, decision: 'approve'|'reject', reason? }`
  - `POST :id/create-project`, body = `createProjectInputSchema`
- Modify: `packages/cezar/src/managers/engine.ts`:
  - `startManager(fromId, target)`
  - `decideFor(fromId, managerId, actionId, decision, reason?)`
  - `createProjectFor(fromId, input)`
  - `decide` (`:5534`) gets `ctx.by?: { managerId: string; name: string }`
- Modify: `packages/contract/src/managers.ts`:
  - The action message gets an optional `decidedBy` (the name).
  - Add the three input schemas.
- Modify: `packages/cezar/src/managers/manager-cli.ts`. New commands:
  - `manager start <target>`
  - `decide <manager> --action <id> approve|reject [--reason]`
  - `projects create <name> [--github <owner>] [--template <repo>]`
- Modify: `BACKWARD_COMPATIBILITY.md` §2
- Test: `engine.test.ts`, `managers-api.test.ts`, `manager-cli.test.ts`, `terminal-routes.test.ts`

**Interfaces:**
- Consumes: `resolveTarget` from Task 7, `connectManagerScreen` (server), and the `/projects/create` handler (`server.ts:3867`).
- Rules:
  - **`startManager`.** For `project:<id>` with no manager, it creates one with the automatic-creation defaults, whatever `CEZ_AUTO_PROJECT_MANAGERS` says. A paused target is refused. It then opens or joins the terminal through `connectManagerScreen`. On a hosted or relay request it answers 409 `Opening another manager's terminal works only on this computer.`
  - **`decideFor`.** A caller that is not the workspace manager gets `Only the Workspace manager can decide another manager's cards. Message the Workspace manager or ask the client.` Otherwise it calls the existing `decide(managerId, actionId, decision, { by })`. The card text becomes `Approved by Workspace` or `Rejected by Workspace`, and a notice is posted in the caller's chat.
  - **`createProjectFor`.** It is workspace-only, with the refusal `Only the Workspace manager creates projects. Use cez manager projects add, or ask the Workspace manager.` It forwards in process to `POST /projects/create`. A `--template` value is passed as `checkoutId` only if that is what the dialog's template does; otherwise the flag is dropped and the plan records why.
  - The project's own manager and its charter task then come from the existing automatic creation and `add-project` path.

- [ ] **Step 1: Write the failing tests**
  - `decide-other by a peer → refusal text; by the workspace manager → merges through decide and records decidedBy`
  - `start-manager creates a missing project manager even with CEZ_AUTO_PROJECT_MANAGERS=0`
  - `start-manager on a paused manager → refusal`
  - `create-project by a peer → refusal; by workspace → project registered`
  - `cli parses each command into its body`
- [ ] **Step 2:** Run them. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run them plus the inventory and parity tests. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(managers): start managers, decide cards and create projects`.

### Task 10: Remove the workspace operator

**Files:**
- Delete:
  - `packages/cezar/src/workspace/operator.ts`, `operator.test.ts`
  - `packages/web/src/routes/settings/workspace-operator-card.tsx` and its test
- Modify: `packages/cezar/src/cli.ts:50,106,223`. `cezar operator` prints `The workspace operator was replaced by the Workspace manager. Open it from the cockpit, or run cezar manager terminal open in ~/cezar/workspace.` and exits 1.
- Modify: `packages/cezar/src/server/server.ts`:
  - Remove `/workspace/operator/open` (`:4299`) and `operatorTerminalRoutes` (`:9638-9745`).
  - Rename `operatorTerminalRefusal` to `ownerTerminalRefusal`, keeping its logic and changing its text to `Terminals are only available to the workspace owner.`, and keep it at every manager terminal route.
  - Drop `operatorFullAccess` from the config PUT and the response.
- Modify: `packages/contract/src/workspace.ts:16,24,44,110`. Remove the operator schemas and `operatorFullAccess`.
- Modify: `packages/cezar/src/workspace/config.ts:313`. Remove the key, so passthrough keeps an old file parsing.
- Modify: `packages/cezar/src/transfer/config-bundle.ts:52`
- Modify: `packages/web/src/routes/settings/projects-section.tsx:33,134`. Replace the card with a row: `Workspace manager — one manager over all your projects.` and an **Open Workspace** button that goes to `/manager/<id>`, hidden when there is none.
- Modify: `packages/web/src/api/client.ts:2179-2240`. Remove the operator calls.
- Modify: `BACKWARD_COMPATIBILITY.md:188,192` (mark removed, 2026-12-08), `docs/reference.md:197-199`
- Test: `terminal-routes.test.ts:113-167` (replace with `operator routes are gone (404)`), `config-bundle.test.ts`, `projects-section` test

- [ ] **Step 1: Write the failing tests**
  - `GET /api/v1/workspace/operator/terminal → 404`
  - `cezar operator prints the replacement and exits 1`
  - `a config.json with operatorFullAccess still loads`
  - `Settings shows Open Workspace linking to the workspace manager`
- [ ] **Step 2:** Run them. Expected: FAIL.
- [ ] **Step 3:** Remove and rename. Run `grep -rn "operator" packages/cezar/src packages/web/src packages/contract/src` and leave only unrelated hits.
- [ ] **Step 4:** Run `npm run typecheck` and `npm test -- packages/cezar/src/server packages/cezar/src/workspace packages/web/src/routes/settings`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat!: remove the workspace operator in favour of the Workspace manager`.

### Task 11: Cockpit: Workspace button, list and header

**Files:**
- Modify: `packages/web/src/routes/manager/manager-sidebar.tsx`:
  - `useOrderedManagers` (`:193`) pins the workspace manager first.
  - `ManagerSidebar` (`:486`) gets a `Workspace` nav button above `Managers · N`.
- Modify: `packages/web/src/components/phone-bottom-bar.tsx:45`. Add a `Workspace` item.
- Modify: `packages/web/src/routes/manager/manager-settings.tsx`. For the workspace manager, Delete becomes **Pause**, the projects picker is locked to **All projects**, and Main project is hidden.
- Modify: `packages/web/src/routes/manager/manager-chat.tsx`. The header shows the home folder as `in <path>`. It needs `home?: string` on `managerSummarySchema`, filled from `managerHome(...)?.root`.
- Modify: `packages/contract/src/managers.ts` (`managerSummarySchema`: `home: z.string().optional()`)
- Test: `manager-sidebar.test.tsx`, `phone-bottom-bar.test.tsx`, `manager-settings.test.tsx`, `contract-parity.managers.test.ts`

**Interfaces:**
- Consumes: `workspace` and `home` on the summary.
- Produces: `useWorkspaceManager(): ManagerSummary | undefined` in `packages/web/src/api/managers.ts`.

- [ ] **Step 1: Write the failing tests**
  - `the sidebar shows a Workspace button linking to /manager/<id>; the list has workspace first`
  - `the phone bar has Workspace`
  - `settings for workspace: Pause shown, Delete hidden, projects locked`
  - `header shows "in ~/cezar/workspace"`
  - `no workspace manager → no button`
- [ ] **Step 2:** Run them. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm test -- packages/web/src/routes/manager packages/web/src/components`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(web): Workspace button and pinned workspace manager`.

### Task 12: Bug fixes: stale model, native session button

**Files:**
- Modify: `packages/cezar/src/managers/engine.ts:1483` (`update`). When `runner` changes, or the first backup in the chain changes, and the saved `model` fails `pinSurvivesRunnerSwitch(model, from, to)` (`core/model-presets.ts:117`), set `model` to undefined in the same write.
- Modify: `packages/contract/src/managers.ts` (`managerSummarySchema`: `modelIssue: z.string().optional()`). It is filled when `modelConflictsWithRunner(model, runner)` (`model-presets.ts:126`).
- Modify: `packages/web/src/routes/manager/manager-chat.tsx`. The header shows `Model <x> isn't available on <agent>` with a **Use default** button that patches `{ model: null }`.
- Modify: `packages/cezar/src/server/server.ts:10621` (`connectManagerScreen` `ordinary`) and the contract result. `ordinary` gets `resumable: boolean`, true when `state.sessionId` exists for a claude or codex runner.
- Modify: `packages/web/src/routes/manager/manager-native-terminal.tsx` (`ManagerTerminalBody`). It shows **Open native session** only when `resumable`. Otherwise it shows `This manager has no saved conversation yet. Send it a message in Chat first.`
- Test: `engine.test.ts`, `terminal-routes.test.ts`, `manager-native-terminal.test.tsx`, `manager-chat` header test

- [ ] **Step 1: Write the failing tests**
  - `switching runner codex→claude drops gpt-6.2-sol; keeps a model that survives`
  - `summary reports modelIssue for claude + gpt-6.2-sol`
  - `Use default patches model null`
  - `ordinary without a session → resumable false, button hidden, message shown`
- [ ] **Step 2:** Run them. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run them. Expected: PASS.
- [ ] **Step 5:** Commit: `fix(managers): clear incompatible models; hide native session without a conversation`.

### Task 13: Docs and the final gate

**Files:**
- Modify: `docs/site/content/docs/03-features/tasks-and-sessions/managers.mdx`. Add sections:
  - **Main project and other projects**
  - **The Workspace manager**: button, folder, terminal, creating projects, approvals, cost, `CEZ_WORKSPACE_MANAGER=0`
  - **Managers talking to each other**: authority, loop limits, and that identity is trusted from the tool
- Modify: `docs/managers/harness/*.md`. Cover the home folder, `--add-dir`, and the trust-the-tool limit.

- [ ] **Step 1:** Write the docs.
- [ ] **Step 2:** Run `npm run docs:check` (it checks that `CEZ_*` names appear in `.env.example`). Expected: PASS.
- [ ] **Step 3:** Run `npm run typecheck && npm run build`, then `npm test -- packages/cezar/src/managers packages/cezar/src/server packages/cezar/src/workspace packages/contract packages/web/src/routes/manager packages/web/src/routes/settings packages/web/src/components`. Expected: all pass. Record the counts.
- [ ] **Step 4:** Commit: `docs(managers): main projects, Workspace manager and manager messages`.
- [ ] **Step 5: Live checks** on a test cockpit (`CEZ_HOME` sandbox, `CEZ_WORKSPACE_DIR` in the scratchpad), one Claude manager each:
  - a manager over two scratch repos opens its terminal in the first repo and can `ls` the second;
  - the Workspace button opens a terminal in the workspace folder;
  - the Workspace manager creates a scratch project, starts its manager and says hello. The reply arrives in the Workspace chat.
  - a peer message shows `(not the client)` in the receiving terminal.
  Record the results in the SDD workspace notes.
