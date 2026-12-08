# Main projects, the workspace manager, and messages between managers

Design, 2026-12-07. Owner decisions are marked **(owner)**. The author's calls are marked *(call)*; the owner may change them.

## Why

The terminal manager setup assumes one manager, one project, and that project's folder. The assumption appears in `terminal-cli.ts:47-55`, `claude-screen.ts:177`, `terminal-delivery.ts:32`, `plan-files.ts:27-31`, `opencode-screens.ts:62,92`, `claude-registration.ts:23` and `engine.ts:1932`. The owner needs three things it rules out:

1. **Multi-repo managers.** The owner regularly works across repos, for example open-webui with qdts and tms-mcp. Their `open-webui` manager already covers four projects, so it gets no terminal at all. Its cockpit Terminal tab falls back to a native-session handoff that cannot work without a saved chat conversation.
2. **A workspace manager.** One always-present manager over every project, opened from a first-class button. It creates projects, coordinates the other managers, and runs exactly like a project manager. It replaces the workspace operator, which is removed.
3. **Managers that talk to each other.** No manager can start or message another today.

A related bug is in scope. Several of the owner's managers run Claude with a Codex model, `gpt-6.2-sol`, apparently left behind when the agent was switched. Every turn fails, so no conversation is ever saved.

## Goals

1. **Every manager has a main project (owner).**
   - The main project is the first entry of its project list. The terminal starts in its folder.
   - Hooks, skills, plan and note files, role restore, and the question and turn-end checks all live there.
   - Typing `claude` or `codex` in that folder, or running `cezar manager terminal open` there, joins it.
   - The manager's other projects are access only. It can start tasks in them, read them, and reach them from its shell.
   - A manager with one project behaves exactly as today.
2. **Its terminal reaches its other projects.** At launch the terminal of a manager with named projects gets every other connected, available project root as an extra working folder: Claude `--add-dir`, Codex `--add-dir`, and the OpenCode equivalent if one exists. A project attached after launch is included at the next launch. Until then it is reachable from the shell.
3. **The main project is chosen explicitly.** Manager settings gain a **Main project** choice. The picker never reorders the list silently.
4. **One terminal manager per main project** *(call)*.
   - When two active managers share a main project, only one owns its terminal: the one that already owns it, otherwise the older one. The other one's Terminal tab says which manager owns the folder.
   - Automatic per-project creation skips a project that is already some active manager's main project.
5. **The workspace manager (owner).**
   - Cezar creates one on boot when none exists. It is named **Workspace**, covers `projects: 'all'` with write access, is autonomous, and has its home in `~/cezar/workspace` **(owner)**.
   - It cannot be deleted, only paused. If it goes missing it is recreated.
   - It has the same terminal setup as any manager, with its home folder instead of a project.
   - It replaces the workspace operator, which is removed **(owner)**.
6. **A first-class Workspace button (owner).** A **Workspace** entry is pinned at the top of the managers list. A button in the main navigation, on desktop and phone, opens its page directly.
7. **Any manager can talk to any other (owner).** Every manager can list managers, start one, message one, and read its recent chat. Replies come back to the sender on their own.
8. **Authority of a message (owner).**
   - From the **workspace manager**: the receiving manager treats it as the client's own word.
   - From **any other manager**: the receiving manager knows it comes from a separate manager, not the client. It still acts on it without the client's go-ahead. It may plan, approve its own plan and deliver.
   - Either way, secrets, logins and payments still go to the client through a question card.
9. **The workspace manager can decide other managers' approval cards (owner).** Another manager's merge or automation-enable card can be approved or rejected by the workspace manager, as well as by the client.
10. **The workspace manager creates projects.** It can make a brand-new project the way **Add project → New project…** does, in addition to today's `projects add <folder|URL>`.
11. **Bug fixes.**
    - Switching a manager's agent clears a model the new agent cannot use. An existing mismatch is reported in the manager's header with a one-click fix.
    - The Terminal tab offers **Open native session** only when there is a conversation to reopen. Otherwise it says why it cannot open.

