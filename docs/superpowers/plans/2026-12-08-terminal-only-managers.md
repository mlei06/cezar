# Terminal-only managers implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every manager is a Claude or Codex session in its home folder, started by a plain `claude`/`codex` there, by **Start**, or by `cez manager start`. There are no background manager turns, an always-present Workspace manager replaces the operator, and managers can message each other.

**Architecture:**
- A pure helper `managerHome` replaces every one-project check.
- Static folder hook files call `cezar manager hook <agent> <event>`. That command finds the cockpit and asks it to adopt the session. The cockpit, not the files, issues the lease, generation and token.
- Work for a manager is held in manager state and handed to whichever session registers next. The headless turn paths are removed.

**Tech Stack:** Strict TypeScript ESM, Hono and zod (`packages/contract`), vitest, React 19 with TanStack Query.

**Spec:** `docs/superpowers/specs/2026-12-08-terminal-only-managers-design.md`. Read it before every task. Its "How a manager runs" rules 1–6, 5a and 5b are owner decisions.

## Global Constraints

- Design only for: autonomous managers, write access, a local cockpit with terminals, and Claude or Codex. No new code for other modes. OpenCode keeps whatever works.
- Never write into `~/.claude` or `~/.codex`. Never edit `~/.claude/settings.json`.
- Hook files:
  - `<home>/.claude/settings.local.json` and `<home>/.codex/hooks.json`;
  - merged by key and never overwritten;
  - git-excluded through `.git/info/exclude`, except in `~/cezar/workspace`, which is not a repository;
  - removed when the manager is removed or its home changes.
- Cezar never starts a manager session on its own. The only launches are a plain launch, **Start**, **Restart on <agent>**, **Continue last conversation**, and `cez manager start` from the Workspace manager.
- Every session starts a fresh conversation with the recap: role, waiting items, plan and note paths, and the last 20 chat messages. Resume happens only when the owner asks for it.
- Contract first; routes chained; middleware validation; `/api/v1`. Every added or removed route updates `BACKWARD_COMPATIBILITY.md` §2, or `bc-route-inventory.test.ts` fails. New contract fields are optional.
- Fixed copy:
  - `Cezar isn't running, so this session is not the <name> manager. Start Cezar and relaunch.`
  - `This session is not the <name> manager: <holder> holds it (pid <n>).`, where `<holder>` is `the Terminal tab` or `another terminal`.
  - `Running in your terminal (pid <n>)`
  - `From the Workspace manager, acting for the client:` / `From the <name> manager (not the client):` / chip `From <name>`
  - `Approved by Workspace` / `Rejected by Workspace`
  - `<agent> is out of usage until <time>` / `<agent> needs you to sign in again`, with the button `Restart on <agent>`
- `CEZ_WORKSPACE_MANAGER=0` opts out of the Workspace manager. `CEZ_WORKSPACE_DIR` overrides its folder. Both go in `.env.example` and `docs/reference.md` in the commit that adds them.
- Tools: `PATH=/home/mlei4/.nvm/versions/node/v24.21.0/bin:/usr/local/bin:/usr/bin:/bin`. Tests run only through `npm test -- <path>`. Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- `AGENTS.md` § Changing a mechanism that already works applies to every removal. For each removed background path, name every state that exited through it and give that state its new exit.

## Review Focus

1. **A task parked on "needs you" while no session is open.** It must stay visible as a waiting item with its count, and reach the next session's recap. It must never be lost or double-delivered. Task 3 pins it.
2. **A plain `claude` run in a subfolder, a task worktree (`.ai/cezar/worktrees/<id>`), or a repo that already has `.claude/settings.local.json`.** It must not become the manager, and the owner's existing settings must survive install and removal byte-for-byte. Task 5 pins it.
3. **The holder session's process dies without a Stop hook** (terminal closed, laptop off). The next launch must become the manager, not get a "held by pid <dead>" notice. Task 5 pins it.
4. **The cockpit restarts while a plain `claude` manager is mid-turn.** The session must be re-adopted at its next hook event, with no duplicate delivery of items it already acknowledged. Task 5 pins it.
5. **A manager message to a manager with no session.** It must be held, and the sender's `say` must answer `queued until <name> starts`. The reply must still route once that manager starts. Task 11 pins it.

---

### Task 0: Codex plain-launch probe (gate)

**Files:**
- Create: `packages/cezar/test/native/codex-plain-launch.mts`, extending the approach of `codex-terminal.mts`.

**Interfaces:**
- Produces a written verdict in the SDD notes for Task 6 to cite. It must name the Codex version, the daemon socket path, and the exact calls that worked.

