# Terminal-only managers: main projects, the workspace manager, and messages between managers

Design, 2026-12-07, revised 2026-12-08. Owner decisions are marked **(owner)**. The author's calls are marked *(call)*; the owner may change them.

## One way to run Cezar (owner)

This design targets exactly one setup. Cases outside it are not designed for. They keep whatever behaviour falls out, and they get no new code.

- Every manager is autonomous and has write access to its projects. That is the most autonomy and access Cezar offers.
- Every manager is a Claude or Codex terminal session. There are no background manager turns. Worker tasks are unchanged.
- The owner usually leaves a manager's session open, often with the agent's own remote control or phone pairing on.
- The cockpit is local, with terminals enabled.

## Why

- **No manager without a terminal.** Today a manager whose terminal is not open is run by Cezar in the background, as a headless turn with a fenced shell. Multi-project managers such as `open-webui` never get a terminal at all. Their Terminal tab ends at "Start a Codex or Claude manager conversation before opening its native terminal."
- **Typing `claude` in a project folder does nothing special.** A plain launch only becomes the manager if `eval "$(cezar manager terminal shell)"` is in the shell startup file. The owner's isn't.
- **The owner wants it to work like Firstmate (owner).** Any supported agent started in the manager's folder becomes that manager. On top of Firstmate's terminal, Cezar adds the cockpit chat. On top of Firstmate's single first mate, Cezar has one Workspace manager over everything plus a manager per project.
- **Managers can't talk to each other.**
- **A stale model breaks managers.** Several managers run Claude with `gpt-6.2-sol`, a Codex model left over from an agent switch, and every turn fails.

## How a manager runs (owner)

1. **Each manager has a home folder.**
   - A project manager's home is its main project, the first entry in its project list.
   - The Workspace manager's home is `~/cezar/workspace`.
   - The manager's other projects are reachable from its session as extra folders.
2. **There are three ways to start a manager's session, and they are equivalent.** Each one becomes the same manager, with the same role, skills, hooks and cockpit connection.
   - Type `claude` or `codex` in the home folder, in any terminal.
   - Press **Start** in the manager's cockpit chat. The session opens in its Terminal tab, in a terminal the cockpit server owns, so it keeps running when the browser closes.
   - Another manager runs `cez manager start` on it. It opens like **Start**.
3. **The session doesn't depend on the cockpit.** A session started in the owner's own terminal is still the manager. Cockpit chat delivers to it and mirrors its replies.
4. **One manager session per home, Firstmate's lock rule (owner).** The first live session holds the manager. A second session in the same folder is an ordinary session, and its SessionStart hook prints which session holds the manager. When the holder's process ends, the next launch becomes the manager.
5a. **Every session starts a fresh conversation with a recap (owner).** Like Firstmate, a new manager session's first context is:
   - its role;
   - the items waiting for it;
   - its plan and note file paths;
   - the manager's last 20 chat messages.

   **Start** does the same. Continuing a previous conversation is the owner's explicit choice, either `claude --resume` / `codex resume` in the home, or **Continue last conversation** under **Start**. A resumed session is the manager too, and gets the waiting items.
5b. **Cezar must be running (owner).**
   - A launch while the cockpit server is down is an ordinary session. Its SessionStart hook prints `Cezar isn't running, so this session is not the <name> manager. Start Cezar and relaunch.`
   - When the cockpit restarts while a manager session is open, it re-adopts that session, at its next hook event or delivery attempt, instead of dropping it.
   - Hooks find the running cockpit through the server state file (`serverStatePath`), so the hook files hold nothing session-specific.
5. **Whichever agent you start is the manager's agent** *(call)*. Starting `codex` in the home of a manager set to Claude makes the session the manager and switches the manager's agent to Codex. A model the new agent can't use is cleared.
6. **Cezar never starts a manager session on its own (owner).** Everything that needs the manager goes into its open session. That includes a worker finishing, getting stuck or asking; a message from the client, the phone or another manager; and a new attention item. If no session is open, it waits. The chat then shows **Start** and a count of waiting items, and the items are delivered in order when a session starts.

## Goals

