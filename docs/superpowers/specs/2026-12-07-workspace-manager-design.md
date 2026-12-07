# Workspace manager: one terminal manager for every project

Design, 2026-12-07. Owner decisions are marked **(owner)**. The author's calls are marked *(call)* and the owner may change them.

## Why

Cezar creates one manager per project automatically. The owner also wants one manager over **all** their projects. They want it ready from first start, opened from a first-class button, and running exactly like a project manager: a real Claude or Codex terminal, the Terminal tab, the Project shell, skills, and plan and note files. It is the place to create projects, work across repos, and direct the project managers. Today a manager that covers all projects only works through cockpit chat. The whole terminal setup assumes one manager, one project and that project's folder (`terminal-cli.ts:47-55`, `claude-screen.ts:177`, `terminal-delivery.ts:32`, `plan-files.ts:27-31`, `opencode-screens.ts:62,92`, `claude-registration.ts:23`, `engine.ts:1932`). No manager can start or talk to another manager.

## Goals

1. **Always present (owner).** Cezar creates one workspace manager on boot when none exists. It is named **Workspace**, covers `projects: 'all'` with write access, and is autonomous. Its home folder is `~/cezar/workspace` (owner). It cannot be deleted, only paused (made inactive). If it is missing, it is recreated on the next boot, the way built-in workflows come back.
2. **First-class button (owner).** A **Workspace** entry is pinned at the top of the managers list. A button in the main navigation, on desktop and phone, opens its chat page directly.
3. **Same terminal setup as a project manager (owner).** On desktop its page has the Chat and Terminal tabs and the Project shell (spec `2026-12-06-manager-terminal-tabs-design.md`).
   - Its terminal starts the manager's agent in `~/cezar/workspace`.
   - Hooks, skills, the plan and note files (`~/cezar/workspace/.ai/cezar/plans|notes`), the role restore after `/clear` and the question and turn-end checks all work there, as they do in a project root.
   - `cezar manager terminal open` run in `~/cezar/workspace` joins it.
   - The Project shell opens in `~/cezar/workspace`.
4. **Reaches every project.** The terminal launches with every registered, available project root as an extra working folder: Claude `--add-dir`, Codex `--add-dir`, and the OpenCode equivalent if one exists, otherwise none. A project registered after launch is included at the next launch. Until then the manager can reach it through its shell.
5. **Creates projects.** A new manager command creates a brand-new project the way the cockpit's **Add project → New project…** does: a fresh git repository in the projects folder (`projectsDir`, default `~/cezar/projects`), plus a private GitHub repository when `gh` is signed in and the manager asks for one. The existing `projects add <folder|URL>` stays.
6. **Directs project managers (owner).** The workspace manager can list project managers, start one (create it if missing, open its terminal if closed), send it a message, and read its recent chat. Replies come back on their own.
7. **Its messages carry the client's authority (owner).** A project manager treats a workspace manager's message as if the client said it: it may approve a plan and start delivery on it. The message is visibly marked as coming from the Workspace manager in the project manager's chat and terminal.
9. **It can decide other managers' approval cards (owner).** A restricted project manager's merge or automation-enable card can be approved or rejected by the workspace manager, as well as by the client.
10. **It replaces the workspace operator (owner).** The workspace manager takes over the role of `cezar operator` and its Settings card (`packages/cezar/src/workspace/operator.ts`, `workspace-operator-card.tsx`): one "all projects" terminal, not two.
8. **Does work itself too (owner).** It keeps every existing manager power across all projects: task create, follow, merge, and the rest.

## Non-goals

- No change to how project managers are created, or to their folders.
- No manager-to-manager messaging other than workspace → project manager and the automatic reply. Project managers do not message each other or start conversations with the workspace manager.
- No second workspace manager.
- Multi-project managers other than the workspace manager (for example a manager over four named projects) still get no project terminal. Giving every manager a home folder makes that possible later; it is out of scope here. A user can still create other managers with `projects: 'all'`; those keep today's chat-only behavior.
- `~/cezar/workspace` is not registered as a project. It never appears in project lists, the switcher, task creation, scoring or worktree cleanup.