- [ ] **Step 1:** In a scratch git repo with today's `.codex/hooks.json` installed, start a plain `codex` in a pty using the owner's normal Codex home, with no `--remote` and no Cezar wrapper.
- [ ] **Step 2:** From outside the session, find it through Codex's local daemon (`thread/loaded/list`, matching `cwd`). Deliver one message with `thread/queue/add` and a caller message id. Confirm the reply carries that id.
- [ ] **Step 3:** Repeat with the session idle at its prompt, and after `/clear`.
- [ ] **Step 4:** Record the verdict. **If any step fails, stop the whole build and report to the owner.** Do not continue to Task 6 with a weaker Codex.
- [ ] **Step 5:** Commit the probe: `test(native): probe plain codex delivery through the local daemon`.

### Task 1: `managerHome`, the workspace folder, and the one-manager-per-home rule

**Files:**
- Create: `packages/cezar/src/managers/home.ts` and `home.test.ts`
- Modify: `packages/cezar/src/paths.ts` (`workspaceDir`), `packages/contract/src/managers.ts` (`managerSchema.workspace: z.boolean().optional()`)

**Interfaces:**
- Produces:
  - `workspaceDir(env?: NodeJS.ProcessEnv): string`. It returns `CEZ_WORKSPACE_DIR`, otherwise `join(homedir(), 'cezar', 'workspace')`.
  - `ensureWorkspaceDir(): Promise<string>`
  - `type ManagerHome = { root: string; projectId?: string; extraRoots: string[] }`
  - `mainProjectId(manager: Manager): string | undefined`
  - `managerHome(manager: Manager, projects: readonly { id: string; root: string; status?: string }[]): ManagerHome | undefined`
    - For the workspace manager it returns `workspaceDir()`.
    - For a manager with `'all'` that is not the workspace manager, it returns `undefined`.
    - Otherwise it requires the main project to be registered and available. `extraRoots` are the other available listed roots, in list order.
    - Access is not checked, because every manager is treated as write.
  - `managerForHome(root: string, managers: readonly Manager[], projects): Manager | undefined`. It returns the active manager whose home root equals `root`. When there are legacy duplicates, it picks the oldest by `createdAt`.
  - `homeConflict(managerId: string, mainId: string, managers): Manager | undefined`. It returns another active manager whose main project is `mainId`.

- [ ] **Step 1: Write the failing tests**
  - `single project → root, no extras`
  - `four projects → extras in order, missing skipped`
  - `workspace → workspaceDir`
  - `'all' non-workspace → undefined`
  - `missing main → undefined`
  - `managerForHome picks the oldest duplicate`
  - `homeConflict finds the other manager`
  - `CEZ_WORKSPACE_DIR honoured`
- [ ] **Step 2:** Run `npm test -- packages/cezar/src/managers/home.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3:** Implement the helpers and the contract field.
- [ ] **Step 4:** Run the same test, then `npm run typecheck`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(managers): manager home helper`.

### Task 2: Route the one-project sites through the home

**Files:**
- Modify:
  - `packages/cezar/src/managers/terminal-cli.ts:43-60` (`terminalProject`)
  - `plan-files.ts:25-31`
  - `terminal-delivery.ts:25-32`
  - `claude-registration.ts:14-23`
  - `claude-screen.ts:175` (`matches`)
  - `engine.ts:990`, `:1931`, `:2313`, `:5178`
  - `server.ts:10575` (`screenProject`), `:10641`, `:10977`
  - `engine.ts` `update` and `checkScopeAction` (`:5351-5365`): refusals
- Test: `terminal-registration.test.ts`, `terminal-delivery.test.ts`, `plan-files.test.ts`, `engine.test.ts`, `server/terminal-routes.test.ts`

**Interfaces:**
- Consumes: Task 1.
- Produces:
  - `terminalProject(cwd, mode?)` returns `{ root, config, project: ProjectEntry | undefined, manager, dir, home: ManagerHome } | undefined`. It resolves through `managerForHome(realpath(cwd))`. The `.git` worktree check runs only when `home.projectId` is set.
  - `screenProject(id)` returns `{ manager, root: home.root, extraRoots, configured }`.
  - Refusals, each a 409:
    - Detaching or unticking the main project: `<project> is this manager's main project. Choose another main project first.`
    - Choosing a main project another manager uses: `<project> is already the main project of <other name>.`
  - `ensureProjectManagersNow`'s `named` set becomes the active managers' main projects only.

- [ ] **Step 1: Write the failing tests**
  - `terminalProject resolves a four-project manager from its main root, not from a secondary root`
  - `scopedTerminalOwner and resolvePlanFileOwner accept the main project of a multi-project manager`
  - `connect-terminal opens Claude for a multi-project manager in its main root`
  - `detaching the main project is refused`
  - `a second manager cannot take a used main project`
  - `auto creation makes a manager for a project that is only another manager's extra`