## Non-goals

- No change to project managers that have one project, beyond the shared plumbing.
- No terminal for a manager whose list is `'all'`, except the workspace manager.
- `~/cezar/workspace` is never registered as a project.
- Managers do not get new access. Cross-project reach is still exactly the manager's project list and per-project access.

## Anti-goals

- Never write project-level agent config into the user's home folder. `~/.claude` and `~/.codex` are global config, and Cezar never edits `~/.claude/settings.json`.
- No message loops between managers. Unattended model turns stay bounded.
- No surprise unattended spend. The workspace manager has no watch cadence by default (`cronMinutes: 0`) *(call)*.

## Constraints

- **Zero config (`AGENTS.md` § Zero config).** This change adds a default-on manager, a folder Cezar writes outside `~/.cezar`, manager-initiated model turns in other managers, and a manager approving merges. It therefore needs:
  - an opt-out, `CEZ_WORKSPACE_MANAGER=0`, in `.env.example` and `docs/reference.md`. `CEZ_MANAGERS=0` also disables it.
  - an "Owner-approved (2026-12-07)" entry in `AGENTS.md`, stating three costs. An idle workspace manager makes no calls. A manager message buys at most one turn in the receiving manager per hop. The workspace manager can approve merges and enables.
- `~/cezar/workspace` is created on demand and is not a git repository. The terminal code must not require `.git` there. Deleting the folder is harmless, because Cezar recreates it. A `CEZ_WORKSPACE_DIR` override may be added for tests and documented.
- Supported Claude Code versions (2.1.333, 2.1.336, 2.1.337) and the terminal rules in `docs/managers/harness/*.md` still apply.
- HTTP invariants (`AGENTS.md`): zod contract first, chained routes, middleware validation, `/api/v1`. The operator routes are a recorded compatibility surface (`BACKWARD_COMPATIBILITY.md`, factory D14); their removal is recorded there.

## Approaches considered

- **A. Managers get a home folder (chosen by the owner).** A manager's terminal folder becomes its home: the main project's root, or `~/cezar/workspace` for the workspace manager. The one-project checks become home checks. About eight sites change. The concept is clean afterwards and covers both multi-repo managers and the workspace manager.
- **B. Register `~/cezar/workspace` as a hidden project (rejected).** It would leak into every project surface, and it does nothing for multi-repo managers.

## Design

### Home folder

- **One helper.** `managerHome(manager)` returns `{ root, projectId? }`:
  - the workspace folder for the workspace manager;
  - the main project's root and id when the manager has write access to it;
  - `undefined` otherwise.
- **Every one-project site routes through it:**
  - launch and reopen for Claude, Codex and OpenCode;
  - saved Claude and OpenCode registrations;
  - terminal delivery eligibility;
  - plan and note file location, and the hook-side mode readers (`readPlanMode`, the escalation and turn-end checks);
  - `terminalProject(cwd)`, which becomes "the manager whose home is this folder";
  - hook install and remove;
  - skill links;
  - `managerShellProjectId` (web).
- **The workspace manager has no project id.**
  - It gets no project-scoped secrets, the same as a multi-project chat manager today *(call)*.
  - It has write access.
  - Its Project shell opens through a manager-scoped shell route limited to that manager's home *(call)*.
- **Records.** For a project home, plan and note records stay where they are today (`<project dataDir>/manager-records`). For the workspace home they are stored under `~/.cezar/managers/<id>/`, with a workspace-level read route, and shown on the manager's own page *(call)*.
- **Codex trust.** The first Codex launch in a new home gets the usual one-time hook review.
- **Role text.** It names the main project, the other projects with their ids and paths, and points to `cez manager projects` for the current list.

### Main project in the cockpit

- The manager settings gain a **Main project** select listing the manager's named projects. Changing it moves that project to the front of `projects`.
- A running terminal keeps its folder until it next starts. The settings say so.
- The `open-webui` case: its main project is open-webui, and its terminal opens in `~/dev/open-webui` with the other three projects as extra folders.