## Anti-goals

- Never write project-level agent config into the home folder. `~/.claude` and `~/.codex` are the user's global config, and Cezar never edits `~/.claude/settings.json`.
- No message loops between managers. Unattended model turns must stay bounded.
- No surprise unattended spend. The workspace manager has no watch cadence by default (`cronMinutes: 0`) *(call)*. It spends only when the client talks to it, when one of its jobs runs, or when a reply or task event it follows arrives. Every project already has its own 15-minute manager.

## Constraints

- **Zero-config rules (`AGENTS.md` § Zero config).** This adds a default-on manager and a folder Cezar writes outside `~/.cezar`, so it needs both of these:
  - an opt-out flag, `CEZ_WORKSPACE_MANAGER=0`, documented in `.env.example` and `docs/reference.md`;
  - an "Owner-approved (2026-12-07)" entry in `AGENTS.md` that states the cost: an idle workspace manager makes no model calls.

  `CEZ_MANAGERS=0` also turns it off. Deleting `~/cezar/workspace` must be harmless: Cezar recreates it on the next terminal launch.
- `~/cezar/workspace` is created on demand, the first time the terminal launches or the workspace manager needs a plan file, It is not a git repository, and the terminal code must not require `.git` there (`terminal-cli.ts:49-53` checks `.git` for project roots only). The folder is fixed at `~/cezar/workspace` **(owner)**. Tests may need a `CEZ_WORKSPACE_DIR` override; if one is added, it is documented like any `CEZ_*` variable.
- The supported Claude Code versions (2.1.333, 2.1.336, 2.1.337) and the Codex and OpenCode terminal rules in `docs/managers/harness/*.md` still apply.
- The HTTP API invariants in `AGENTS.md` apply: zod contract first, chained routes, middleware validation, `/api/v1`.

## Approaches considered

- **A. Managers get a home folder (chosen by the owner).** A manager's terminal folder becomes "its home": the single project's root for a project manager, `~/cezar/workspace` for the workspace manager. The one-project checks become home-folder checks. About eight sites change. The concept stays clean afterwards.
- **B. Register `~/cezar/workspace` as a hidden project (rejected).** It reuses the one-project code, but the fake project leaks into every project surface and breaks "covers all projects".

## Design

### The workspace manager record

- **Marker.** A new optional field marks the manager, `workspace: true` *(call: the field name)*. It is optional in the zod contract so old records parse. A store helper finds it, and a boot step makes sure it exists. The boot step runs beside `ensureProjectManagers` (`engine.ts:849`) and is gated on `CEZ_WORKSPACE_MANAGER !== '0'`.
- **Defaults.**
  - name **Workspace** and the next free avatar;
  - `projects: 'all'` with write access and `autonomous: true`;
  - `cronMinutes: 0` and `followUp: true`;
  - instructions that state its role: coordinate all projects, create projects, direct project managers, and do cross-project work itself.
- **Delete.** Deleting is refused (409) with a message to pause it instead. A restored or recreated record keeps its id when its folder state survives *(call)*.
- **Projects picker.** Its project scope picker is hidden or locked to **All projects** *(call)*.

### Home folder

- A single helper, `managerHome(manager)`, returns one of three things:
  - the workspace folder for the workspace manager;
  - the project root for a manager with exactly one write project;
  - `undefined` otherwise.
- Every site listed under **Why** routes through it instead of `projects[0]` and `projects.length === 1`:
  - launch and reopen for the Claude screen, Codex and OpenCode;
  - the saved Claude and OpenCode registrations;
  - terminal delivery eligibility;
  - the plan and note file location;
  - `terminalProject(cwd)`, which becomes "the manager whose home is this folder";
  - the hook install and remove (`manager terminal install|remove`);
  - the skill links (`.agents/skills` for Codex and OpenCode, and the Claude plugin directory).