- [ ] **Step 2:** Run those files. Expected: FAIL.
- [ ] **Step 3:** Replace each `projects.length === 1 && projects[0] === X` with the home or main-project checks.
- [ ] **Step 4:** Run `npm test -- packages/cezar/src/managers packages/cezar/src/server/terminal-routes.test.ts`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(managers): terminals run in a manager's main project`.

### Task 3: Hold work for the session; remove background turns

**Files:**
- Modify: `packages/cezar/src/managers/store.ts` (`ManagerState`, `:93`). Add `held?: HeldItem[]`.
- Modify: `packages/cezar/src/managers/engine.ts`:
  - `send` (`:1882`), `scheduleFollowup` (`:3161`), `stageTerminalWake` (`:3187`)
  - the timer tick (`:3815-3838`), `runTurn` (`:2216`), `watchTurn` (`:3246`)
  - the `resume`/`armResume`/chain retry paths (`:2022`, `:2048`, `:2082`, `:2107`, `:2226`)
  - `retryAuthFailedChat`, `QueueItem` (`:448`)
- Delete: `packages/cezar/src/managers/bash-policy.ts`, `bash-policy-hook.ts` and their tests, and the uses of them in `engine.ts` and `prompts.ts`.
- Modify: `packages/contract/src/managers.ts`. `jobs` stays parseable and is ignored. Add `managerSummarySchema.waiting: z.number().int().optional()`.
- Modify: `packages/cezar/src/server/server.ts` and `manager-cli.ts`. Remove the job routes (`DELETE :id/jobs/:jobId` and the job add action) and the CLI job commands. Update `BACKWARD_COMPATIBILITY.md` §2.
- Test: `engine.test.ts`, deleting the headless-turn cases it replaces; `managers-api.test.ts`; `manager-cli.test.ts`

**Interfaces:**
- Produces:
  - `type HeldItem = { id: string; at: string; kind: 'message' | 'followup' | 'attention' | 'manager-message'; text: string; ledger?: string; messageId?: string }`
  - `holdForSession(managerId: string, item: Omit<HeldItem, 'id' | 'at'>): void`. It appends and then calls `syncTerminal(manager)`. A live, registered session receives the held items as one wake, and an acknowledgement removes them by id.
  - `takeHeld(managerId: string): HeldItem[]`. Task 5 uses it for the fresh-session recap. It removes the items only once the recap delivery is acknowledged.
  - `send` with no session publishes the user message with `terminalDelivery: { status: 'queued' }` and no generation, and holds it. It never enqueues a `chat` item.
  - `scheduleFollowup` holds a `followup` item instead of enqueuing.
  - The timer tick builds the snapshot every `cronMinutes`, with no model call. A new attention key becomes an `attention` held item. Jobs and resume are not run.
  - `waiting` on the summary equals `held.length`.
- Removal checklist (Global Constraints). Each state that exited through a headless turn must name its new exit in the commit message:
  - a parked usage-limit chat, now held;
  - an auth-failed chat retry, now held, with Task 8's card;
  - a factory report job, now removed;
  - a harness release follow-up, now held.

- [ ] **Step 1: Write the failing tests**
  - `send with no session publishes queued, holds it, and starts no turn`
  - `a followed task settling with no session holds a followup; with a session it is delivered as one wake`
  - `the attention check with a new key holds an attention item and makes no model call`
  - `a manager with jobs runs none`
  - `a task parked needs-you with no session is held once and counted in waiting`
  - `no code path enqueues chat, watch, job, followup or resume`. Spy on the runner factory, then drive send, follow-up, tick, reconnect and a usage-limit failure, and assert zero runner sessions are created.