1. **Folder hooks make a plain launch the manager.** This is new behaviour for both agents, not a move of existing hooks. Today only a Cezar-launched session can be the manager: Claude through a `ClaudeScreen` hosted in the cockpit with per-session settings (`claude-screen.ts:124-152`), and Codex through `openCodexManager`'s owner record and socket (`terminal-cli.ts:398`, `terminal-delivery.ts:44`). The shell wrapper only attaches the user's terminal to a cockpit-hosted session (`terminal-cli.ts:320-326`).
   - When a manager exists, its home folder gets the agent hook files that turn any Claude or Codex session started there into the manager. Like Firstmate, this needs no shell setup:
     - Claude: `.claude/settings.local.json`;
     - Codex: `.codex/hooks.json` (today's hooks, now installed automatically).
   - The files are excluded from git, merged with existing content rather than overwriting it, and removed when the manager is removed.
   - The hooks do nothing outside the exact home folder: in subfolders, task worktrees, or a second session.
2. **Remove background manager turns.**
   - The `chat`, `watch`, `job`, `followup` and `resume` queue items in `engine.ts` stop running headless turns.
   - Messages and events are held for the session (rule 6).
   - The fenced manager shell (`bash-policy.ts`) and the manager agent chain's automatic retries go with them.
3. **Remove scheduled jobs (owner).** That includes the weekly factory report job. A stored `jobs` list keeps parsing and is ignored. The job routes and commands are removed.
4. **The attention check stays, and costs nothing** *(call)*. Every `cronMinutes` (default 15), Cezar builds the snapshot without a model call. A new attention key, such as a new PR, failing CI or a waiting card, is delivered into the open session as one wake. With no session, it waits like any other item.
5. **Backup agents.**
   - For workers, the manager switches a task's agent itself with the existing `task-switch` tool (owner).
   - When the manager's own agent hits a usage limit or loses its login, Cezar shows **Restart on <agent>** in chat for each other agent the owner has set up (owner).
   - One click starts a new session for that manager on that agent. Its first message is a handoff written by Cezar: the manager's last 20 chat messages, open cards and questions, and its plan files' paths *(call)*.
   - Nothing restarts without the click.
6. **Multi-repo managers get a terminal** in their main project. Their other projects are passed as Claude `--add-dir` and Codex `--add-dir` when Cezar launches the session. A plain launch reaches them by path, because the role lists every project's path.
7. **Main project setting.** Manager settings get a **Main project** choice. The main project can't be detached or unticked; the owner changes the main project first.
8. **One manager per home.** Automatic per-project creation skips a project that is already some manager's main project. Two managers can never share a home *(call)*: setting a main project that another manager already uses is refused with that manager's name.
9. **The Workspace manager (owner).**
   - It always exists. It is named **Workspace**, covers `projects: 'all'`, and its home is `~/cezar/workspace`.
   - It can't be deleted.
   - It replaces the workspace operator, which is removed.
   - Only it can decide another manager's approval cards (any type, connector calls included; owner, 2026-12-13), create projects, and start another manager's session without being asked. It may decide its own cards the same way (owner, 2026-12-13).
10. **A first-class Workspace button (owner).** It is pinned first in the managers list, and there is a button in the main navigation on desktop and phone.
11. **Any manager can talk to any other (owner).**
    - Commands: list managers, read one's recent chat, and message one. Messages are delivered into the recipient's session, or wait for it. Replies come back to the sender's session.
    - A Workspace message carries the client's authority.
    - Any other manager's message is marked as coming from that manager, not the client. The recipient still acts on it without the client's go-ahead.
    - No topic is reserved for the client (owner, 2026-12-13).
    - Identity is trusted from the `cez manager` tool (owner).
12. **The stale model is fixed.**
    - Switching agent clears a model the new agent can't use.
    - The header shows a mismatch with **Use default**.

## Non-goals

- Non-autonomous managers, read-only managers, hosted cockpits, cockpits without terminals, and managers covering `'all'` other than Workspace. None of these is designed for. The autonomy switch is removed from the cockpit, and every manager behaves as autonomous *(call)*.
- OpenCode. It keeps whatever works today and gets no new work.
- Waking a manager whose session is closed. Nothing does.

## Anti-goals

- Never write into `~/.claude` or `~/.codex`. Never edit `~/.claude/settings.json`.
- Never start a manager session without the owner, a manager command, or the owner's click.
- A routed reply never starts anything by itself.
- A hook must never turn a worker's session, or the owner's second session, into the manager.

## Constraints

- **Zero config (`AGENTS.md`).** This needs new and updated owner-approved entries:
  - the Workspace manager is default-on, with `CEZ_WORKSPACE_MANAGER=0` to opt out;
  - hook files are written into project folders, git-excluded;
  - a Workspace manager can approve merges and enables;
  - the managers entry is rewritten. Manager model calls now happen only inside a session the owner or a manager started. The cadence check makes no model call.
  - The 2026-11-25 manager agent chain entry and the 2026-11-16 `cez-manager` sandbox exclusion entry are retired with the background turns they describe.
- The supported Claude Code versions (2.1.333, 2.1.336, 2.1.337, 2.1.346) and the Codex rules in `docs/managers/harness/*.md` still apply.
- HTTP invariants: zod first, chained routes, middleware validation, `/api/v1`. Every removed or added route is recorded in `BACKWARD_COMPATIBILITY.md` §2.
- `~/cezar/workspace` is created at boot, when Cezar ensures the Workspace manager. It is not a git repository, and registering it as a project is refused.

## Approaches considered

- **A. Firstmate-style folder hooks plus a session lock (chosen).** The agent's own project-level hook file makes any launch in the folder the manager, and the existing first-owner rule keeps it to one. It needs no shell setup and works from any terminal.
- **B. Shell integration (rejected).** Cezar's existing `eval "$(cezar manager terminal shell)"` wraps `claude` and `codex`. It requires editing the owner's shell startup file, and it doesn't work from terminals that skip it.
- **C. Keep background turns as a fallback (rejected by the owner).** It is the source of the two-mode complexity.

## Design

### Home folder

- **One helper.** `managerHome(manager)` returns `{ root, projectId?, extraRoots }`:
  - for the Workspace manager: `~/cezar/workspace`;
  - for others: the main project's root and its other available projects' roots.
- **Every one-project site routes through it:** `terminal-cli.ts` `terminalProject`, `plan-files.ts`, `terminal-delivery.ts`, `claude-registration.ts`, `claude-screen.ts`, `engine.ts` (`send` and the owner lookups), and `server.ts` `screenProject`.
- **Records.** For the Workspace manager, plan and note records live under `~/.cezar/managers/<id>/records`, read through a manager-level route.
- **Project shell.** Its dock opens in its home through a manager-scoped shell route.
- **Role text.** It names the home and lists every project the manager covers, with id and path.

### Folder hooks

- **Claude.** `<home>/.claude/settings.local.json` gets static hooks that call one command, `cezar manager hook claude <event>`, for SessionStart, Stop and the wake hook (`asyncRewake`, as today). It also grants the stable `cez-manager` tool path. The command resolves the cockpit from `serverStatePath` and the manager from `cwd`, then asks the cockpit to register this session. Lease, generation and token are issued by the cockpit at registration, not baked into files. The file is merged by key, git-excluded through `.git/info/exclude`, and removed with the manager.
  - The command first checks that `cwd` is exactly the home. In a subfolder or worktree it exits silently. In a second session, or with Cezar down, it prints the notice from rules 4 and 5b and stays ordinary.
  - The session runs in whatever terminal started it. The cockpit tracks it by the Claude session id and the process id the hook reports, not by a pty it owns. Only **Start** sessions also appear in the Terminal tab. For a session in the owner's own terminal, the Terminal tab says `Running in your terminal (pid <n>)`.
  - A **Start** launch uses the same file and adds only `--add-dir` and the model and effort flags.
  - The manager skills are delivered the way a plain launch can receive them. The builder verifies whether a project-level skill directory leaks into task worktrees under `.ai/cezar/worktrees`. If it does, skills come through the role's skill index instead of `--plugin-dir`.
- **Codex.** `configureTerminalHook(root, 'install')` runs when a manager is created or its home changes. Today's hooks only act for a session Cezar's wrapper launched (`terminal-cli.ts:217-218,250-252`), and delivery needs the owner socket that only that launch creates. A plain `codex` must therefore be found and addressed through Codex's own local daemon (`thread/loaded/list`, `thread/queue/add`, as in the native probe `test/native/codex-terminal.mts`) *(call)*. The build starts with a live probe proving that on the supported Codex version. If the probe fails, the builder stops and reports back instead of shipping a weaker Codex. A plain `codex` still gets the one-time hook review Codex requires for a project.
- **Workspace home.** Its hook files are written in `~/cezar/workspace`. They are not git-excluded, because the folder is not a repository.
- **Shell integration.** `cezar manager terminal shell` stays for anyone who already uses it, but nothing needs it.

### Holding work for the session

- `send` no longer enqueues a `chat` item. It publishes the user message as `terminalDelivery: { status: 'queued' }` with no generation, and it is delivered by `syncTerminal` when a session registers.
- Follow-ups, attention wakes and manager messages are held in manager state, not tied to a session. Today `stageTerminalWake` (`engine.ts:3187-3196`) stages nothing without a session and binds each wake to one session id, and `scheduleFollowup` (`engine.ts:3169-3173`) falls back to a background turn. Both are reworked. Held items are keyed to the manager, and the session that registers next takes them: in its SessionStart recap for a fresh session, or as one wake for a running one.
- The chat header shows **Start** whenever no session holds the manager, with `<n> waiting` when items are held.
- The engine's queue and `runTurn` remain only if something still needs them. The builder removes the headless paths and their tests, following `AGENTS.md` § Changing a mechanism that already works. Every state whose exit was a background turn must now exit through a session or the owner.

### Usage limit on the manager's own agent

- The session's turn-end hook (or Codex's equivalent) reports a usage-limit or login failure. The chat posts a card: `<agent> is out of usage until <time>` or `<agent> needs you to sign in again`. The card has a **Restart on <other agent>** button for each other configured agent and account.
- A click ends the current session and starts a new one on that agent, through the **Start** path. The first message is the handoff described in goal 5. The manager's agent setting switches to it.