- **Project id.** Where a site needs a project id (secrets, the access check), the workspace manager has none. Use no project-scoped secret, the same as a multi-project chat manager today *(call)*. Treat its access as write.
- **Codex trust.** Codex hooks need a trusted project. The first Codex launch in `~/cezar/workspace` gets the same one-time hook review as a project.
- **Project shell.** `managerShellProjectId` (web) becomes a home-aware choice. For the workspace manager the dock opens a shell in `~/cezar/workspace`, through a manager-scoped shell route that only opens in that manager's home *(call)*.
- **Plans and notes.** The workspace manager's plan and note files live in `~/cezar/workspace/.ai/cezar/plans|notes`, like a project's. The records Cezar derives from them (today `<project dataDir>/manager-records/records.json`, project-scoped in `packages/contract/src/manager-records.ts` and `/api/v1/p/:projectId/manager-records`) are stored under `~/.cezar/managers/<id>/` for the workspace manager, with a workspace-level read route *(call)*. Deleting `~/cezar/workspace` removes the plan files, as deleting a project's does, and Cezar's records then show them as gone. The hook-side mode readers (`readPlanMode`, the escalation and turn-end checks) take the home folder instead of a project `dataDir`. The cockpit shows the workspace manager's plans and notes on its own manager page, not in a project brief.

### Reaching every project

- At launch, pass each registered, available project root as an extra working folder, up to the agent's limits.
- The role text lists the projects with their ids and paths, so the manager knows where things are.
- A project added later is in the next launch's list. Its role text says to run `cez manager projects` for the current list.

### Creating projects

- `cez manager projects create <name> [--github <owner>] [--template <repo>]` creates the project through the same server path as the **New project…** dialog. That dialog's GitHub repository is always private.
- It is an autonomous action for the workspace manager. For other managers it follows today's `projects add` approval rules.
- After creation the project is registered, its own project manager is created by the existing automatic creation, and the charter task starts as with `projects add` *(call)*.

### Directing project managers

- **New `cez manager` commands, workspace manager only.** Others get a refusal that says what to use instead.
  - `managers [--json]`: each project manager with its project, status, current work and whether its terminal is open.
  - `manager start --project <id>`: create the project's manager if it is missing (same defaults as automatic creation), then open or join its terminal on the cockpit host, as `connect-terminal` does.
  - `manager say --project <id> "<text>" [--file <path>]`: send a client message to that project's manager.
  - `manager messages --project <id> [--limit n]`: read its recent chat as plain text.
- **Sending.**
  - `say` goes through the existing client-message path (`send`), so terminal delivery, queueing while a question is open, and the Claude and Codex wake rules all apply unchanged.
  - The message carries a new optional origin, `from: { managerId, name }` *(call: shape)*. Chat renders it as "From Workspace", the terminal text is prefixed "From the Workspace manager (acting for the client):", and the project manager's role says to treat such messages as the client.
- **Replies.**
  - When the project manager's reply to that message settles, Cezar delivers the reply to the workspace manager as a follow-up event, the same way it delivers a followed task's settle or question. The text is clipped and points at `manager messages` for the rest.
  - Only replies to workspace-originated messages are routed back. Replies to the client's own messages are not.
- **No loops.**
  - Project managers cannot run `say`.
  - A routed reply never wakes a project manager.
  - The workspace manager is capped at one outstanding `say` per project manager. A new `say` while one is unanswered is queued behind it, not rejected *(call)*.
- **Which manager it talks to** *(call)*. `say`, `messages` and `decide` target a project's single active, autonomous manager with write access, the same manager that would own its terminal. A paused manager is refused with a message telling the workspace manager to ask the client; Cezar never unpauses it. With no manager, `manager start` creates one, even when `CEZ_AUTO_PROJECT_MANAGERS=0`, because the request is explicit. With two candidates it refuses and lists them.
- **Opening another manager's terminal** *(call)*. `manager start` opens a terminal through a new route reachable only with the workspace manager's tool identity and only on the local cockpit host. It never goes through the operator's owner-only path.
- **Questions only the client can answer.** These are secrets, logins and payments. A project manager that receives a workspace message still asks the client directly, through its normal question card, for these. Everything else it treats as the client's word.