- [ ] **Step 2:** Run `npm test -- packages/cezar/src/managers/engine.test.ts`. Expected: the new cases FAIL.
- [ ] **Step 3:** Implement. Delete the headless paths and their now-invalid tests.
- [ ] **Step 4:** Run `npm test -- packages/cezar/src/managers packages/cezar/src/server` and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(managers)!: managers run only in their session; work waits for it`.

### Task 4: Fresh-session recap

**Files:**
- Create: `packages/cezar/src/managers/recap.ts` and `recap.test.ts`
- Modify: `packages/cezar/src/managers/terminal-cli.ts:161` (`terminalRole`) and `prompts.ts:25` (`managerSystemPrompt`)

**Interfaces:**
- Consumes: `takeHeld` (Task 3) and `managerHome` (Task 1).
- Produces:
  - `sessionRecap(manager: Manager, opts: { resumed: boolean }): Promise<{ text: string; heldIds: string[] }>`. The text is:
    - the role, which names the home, the main project and every other project with its id and path; the Workspace manager's role lists every registered project and ends with `Run cez manager projects for the current list.`;
    - the authority rules for manager messages, with both prefixes;
    - the waiting items, oldest first;
    - the plan and note file paths;
    - unless `resumed` is set, the last 20 chat messages as `who: text` lines.
  - Both Claude and Codex SessionStart use `sessionRecap`.

- [ ] **Step 1: Write the failing tests**
  - `recap lists the main and other projects with paths`
  - `recap includes held items and returns their ids`
  - `recap has the last 20 messages when fresh, none when resumed`
  - `workspace recap lists every project`
- [ ] **Step 2:** Run `npm test -- packages/cezar/src/managers/recap.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement. `terminalRole` delegates to it.
- [ ] **Step 4:** Run `npm test -- packages/cezar/src/managers`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(managers): fresh session recap`.

### Task 5: Claude folder hooks and session adoption

**Files:**
- Create: `packages/cezar/src/managers/folder-hooks.ts` and `folder-hooks.test.ts`
- Modify: `packages/cezar/src/managers/claude-bridge.ts`. Add the entry `cezar manager hook claude <event>`, which derives the manager from `cwd` and the cockpit from `serverStatePath()`, reads the hook's stdin, and calls a new adopt action.
- Modify: `packages/cezar/src/managers/claude-screen.ts`. Add `ClaudeScreen.adopt(project, { session, pid, transcript })`. It gives a screen with no pty and its pid from the hook, issues generation, token and shim under `<managerDir>/terminal/`, and writes `<managerDir>/terminal/sessions/<sessionId>.json` mapping session to generation. Later hooks find their generation there.
- Modify: `claude-screen.ts` `open` (the **Start** path). It launches plain `claude` in the home with `--add-dir` for each extra root, `--model`/`--effort`, and `--resume <id>` only for **Continue last conversation**. Hooks come from the folder file, not `--settings`.
- Modify: `packages/cezar/src/server/server.ts:10771` (`claude-bridge` route). Add `adopt`, which takes the lease or refuses with the holder.
- Modify: `engine.ts` `create`, `update` (home change) and `remove`. These call `installFolderHooks` / `removeFolderHooks`.
- Test: `folder-hooks.test.ts`, `claude-screen.test.ts`, `server/terminal-routes.test.ts`

**Interfaces:**
- Consumes: `sessionRecap` (Task 4), `managerForHome` (Task 1), `takeHeld` (Task 3).
- Produces:
  - `installFolderHooks(home: ManagerHome, agent: 'claude' | 'codex'): Promise<void>`
  - `removeFolderHooks(home: ManagerHome, agent): Promise<void>`
  - Claude's file holds:
    - SessionStart: `adopt` and `wait` (`asyncRewake`, timeout 86400);
    - Stop: `stop` and `wait`;
    - today's `AskUserQuestion` hooks;
    - `permissions.allow` for the stable shim path `<managerDir>/terminal/cez-manager inbox * *`.

    Each command is `cezar manager hook claude <event>`. Our entries are marked so removal finds them.
  - Adopt outcomes:
    - `cwd` is not the home: exit 0, no output.
    - Cezar is not running: print the cockpit-down copy, exit 0.
    - The lease is held by a live pid: print the "not the manager" copy, exit 0.
    - The holder's pid is dead: take the lease.
    - Adopted: emit `additionalContext` = `sessionRecap(..., { resumed: source === 'resume' })`.
  - On cockpit restart, the next hook event from a session listed in `terminal/sessions/` re-adopts it without a new recap.
  - Skill delivery: first run the worktree leak test in Step 1. If `<home>/.claude/skills` is visible to a Claude session started in `<home>/.ai/cezar/worktrees/x`, deliver skills through the recap's skill index. Otherwise link them into `<home>/.claude/skills/cezar-*`, git-excluded.

- [ ] **Step 1: Write the failing tests**
  - `install merges into an existing settings.local.json and removal restores it byte-for-byte`
  - `entries are git-excluded`
  - `the hook in a subfolder or a worktree does nothing`
  - `the hook with no server state prints the cockpit-down copy`
  - `the second session gets the holder copy; after the holder pid dies, the next adopts`
  - `adopt returns the recap; resume source omits history`
  - `re-adopt after restart delivers no held item twice`
  - `Start launches plain claude with --add-dir and no --settings`
  - Live check, in the SDD notes: does Claude in a worktree see `<root>/.claude/skills`?
- [ ] **Step 2:** Run the files. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm test -- packages/cezar/src/managers packages/cezar/src/server/terminal-routes.test.ts`. Expected: PASS. Then run the live check with `python3 packages/cezar/test/native/claude-cockpit.py --run`, adapted to a plain launch. Record the result.
- [ ] **Step 5:** Commit: `feat(managers): plain claude in the home becomes the manager`.