### Messages between managers

- **Commands for every manager:**
  - `cez manager managers [--json]` lists each manager with its home, main and other projects, whether a session is open, the waiting count, and pending cards.
  - `manager say <manager|--project id> "<text>" [--file path]`.
  - `manager messages <manager|--project id> [--limit n]`.
  - `manager start <manager|--project id>` is Workspace-only. It opens the session like **Start**, creating a project's manager first if none exists.
- **Origin.** A message carries `from: { managerId, name, workspace }`. The terminal prefix is either "From the Workspace manager, acting for the client:" or "From the <name> manager (not the client):". The chat chip reads "From <name>".
- **Replies.** The recipient's next settled reply to that message is delivered to the sender's session as a follow-up. It is clipped, and points to `manager messages`.
- **Loop bounds** *(call)*.
  - A sender has one unanswered message per recipient; more are queued behind it.
  - A chain of messages has no depth limit (owner, 2026-12-13).
  - A routed reply never starts anything by itself.
  - A manager can't message itself.

### Workspace-only powers

- `cez manager decide <manager> --action <id> approve|reject [--reason]` goes through the existing `decision` route. The card records "Approved by Workspace" or "Rejected by Workspace".
- `cez manager projects create <name> [--github <owner>]` uses the **New project…** server path, so any GitHub repository it creates is private. The project's manager is created automatically, with its hook files.