### The workspace manager record

- **Marker.** An optional `workspace: true` field marks it *(call)*. It must be optional so old records still parse.
- **Boot.** A boot step beside `ensureProjectManagers` (`engine.ts:849`) makes sure it exists. It is gated on `CEZ_WORKSPACE_MANAGER !== '0'` and skipped on a single-project cockpit.
- **Defaults.**
  - name **Workspace**, the next free avatar;
  - `projects: 'all'` with write access;
  - `autonomous: true`, `cronMinutes: 0`, `followUp: true`;
  - instructions covering coordination, project creation and cross-project work.
- **Lifecycle.** Delete is refused (409) with a pointer to Pause. The project picker is locked to **All projects**.
- **Hosted and phone** *(call)*. On a hosted cockpit it exists with chat, and its terminal follows the terminal opt-in. A paired phone gets the button and its chat.

### Messages between managers

- **New `cez manager` commands, available to every manager:**
  - `managers [--json]`: every manager with its main project, other projects, status, current work, whether its terminal is open, and pending cards;
  - `manager start <manager|--project id>`: start a project's manager, or open or join a manager's terminal on the cockpit host. If the project has no manager, one is created with automatic-creation defaults, even when `CEZ_AUTO_PROJECT_MANAGERS=0`, because the request is explicit. A paused manager is refused and never unpaused;
  - `manager say <manager|--project id> "<text>" [--file path]`;
  - `manager messages <manager|--project id> [--limit n]`.
- **Choosing the target** *(call)*. A `--project` target means the project's terminal owner: the active manager whose main project it is. If there is none, it means its single active, write-access manager. With several candidates the command refuses and lists them.
- **Delivery.**
  - A `say` goes through the existing client-message path (`send`), so terminal delivery, queueing while a question is open, and the wake rules apply unchanged.
  - The message carries an optional origin, `from: { managerId, name, workspace: boolean, hop: number }` *(call: the shape)*.
  - In chat it renders as "From <name>". In the terminal it is prefixed with either "From the Workspace manager, acting for the client:" or "From the <name> manager (not the client):".
  - The role text states the authority rules from goal 8.
- **Replies.** When the receiving manager's reply to a manager message settles, Cezar delivers it to the sender as a follow-up event, like a followed task's settle. The text is clipped and points to `manager messages`. Only replies to manager-originated messages are routed back.
- **Loop bounds** *(call)*.
  - A sender has at most one outstanding message per recipient. Further ones queue behind it.
  - A message sent during a turn that is answering a manager message carries `hop + 1`. At hop 3 the command refuses and tells the manager to ask the client.
  - A routed reply never starts a new conversation on its own. Only the receiving manager's own turn can send.
  - A manager cannot message itself.
- **Opening another manager's terminal.** Any manager may do this, through a new manager tool route that works only on the local cockpit host *(call)*.
- **Caller identity: trust the tool (owner).** A manager is identified by the manager id its `cez manager` tool sends (`CEZ_MANAGER_ID`, the URL path in `manager-cli.ts`). There is no per-manager secret. The engine enforces the rules from that id: workspace-only commands, the authority labels, the hop and queue limits. This guards against a manager using its tool wrongly, not against a manager that bypasses the tool and calls the cockpit directly. Terminal managers already have full shell access, so that limit is accepted and documented in the harness notes.

### Approval cards on other managers (workspace manager only)

- `cez manager decide <manager> --action <id> approve|reject [--reason "…"]` goes through the existing `decision` route, which remains the single place a merge or an enable is performed. The route accepts the workspace manager's tool identity in addition to the client.
- The card records "Approved by Workspace" in both chats.
- Other managers get a refusal that tells them to message the workspace manager or the client.

### Creating projects (workspace manager)

- `cez manager projects create <name> [--github <owner>] [--template <repo>]` uses the same server path as **New project…**, so a GitHub repository it creates is private.
- Afterwards the project's own manager is created automatically and the charter task starts, as with `projects add` *(call)*.