### Task 6: Codex folder hooks and plain-launch adoption

**Files:**
- Modify: `packages/cezar/src/managers/terminal-cli.ts`:
  - `configureTerminalHook` (`:88`) is called through `installFolderHooks` at create time.
  - The hook handlers (`:217-218`, `:250-252`) adopt a plain session instead of exiting when no wrapper owner record exists.
- Modify: `packages/cezar/src/managers/terminal-delivery.ts:44`. Delivery uses the daemon connection that Task 0 proved when there is no owner socket.
- Test: `codex-terminal-hooks.test.ts`, `terminal-delivery.test.ts`

**Interfaces:**
- Consumes: Task 0's verdict, `sessionRecap`, `installFolderHooks`.
- Produces: the same adopt outcomes and copy as Task 5. The plain session's thread is recorded as the owner, so `syncTerminalDelivery` reaches it.

- [ ] **Step 1: Write the failing tests**
  - `SessionStart in the home with no wrapper record adopts and returns the recap`
  - `a second codex gets the holder copy`
  - `delivery to an adopted plain session uses the daemon thread`
- [ ] **Step 2:** Run them. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run them, then repeat Task 0's probe through Cezar: a cockpit message reaches a plain `codex`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(managers): plain codex in the home becomes the manager`.

### Task 7: The started agent becomes the manager's agent; stale models

**Files:**
- Modify: `engine.ts` adopt handling (Tasks 5 and 6) and `update` (`:1483`).
- Modify: `packages/contract/src/managers.ts`. Add `managerSummarySchema.modelIssue: z.string().optional()`.
- Modify: `packages/web/src/routes/manager/manager-chat.tsx` (header).
- Test: `engine.test.ts`, the manager-chat header test

**Interfaces:**
- Produces:
  - Adopting a Codex session for a Claude manager, or the reverse, sets `runner` to the started agent. In the same write it clears `model` when `pinSurvivesRunnerSwitch(model, from, to)` (`core/model-presets.ts:117`) is false.
  - `update` applies the same clear on any runner change.
  - `modelIssue` is filled when `modelConflictsWithRunner` (`:126`), with the text `Model <x> isn't available on <agent>`. The header shows it with **Use default**, which patches `{ model: null }`.

- [ ] **Step 1: Write the failing tests**
  - `adopting codex for a claude manager switches runner and clears gpt-6.2-sol only when it cannot survive`
  - `summary reports modelIssue`
  - `Use default patches null`
- [ ] **Step 2:** Run them. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run them. Expected: PASS.
- [ ] **Step 5:** Commit: `fix(managers): the started agent is the manager's agent; clear stale models`.

### Task 8: Restart on another agent

**Files:**
- Modify: `claude-bridge.ts` (Stop) and the Codex turn-end hook. They report usage-limit or login failures, detected from the hook payload or transcript, to the cockpit.
- Modify: `engine.ts`. Post a notice card with actions. Add `restartOn(id, runner, agentProfile?)`.
- Modify: `server.ts`. Add `POST /workspace/managers/:id/restart-on` with body `{ runner, agentProfile? }`, in the contract.
- Modify: web chat, to render the card's buttons.
- Test: `engine.test.ts`, `managers-api.test.ts`, web card test

**Interfaces:**
- Produces: `restartOn` ends the current session, by closing its pty for a **Start** session or by telling the owner in the card text for a session in their own terminal. It sets `runner`/`agentProfile`, then opens through the **Start** path. The first message is the normal fresh recap. The card offers one button for each other configured agent and account.

- [ ] **Step 1: Write the failing tests**
  - `a usage-limit stop posts "<agent> is out of usage until <time>" with Restart on each other agent`
  - `restart-on switches runner and opens a fresh Start session`
  - `nothing restarts without the POST`