### Approval cards on other managers

- A new workspace-only command, `cez manager decide --manager <id> --action <id> approve|reject [--reason "…"]`, decides a pending action card on another manager *(call: name and flags)*. It goes through the existing `decision` route, which stays the single place a merge or an enable is performed (`AGENTS.md` § Managers). The route accepts a decision made by the workspace manager's tool identity in addition to the client's.
- The decided card records who decided it ("Approved by Workspace"), in the project manager's chat and in the workspace manager's.
- `cez manager managers` lists each project manager's pending cards, so the workspace manager can see them.
- This widens who can perform a merge or an enable without a human click. Like the other default-on exceptions, it gets its own line in the `AGENTS.md` owner-approved entry.

### Replacing the workspace operator

- The cockpit stops offering the operator. The Settings card becomes a short pointer to the Workspace manager, with a button that opens it.
- `cezar operator` prints that it is replaced and runs `cezar manager terminal open` for the workspace manager *(call)*.
- The operator's HTTP routes (`/api/v1/workspace/operator/open`, `/api/v1/workspace/operator/terminal…`) are a recorded compatibility surface (`BACKWARD_COMPATIBILITY.md` §§ factory D14). They keep answering for one release, marked deprecated there; a later release removes them. The workspace config's `operatorFullAccess` stays readable and is ignored *(call)*.
- If the workspace manager's Project shell needs a non-project shell scope, it does not reuse the operator routes; it gets its own manager-scoped shell route that only opens in the workspace manager's home.

### Cockpit

- A **Workspace** button sits in the main navigation, on desktop and phone *(call: an icon with the label, placed first in the managers area of the sidebar and the phone's bottom bar)*. It opens `/manager/<workspace id>`.
- In the managers list the workspace manager is pinned first with a distinct label. **Delete** is replaced by **Pause**.
- Its page is the normal manager page: tabs, dock and chat. The header names the home folder.
- A project manager's chat shows workspace messages with a "From Workspace" chip.

### Where it exists *(call)*

- It is not created on a single-project cockpit (`caps.singleProject`).
- On a hosted cockpit it is created, and its chat works. Its terminal follows the existing terminal opt-in (`CEZ_TERMINAL=1`).
- A paired phone gets the **Workspace** button and its chat, but no terminal, as for any manager.

### Docs

- `managers.mdx` gets a "Workspace manager" section covering:
  - what it is, and its button;
  - its folder and terminal;
  - creating projects;
  - directing project managers, and the authority its messages carry;
  - cost, and turning it off.
- `docs/managers/harness/*.md` note the home-folder generalisation.
- `AGENTS.md`, `.env.example` and `docs/reference.md` as in Constraints.
- The operator's docs page and `BACKWARD_COMPATIBILITY.md` entries mark the operator replaced and its routes deprecated.

## Left to the builder

- The exact field names, contract shapes and route names.
- The `managerHome` refactor order.
- How the reply-routing hook detects "the reply to a workspace message has settled" from existing turn-end signals.
- The phone bottom-bar layout.
- Tests that pin:
  - boot creation, opt-out and recreate;
  - the refused delete;
  - home resolution for both kinds of manager;
  - every launcher using the home;
  - `--add-dir` lists;
  - `projects create`;
  - each new command's workspace-only refusal;
  - message origin rendering;
  - reply routing and no reverse wake;
  - the one-outstanding queue;
  - the Project shell scope for the workspace home.
- A live check like the terminal-first acceptance cases: the button opens it, its terminal starts in `~/cezar/workspace`, and it creates a scratch project. It starts that project's manager, sends it a task, gets the reply, and the project manager acts on it without asking the client.