### Removing the workspace operator (owner)

- The operator is removed, not kept as a fallback: `packages/cezar/src/workspace/operator.ts`, the `cezar operator` command, the Settings card (`workspace-operator-card.tsx`), its routes (`/api/v1/workspace/operator/open`, `/api/v1/workspace/operator/terminal…`) and the `operatorFullAccess` config key's handling.
- A cockpit without a workspace manager (opted out, single-project, or `CEZ_MANAGERS=0`) has no all-projects terminal. That is accepted.
- `cezar operator` prints that it was replaced by the Workspace manager and exits non-zero.
- The removal is recorded in `BACKWARD_COMPATIBILITY.md` (factory D14 entries marked removed, with the date), and `bc-route-inventory.test.ts` is updated. A config file that still has `operatorFullAccess` keeps parsing (passthrough) and the key is ignored.
- What the operator could do and the workspace manager does differently:
  - Its terminal runs the manager's agent with the usual terminal-manager access, a full shell, so configuring harnesses, skills, MCP servers and settings still works from it.
  - Its background turns stay fenced like every manager's (`bash-policy.ts`).
  - The operator's launch flags map to the manager's own agent settings (agent, account, model, effort).
  - It gets no `--add-dir`, because it covers every project. Its role text lists each project's id and path instead *(call)*.

### Cockpit

- **Navigation.** A **Workspace** button opens `/manager/<workspace id>` *(call)*. It sits first in the sidebar's managers area and in the phone bottom bar, as an icon with a label.
- **Managers list.** The workspace manager is pinned first and offers Pause instead of Delete.
- **Message chips.** Manager-originated messages carry a "From <name>" chip.
- **Header.** The manager header names the home folder.

### Bug fixes

- **Agent switch.** Changing a manager's runner, or its first agent in the chain, drops a `model` the new runner does not list. It uses the runner's known models; an unknown model is dropped. The header shows "Model <x> isn't available on <agent>" with **Use default** for records that already mismatch.
- **Native session button.** `connect-terminal` returns, for an `ordinary` manager, whether a reopenable conversation exists. The body shows **Open native session** only then. Otherwise it explains that the manager has no saved conversation yet and suggests sending it a message first.

### Docs

- `managers.mdx`: main project and extra projects; the Workspace manager (button, folder, terminal, creating projects, approvals, cost, turning it off); messages between managers and their authority.
- `docs/managers/harness/*.md`: the home folder and `--add-dir`.
- `AGENTS.md`, `.env.example` and `docs/reference.md` as in Constraints. Remove the operator's docs and record its removal in `BACKWARD_COMPATIBILITY.md`.

## Left to the builder

- Exact field, contract and route names, and the refactor order. Start with `managerHome` and the eight sites, which gives multi-repo terminals. Then the workspace manager. Then messaging, then cards and project creation, then the operator removal and cockpit polish.
- How reply routing detects that the reply to a manager message has settled.
- Phone bottom-bar layout.
- Tests that pin:
  - home resolution, for one project, a main project with extras, the workspace manager, and a read-only main project;
  - each launcher using the home, and the `--add-dir` lists;
  - single terminal ownership per main project, and automatic creation skipping;
  - the workspace manager: boot, opt-out, recreate, refused delete, single-project skip;
  - each messaging command: target resolution, authority prefixes, reply routing, one-outstanding queue, hop limit, no self-message, paused-target refusal;
  - `decide` limited to the workspace manager, through the `decision` route;
  - `projects create`;
  - the model-mismatch fix and the native-session gating.
- Live checks, like the terminal-first acceptance cases:
  - `open-webui` gets a terminal in its folder that can read qdts;
  - the Workspace button opens a terminal in `~/cezar/workspace`;
  - the workspace manager creates a scratch project, starts its manager and messages it. That manager acts without asking the client, and its reply comes back;
  - a peer message from `open-webui` to QDTS is labelled "not the client" and is acted on.