- [ ] **Step 2:** Run them. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run them, plus the inventory and parity tests. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(managers): restart a manager on another agent`.

### Task 9: Main project setting and cockpit removals

**Files:**
- Modify: `packages/web/src/routes/manager/manager-settings.tsx` (`:406`), `manager-pickers.tsx:85` (`ProjectsPicker`), `manager-agent-chain.tsx`, and the jobs and cadence editors.
- Test: `manager-settings.test.tsx`, `manager-pickers.test.tsx`

**Interfaces:**
- Produces:
  - `MainProjectSelect({ manager, onPatch })` appears when two or more projects are listed. It patches `{ projects: [chosen, ...rest] }` and shows the Task 2 refusal inline. The helper text is `A running session keeps its folder until it restarts.`
  - The main project's checkbox is disabled and labelled `Main project`.
  - Removed: the autonomy switch, the jobs editor, and the backup-chain editor for manager turns.
  - The cadence editor becomes `Attention check every N minutes`.

- [ ] **Step 1: Write the failing tests:** select reorders, checkbox disabled, removed controls absent.
- [ ] **Step 2:** Run them. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm test -- packages/web/src/routes/manager`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(web): main project setting; drop background-turn settings`.

### Task 10: The Workspace manager

**Files:**
- Modify: `engine.ts`. Add `ensureWorkspaceManager` beside `ensureProjectManagers` (`:884`), called from `start()`. Also change `remove` (`:1658`) and `update`.
- Modify: `store.ts` (`workspaceManager()`), `prompts.ts` (`workspaceManagerGoal()`)
- Modify: `server.ts`:
  - the delete route (`:10950`);
  - a new `GET /workspace/managers/:id/records`, served from `join(managersDir(), id, 'records')` for the workspace home;
  - a new `POST /workspace/managers/:id/shell`, which opens a terminal in the manager's home and is refused unless the manager is the Workspace manager.
- Modify: `plan-files.ts` and the hook mode readers. Add `managerRecordsDir(manager, projectDataDir?)`.
- Modify: web `manager-view-state.ts` (`managerShellScope`). The dock uses it.
- Modify: `.env.example`, `docs/reference.md`, `AGENTS.md` (the zero-config entries listed in the spec's Constraints, including retiring the 2026-11-25 chain entry and the 2026-11-16 sandbox entry), `BACKWARD_COMPATIBILITY.md` §2
- Test: `engine.test.ts`, `managers-api.test.ts`, `terminal-routes.test.ts`, `plan-files.test.ts`, web dock test

**Interfaces:**
- Produces:
  - Defaults: `name: 'Workspace'`, `projects: 'all'`, `autonomous: true`, `cronMinutes: 15`, `followUp: true`, `workspace: true`, `instructions: workspaceManagerGoal()`. Its folder hooks are installed in `ensureWorkspaceDir()`.
  - Skipped when `CEZ_WORKSPACE_MANAGER=0`, when managers are off, or on a single-project cockpit.
  - Delete answers 409 `The Workspace manager can't be deleted.`
  - Changing its `projects` or `workspace` answers 409 `The Workspace manager always covers all projects.`