### Removing the workspace operator

The operator is removed: `operator.ts`, `cezar operator`, its routes, the Settings card and `operatorFullAccess`. `cezar operator` prints that the Workspace manager replaced it and exits 1. The guard the manager terminal routes share is kept under a new name. An old config with `operatorFullAccess` keeps parsing.

### Cockpit

- **Navigation.** A Workspace button sits in the sidebar and the phone bar. The Workspace manager is pinned first and has no Delete.
- **Chat with no session.** **Start**, the waiting count, and the agent picker for Start.
- **Usage limits.** The **Restart on <agent>** card.
- **Messages.** A "From <name>" chip.
- **Header.** It shows the home folder.
- **Removed:** the autonomy switch, the cadence and jobs editors other than one "Attention check every N minutes" field, the backup-chain editor for manager turns, and the "Open native session" path.

### Docs

- `managers.mdx` is rewritten around the one way to run: home folder, the three ways to start, the lock rule, waiting items, Restart on another agent, the Workspace manager, and messages between managers.
- `docs/managers/harness/*.md`: folder hooks and `--add-dir`.
- `AGENTS.md`, `.env.example` and `docs/reference.md` as in Constraints.

## Left to the builder

- Exact names, shapes and routes, and how each removed background path is retired.
- How a Claude hook in `settings.local.json` proves it is in the holding session. Reuse today's registration and foreground checks.
- How the usage-limit signal reaches Cezar from each agent's session.
- Tests for:
  - home resolution;
  - hook file install, merge and removal, and their no-op outside the home;
  - the lock rule with a second session;
  - held delivery and flush on registration;
  - no headless turn from any path, including send, follow-up, attention, reconnect and usage limit;
  - agent switch on launch;
  - Restart on another agent;
  - the messaging commands, origin, replies and loop bounds;
  - the Workspace-only commands;
  - operator removal.
- Live checks on Claude:
  - a plain `claude` in `~/dev/open-webui` becomes the `open-webui` manager and can read qdts;
  - a cockpit message sent while it is closed waits and arrives on the next start;
  - a second `claude` there stays ordinary;
  - the Workspace button opens `~/cezar/workspace`;
  - Workspace creates a scratch project, starts its manager and messages it, and the reply arrives;
  - a worker finishing wakes the open session.