- [ ] **Step 1: Write the failing tests**
  - `ensureWorkspaceManager creates once with the defaults, recreates when missing, respects the opt-out`
  - `delete and projects patch are refused`
  - `a plain claude in workspaceDir adopts the Workspace manager` (reuses Task 5's harness)
  - `records route returns plan files from the workspace home; a deleted folder shows them gone`
  - `shell route opens in the home; refused for project managers`
- [ ] **Step 2:** Run them. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run them, plus the inventory and parity tests. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(managers): always-present Workspace manager`.

### Task 11: Messages between managers

**Files:**
- Modify: `packages/contract/src/managers.ts`:
  - `managerOriginSchema = z.object({ managerId: z.string(), name: z.string(), workspace: z.boolean(), hop: z.number().int().min(1).max(3) })`
  - user message `from` (optional)
  - inputs `managerSayInputSchema { target, text }` and `managerTargetQuerySchema { target, limit? }`
  - `managerOverviewEntrySchema`
- Modify: `store.ts`. Add `inbound?: { messageId: string; from: ManagerOrigin }[]` and `outbound?: { to: string; messageId?: string; text: string; hop: number }[]`.
- Modify: `engine.ts`. Add `resolveTarget`, `sayFrom`, `messagesOf` and `managersOverview`, and route replies in `publish` (`:1391`).
- Modify: `server.ts`. Add `GET :id/managers`, `POST :id/say` and `GET :id/messages-of`.
- Modify: `manager-cli.ts`. Add `managers [--json]`, `manager say <target> "<text>" [--file]` and `manager messages <target> [--limit]`. The `--project id` form maps to `project:<id>`.
- Modify: web message row (chip), `BACKWARD_COMPATIBILITY.md` §2
- Test: `engine.test.ts`, `manager-cli.test.ts`, `managers-api.test.ts`, `contract-parity.managers.test.ts`, web row test

**Interfaces:**
- Consumes: `holdForSession` (Task 3), `managerForHome` (Task 1).
- Produces:
  - `resolveTarget(target: string): Manager | ManagerRefusal`. It accepts an id, a name (case-insensitive), or `project:<id>`, which means the manager whose main project it is.
  - `sayFrom(fromId, target, text): ManagerRefusal | { messageId: string; queued: boolean; note?: string }`. It goes through `send` with `from`. The terminal text starts with the fixed prefix. With no session, `note` is `queued until <name> starts`.
  - **Hop.** A new message's hop is the sender's highest unanswered inbound hop plus 1, or 1. If that is above 3, it is refused: `This conversation between managers is already three messages deep. Ask the client instead.`
  - **One outstanding per pair.** Later messages wait in `outbound` without a `messageId` and are sent when the earlier one is answered.
  - **Reply routing.** In `publish`, the recipient's first non-streaming assistant message after an inbound message settles it. The sender gets a held `manager-message` item: `Reply from <name>: <first 600 chars>… (cez manager messages <name> for the rest)`. Routing never calls `send`.
  - **Self.** A message to oneself is refused.
  - `managersOverview()` returns `{ id, name, workspace, home?, mainProject?, projects, sessionOpen, waiting, pendingCards: { actionId, type, summary }[] }[]`.

- [ ] **Step 1: Write the failing tests**
  - `peer say stores from{workspace:false,hop:1} and prefixes "(not the client)"`
  - `workspace say uses the acting-for-the-client prefix`
  - `resolveTarget by id, name, project; self refused`
  - `say to a manager with no session is held and returns the queued note; reply routes after it starts`
  - `second say to the same target waits for the first reply`
  - `fourth hop refused`
  - `routing a reply publishes no user message`
  - `cli parses --project and --file`
  - `chip renders From <name>`
- [ ] **Step 2:** Run them. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run them, plus the inventory and parity tests. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(managers): managers message each other`.

### Task 12: Workspace-only commands: start, decide, create

**Files:**
- Modify: `server.ts`. Add `POST :id/start-manager` `{ target }`, `POST :id/decide-other` `{ managerId, actionId, decision: 'approve'|'reject', reason? }` and `POST :id/create-project` (`createProjectInputSchema`).
- Modify: `engine.ts`. Add `startManager`, `decideFor` and `createProjectFor`. `decide` (`:5534`) gets `ctx.by?: { managerId: string; name: string }`. The action message gets an optional `decidedBy`.
- Modify: `manager-cli.ts`. Add `manager start <target>`, `decide <manager> --action <id> approve|reject [--reason]` and `projects create <name> [--github <owner>]`.
- Modify: `BACKWARD_COMPATIBILITY.md` §2
- Test: `engine.test.ts`, `managers-api.test.ts`, `manager-cli.test.ts`

**Interfaces:**
- Consumes: `resolveTarget` (Task 11), `connectManagerScreen` (server), and the `/projects/create` handler (`server.ts:3867`).
- Produces:
  - For callers other than the Workspace manager, each command refuses with exactly one of:
    - `Only the Workspace manager can start another manager. Ask the Workspace manager or the client.`
    - `Only the Workspace manager can decide another manager's cards. Message the Workspace manager or ask the client.`
    - `Only the Workspace manager creates projects. Ask the Workspace manager.`
  - `startManager` creates a missing project manager with the automatic defaults, then opens it through the **Start** path, so it gets a fresh recap. A manager whose session is already open answers `already running`.
  - `decideFor` calls `decide(managerId, actionId, decision, { by })`. The card shows `Approved by Workspace` or `Rejected by Workspace`.
  - `createProjectFor` forwards in process to `POST /projects/create`. The new project's manager and folder hooks come from automatic creation.

- [ ] **Step 1: Write the failing tests**
  - `each command refuses a peer with its message`
  - `decide-other by workspace merges through decide and records decidedBy`
  - `start-manager creates and starts a missing project manager; already-running answer`
  - `create-project registers the project and its manager gets folder hooks`
- [ ] **Step 2:** Run them. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run them, plus the inventory and parity tests. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(managers): Workspace starts managers, decides cards, creates projects`.

### Task 13: Remove the workspace operator

**Files:**
- Delete:
  - `packages/cezar/src/workspace/operator.ts` and its test
  - `packages/web/src/routes/settings/workspace-operator-card.tsx` and its test
- Modify:
  - `packages/cezar/src/cli.ts:50,106,223`. `cezar operator` prints `The workspace operator was replaced by the Workspace manager. Open it from the cockpit, or run claude in ~/cezar/workspace.` and exits 1.
  - `server.ts`. Remove `:4299` and `:9638-9745`. Rename `operatorTerminalRefusal` to `ownerTerminalRefusal`, with the same logic and the text `Terminals are only available to the workspace owner.`, kept at every manager terminal route. Remove `operatorFullAccess` from the config PUT and the response.
  - `packages/contract/src/workspace.ts:16,24,44,110`
  - `workspace/config.ts:313`. Passthrough keeps old files parsing.
  - `transfer/config-bundle.ts:52`
  - `web/routes/settings/projects-section.tsx:33,134`. Replace the card with a row, `Workspace manager — one manager over all your projects.`, plus an **Open Workspace** button.
  - `web/api/client.ts:2179-2240`
  - `BACKWARD_COMPATIBILITY.md:188,192` (marked removed, 2026-12-08), `docs/reference.md:197-199`
- Test: `terminal-routes.test.ts:113-167` (replace with "operator routes 404"), `config-bundle.test.ts`, projects-section test

- [ ] **Step 1: Write the failing tests:**
  - operator routes answer 404;
  - `cezar operator` exits 1 with the text;
  - an old config with `operatorFullAccess` loads;
  - **Open Workspace** links to the manager.
- [ ] **Step 2:** Run them. Expected: FAIL.
- [ ] **Step 3:** Remove and rename. Run `grep -rn operator packages/cezar/src packages/web/src packages/contract/src`. Only unrelated hits should remain.
- [ ] **Step 4:** Run `npm run typecheck`, then `npm test -- packages/cezar/src/server packages/cezar/src/workspace packages/web/src/routes/settings`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat!: remove the workspace operator`.

### Task 14: Cockpit: Workspace button, Start, session state

**Files:**
- Modify:
  - `packages/web/src/routes/manager/manager-sidebar.tsx`: `useOrderedManagers` (`:193`) pins Workspace first; `ManagerSidebar` (`:486`) gets a Workspace button.
  - `components/phone-bottom-bar.tsx:45`
  - `manager-settings.tsx`: Workspace has no Delete; its projects are locked.
  - `manager-chat.tsx` and `manager-native-terminal.tsx`:
    - no session: **Start**, with an agent picker, plus a `<n> waiting` badge and a **Continue last conversation** menu item;
    - a session in the owner's own terminal: `Running in your terminal (pid <n>)`;
    - the header shows the home folder;
    - the "Open native session" path is removed.
  - `packages/contract/src/managers.ts`: `managerSummarySchema` gets `home?: string` and `session?: { where: 'cockpit' | 'external'; pid?: number }`.
  - `packages/web/src/api/managers.ts`: `useWorkspaceManager()`.
- Test: `manager-sidebar.test.tsx`, `phone-bottom-bar.test.tsx`, `manager-terminal-tabs.test.tsx`, `manager-native-terminal.test.tsx`, contract parity

- [ ] **Step 1: Write the failing tests**
  - `Workspace button links to /manager/<id>; Workspace first in the list`
  - `phone bar has Workspace`
  - `no session shows Start and "3 waiting"`
  - `external session shows Running in your terminal`
  - `Open native session is gone`
  - `header shows the home`
- [ ] **Step 2:** Run them. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm test -- packages/web/src`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(web): Workspace button, Start and session state`.

### Task 15: Docs, final gate, live checks

**Files:**
- Modify: `docs/site/content/docs/03-features/tasks-and-sessions/managers.mdx`. Rewrite it around the spec's "How a manager runs": home folders, the three ways to start, the lock rule, fresh sessions, waiting items, Restart on another agent, the Workspace manager, and messages between managers.
- Modify: `docs/managers/harness/*.md`. Cover the folder hooks, adoption, `--add-dir`, and trusting the tool for identity.

- [ ] **Step 1:** Write the docs.
- [ ] **Step 2:** Run `npm run docs:check`. Expected: PASS.
- [ ] **Step 3:** Run `npm run typecheck && npm run build`, then `npm test -- packages/cezar/src packages/contract packages/web/src`. Expected: all pass. Record the counts.
- [ ] **Step 4:** Commit: `docs(managers): terminal-only managers`.
- [ ] **Step 5: Live checks.** Use a sandboxed `CEZ_HOME`, `CEZ_WORKSPACE_DIR` in the scratchpad, and Claude. Record the results in the SDD notes:
  - a plain `claude` in a two-repo manager's main folder becomes the manager and can read the other repo;
  - a cockpit message sent while it is closed waits and arrives in the next session's recap;
  - a second `claude` there prints the holder copy;
  - a worker finishing wakes the open session;
  - the Workspace button opens `~/cezar/workspace`; Workspace creates a scratch project, starts its manager and messages it, and the reply arrives;
  - a plain `codex` repeats the first two checks.
