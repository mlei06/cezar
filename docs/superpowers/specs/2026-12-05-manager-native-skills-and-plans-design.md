# Manager skills, native plans and client questions

Status: draft for owner review, 2026-12-05. Branch `local/manager-native-skills`, cut from `local/terminal-first-managers` at `31c6ba11`. This design is separate from the in-flight [terminal-first managers plan](../plans/2026-12-03-terminal-first-managers.md). A second design will cover manager-owned terminals for multi-repo managers and retire background turns. This design targets the manager's long-running terminal session only.

## Why

The client hands a manager a goal and walks away. Two failures keep that from working.

- **The manager stalls on questions it could answer.** In a past trial a manager held a production upgrade, waiting for the client to confirm a backup mechanism, while it had SSH access to the production VM. It should have checked for a backup, built one if missing, documented it, left the client a note and finished the upgrade. A client who returns to find work stalled on something the manager could resolve counts that as total failure.
- **The manager lets the client leave too early.** Planning is the only time the client is present. A manager that discovers a missing credential after the client is gone has to stall or guess.

The owner also wants the manager to work the way its agent already works: plain markdown files at known paths, the agent's own skills and question tool, and as little Cezar-specific protocol as possible.

## Goals

1. Every manager skill and the manager role open with the same short client and manager framing.
2. A `client-intake` skill turns whatever the client brings into an agreed plan, and resolves foreseeable blockers before the client leaves.
3. An `escalate-to-client` skill decides whether a question goes to the client. During delivery the default is to resolve it.
4. Plans are markdown files that every agent can read. A status line in the file marks draft, approved, done or withdrawn.
5. Client notes are markdown files.
6. Manager skills are native skills in the manager's terminal.
7. Native questions go through a check before they reach the client, and reach the cockpit and phone when they do.
8. A turn that ends waiting on the client during delivery is sent back once to resolve the blocker itself.
9. Client-facing text is plain enough for a high school student. Technical detail goes to workers and plan files.

## Non-goals

- Manager-owned terminals for multi-repo managers. That is the next design.
- Background (non-terminal) manager turns. They stay exactly as they are today, and nothing in this design applies to them. The next design retires them.
- Moving existing message delivery onto the new adapter interface.
- Qualifying Claude Code 2.1.337 for the non-experimental manager terminal.
- Replacing the plan and note records. They stay as Cezar's state.

## Anti-goals

- A manager that asks the client nothing during planning. Intake should ask as much as it takes.
- A check that traps the manager. Every hook allows the question or the turn end after one push back.
- A second source of truth the manager must keep in sync by hand. The manager edits markdown. Cezar derives its records from it.
- A longer standing role. Detail belongs in skills. The role stays roughly the length set in `fc5abc16`.

## Current state this builds on

| Piece | Today | After this design |
|---|---|---|
| Plan | JSON record in `.ai/cezar/manager-records/records.json`, written with `records --apply '<json>'`. Workers never see it. | Markdown file in `.ai/cezar/plans/`. Cezar derives the record from it. Workers get the path. |
| Client note | Record, written with `records --apply` or the undocumented `records --note "<title>" --stdin`. | Markdown file in `.ai/cezar/notes/`. Read receipts stay in the record. |
| Project charter | Committed `.ai/project.md`, read on background turns only. | `client-intake` drafts or updates it. The terminal role points at it. |
| Task handoff | `.ai/cezar/runs/<run>.handoff.md` | Unchanged. Skills tell the manager to read it directly. |
| Manager memory | `~/.cezar/managers/<id>/memory.json` | Unchanged. |
| Manager skills | Bundled `manager-skills/` plus `~/.cezar/manager-skills/`. Linked into the working folder of a background manager. Listed by path in a terminal manager's role. | Linked into the terminal project root as native skills. |
| `resolve-task-question` | Policy for worker questions plus the `CEZ:ASK` card format. | Retired. Its policy moves to `escalate-to-client`. Terminal managers ask with the native question tool. |
| Native question tool | A terminal question reaches nobody outside the terminal. | Checked by a hook, copied to the cockpit and phone, answerable there. |

## Approaches considered

**Plan storage.** (A) Markdown as the only source of truth, with Cezar reading plan state from it everywhere. (B) Markdown as the readable copy, with records keeping state and pointing to the file. The owner chose B. Retries, credential waits, withdrawal and task links stay in the records, which carry revisions and history.

**Plan location.** (1) Committed to the project's base branch, like the charter. Workers see it after it lands, but each edit is a commit outside a pull request, and running workers miss mid-task edits. (2) Gitignored, in the project's `.ai/cezar/`, with the path handed to workers. This follows Firstmate, which keeps briefs in its private `data/` and passes paths. The owner chose 2. Task worktrees live under `.ai/cezar/worktrees/`, inside the same root, so every worker can read the path.

**Approval.** (1) A status line in the plan file that the manager flips. (2) A `cez-manager plan approve` command. The owner chose the status line. The manager may approve its own plan. Cezar does not check for client words.

**Harness differences.** Codex exposes a daemon protocol that Cezar proxies. Claude Code exposes hooks and a transcript. OpenCode exposes a server and plugins. The owner chose one adapter interface for the new features, with a Codex, Claude and OpenCode implementation each. Existing delivery code stays as it is.

**Firstmate reuse.** Firstmate's adapters are bash scripts tied to its own state files. The owner chose to take their verified mechanics and tests, not their code. Its MIT license permits carrying logic over with credit.

## Design

### 1. Shared framing

One block, identical text, at the top of the terminal role and every manager skill. A test asserts the copies match. Proposed text (wording is the builder's to polish within the length):

> The user is your client. You are this project's manager and hold the highest authority over its delivery. The client agrees the goal with you and then leaves. From approval until verified delivery you own every decision, blocker and result. Write to the client in plain words a high school student would understand, and keep it short. Put technical detail in task briefs and the plan file.

The plain-language rule draws on `~/.codex/skills/technical-writing`: short everyday words, one thought per sentence, lead with the outcome, no jargon to the client. The client-facing rules go into `client-intake` and `escalate-to-client`, not into the role.

### 2. `client-intake`

Trigger: the client brings new work or changes a goal, and no approved plan covers it. The client may bring a full spec, one sentence, a forwarded email or a slide deck.

The skill tells the manager to:

1. Map the client's goals, challenges and requirements, and why they want it. Ask as many questions as it takes. The client is present now and may not be later.
2. Investigate before proposing. Read the code. Send workers for deep reviews or targeted searches when that is faster. The client can wait.
3. Find every prerequisite for every step, then check each one: vault names with `cez-manager secrets --project <id>`, access by a harmless read, accounts, environments. For example, a deployment update needs the deployment credentials. If they are missing, raise it now.
4. Propose a solution, then write the plan file (section 4) with `Status: draft`. Walk the client through it until they are satisfied.
5. Not let the client go while anything only they can supply is missing.
6. On the client's go-ahead, set `Status: approved` and record their words under **Approval**. Then start delivery.
7. Draft or update `.ai/project.md` when the work changes the project's goals or backlog.

### 3. `escalate-to-client`

Trigger: before asking the client anything, and when a worker asks the manager a question. It replaces `resolve-task-question`.

Content:

- During intake, ask freely.
- During delivery the client is gone. Resolve anything within reach of the manager's access, secrets and workers. A client who returns to find the manager stalled on something it could resolve counts that as an absolute failure.
- The production backup example from "Why", told as the right sequence: check for a backup, build one with best practice if missing, document it in the repo, leave a client note, carry on.
- What still goes to the client, adapted from Firstmate's `ask-user-authority`: a real expansion of the agreed goal, a product call the plan does not settle, a destructive or irreversible step not covered by approval, or something only the client can issue, such as a credential. Ask once, for the smallest action, with a recommendation.
- Worker questions: answer with `cez-manager task answer --project <id> <run> --question <id>`, then confirm the worker resumed.
- When a workaround or delay changes what the client gets or must do, leave a client note (section 5).

### 4. Plan files

Path: `<project>/.ai/cezar/plans/<plan-id>.md`. Add `plans/` and `notes/` to the `.ai/cezar/.gitignore` allowlist (`ensureDataGitignore`) in the same change.

Shape:

```markdown
# <Goal in the client's terms>
Status: draft

## Approval
<The client's words, or the manager's reason when it approves itself.>

## Goal and success
<What the client gets, and how we will know.>

## Prerequisites
- <Vault name, access or client-supplied item> - verified <how>

## Steps
- [ ] build-report: <title>. Needs: <requirements>. Done when: <check>.
- [ ] publish: <title>. Needs: <...>. Done when: <...>.

## Final check
<How delivery is demonstrated. A worker drives the result in a browser step by step and saves a screenshot of each step as task files for the manager.>

## Decisions
- <Date>: <decision and who made it>
```

Status values: `draft`, `approved`, `done`, `withdrawn`.

Cezar watches the folder and derives records:

| Change in the file | Record effect |
|---|---|
| New file, any status | Plan record created. A draft plan does not mark delivery. |
| `draft` to `approved` | Plan becomes active. Delivery mode starts. |
| Step lines added or edited | Steps updated by step ID. |
| `- [x]` on a step | Step marked done. |
| `done` | Plan completed. The manager adds a summary to the charter's Progress section. |
| `withdrawn` | Same as today's `withdraw-plan`. The builder picks how to express `finishInFlight` in the file. |

The plan's ID is its file name. A task started with `--request-id <plan-id>.<step-id>` is linked to that step. This linking is new work: today only `update-step taskIds` links tasks. When the task settles, Cezar marks the step "awaiting verification" in the record. Only the manager's checkbox marks it done, after `verify-task-result`. Cezar never writes the plan file, so the manager is its only author.

`task create` includes the plan file path in each worker's brief. Credential waits and connection retries stay as commands, because they are Cezar actions with timers, not plan content: the manager keeps using `wait-for-credential` and `retry-connection`. The other JSON `records --apply` commands keep working, but no skill or role teaches them.

**File and record conflicts (my call).** The file is authoritative for what it shows: status, goal, steps and checkboxes. The record is authoritative for credential waits, connection retries and task links. A JSON command that changes a field a file-backed plan shows is refused with an error that says to edit the file.

**Existing plans (my call).** An active plan that has only a JSON record counts as approved for the mode line and the hooks. Session-start context lists such plans and asks the manager to write their files. Cezar does not generate files.

**Ownership (my call).** Plan and note files in a project belong to the manager that owns the project's terminal. Other managers on the project keep using records until the multi-repo design.

### 5. Client note files

Path: `<project>/.ai/cezar/notes/<note-id>.md`. A heading for the title, then one or two plain sentences about the consequence for the client. An optional `Plan: <plan-id>` line links it. Cezar creates the note record when the file appears. Read receipts, the Project brief view and "Mark note as read" work as today.

### 6. Native manager skills

When a project is enrolled for a terminal manager (when Cezar installs its terminal hook), Cezar links each manager skill into `<root>/.claude/skills/<name>` and `<root>/.agents/skills/<name>`. It keeps the links out of the client's git through `.git/info/exclude`, and removes them with the terminal hook. Each description opens with "For this project's Cezar manager only:", so an ordinary second session in the same folder ignores them. User overrides in `~/.cezar/manager-skills/` still win on a name. Codex reads skill folders at startup, so linking at enrollment rather than at claim time means the first manager session sees them (my call). The role's path list goes away.

Skill set after this change: `client-intake` (new), `escalate-to-client` (new), `manage-project` (trimmed to delegation and plan-file use), `verify-task-result` (adds the screenshot check), `recover-task`, `manage-harness`. `resolve-task-question` is removed from the bundle. A user override with that name keeps loading. Background turns lose that skill too. Their base prompt already describes the `CEZ:ASK` line, so they keep asking the way they do today.

### 7. Mode line

Cezar tells the manager its mode in plain words, never by inference. The session runs for days, so the line is not repeated on every message. It goes in:

- session-start context, which fires on a new session, a resume, `/clear` and context compaction,
- every hook message from sections 9 and 10.

The manager flips plan status itself, so it knows when its mode changes within a session.

- No approved plan: "No plan is approved. You are planning with the client."
- One or more approved plans: "Plans `<id>`, `<id>` are approved. You are delivering them. New work from the client goes through intake."

### 8. Harness adapter interface

One TypeScript interface, implemented for Codex, Claude Code and OpenCode. Operations:

- **Question asked.** Report a native question with its options. Deliver the client's answer from the cockpit or phone into the waiting session.
- **Turn ending.** Run the turn-end check and, when it fails, send the manager back with a reason.
- **Session start.** Inject the role, the mode line and the plan file paths on a new session, a resume, `/clear` and context compaction. A long-running session compacts its context many times, and the plan files are what carries the work across. Each adapter proves its agent fires this after compaction, or names the event that does.

Each adapter gets a reference note in the repo: tested agent version, exact mechanism and evidence. This follows Firstmate's `.agents/skills/harness-adapters/references/harness/*.md`.

### 9. Question check

The hooks in this section and section 10 read plan state from local files: the `Status:` lines in `.ai/cezar/plans/*.md` and active plans in `records.json` that have no file yet. They never call the cockpit, so they work while it restarts.


Before a native question reaches the client (Claude `PreToolUse` on `AskUserQuestion`, Codex `PreToolUse` on `request_user_input`, OpenCode `tool.execute.before`):

- No approved plan: allow.
- Approved plan: deny the first attempt with the mode line and the owner's message below. Allow a repeat of the same question in the same turn.

The owner's message, kept close to the owner's own words (light copy edits only):

> Proceed with this question only if you are planning with the client and genuinely need their opinion or choice. If you are implementing, the client is long gone and will not be there to answer. If the client comes back and finds you stalled on something you had the ability to resolve, that is an absolute failure. Ask as many questions as you need during planning with the client: that is when it is your job to make their wants and needs clear and to resolve future blockers up front.
>
> Example of a past failure: a manager blocked a production upgrade waiting for the client to provide a verified production backup mechanism, while it had SSH credentials to the production VM. Its job was to use its secrets and full access to check whether production had a backup mechanism. If not, it should have overseen building one with best practices, documented it in the repo, and left the client a note to read when they return. Then it should have carried out the upgrade.
>
> To resolve it yourself, load `escalate-to-client`.

The same message is the turn-end check's push back (section 10).

It is unverified whether Codex 0.172 fires `PreToolUse` for `request_user_input`. If it does not, the Codex adapter catches the question on its existing protocol proxy and the turn-end check (section 10) provides the push back.

### 10. Turn-end check

On turn end (Claude and Codex `Stop`, OpenCode's passive event): when an approved plan is active and the final message waits on the client, push back once with the owner's message from section 9. Waiting means a question to the client or a request for client action. The builder picks the detection and proves it on the acceptance cases.

Carry over from Firstmate's [turn-end guard](https://github.com/kunchenguid/firstmate/blob/23e5584714e6765cc223a1740d385d0e85f8ad8e/docs/turnend-guard.md), credited:

- Claude and Codex block by exiting 2 with the reason on stderr.
- Bound it to one push back per turn using `stop_hook_active`.
- Claude sets `stop_hook_active` on every stop after any rewake, `asyncRewake` included. Cezar's Claude terminal wakes through `asyncRewake`, so the Claude adapter needs its own per-turn budget, as Firstmate's cooperative mode does.
- OpenCode cannot block. Send one bounded follow-up message instead.
- If the hook cannot read its input, let the turn end.

Adapt `tests/fm-turnend-guard.test.sh` cases into the Cezar suite.

### 11. Questions reach the cockpit and phone

A native question that passes the check becomes a question card in manager chat. Paired phones get the existing notification. The card's answer goes back into the waiting native question through the adapter: Codex by answering the server request on the proxy, Claude by the mechanism the builder proves works. Whichever surface answers first wins, and the other closes.

While a native question waits, the session cannot take input. Worker reports and cockpit messages wait in Cezar's existing durable delivery and reach the session after the answer. The cockpit shows the manager as waiting on the client, so the client knows why work has paused.

### 12. Charter pointer

Add a pointer to `.ai/project.md` to the terminal role. Today only background turns read the charter.

## Acceptance

1. **Intake.** The client asks for a deployment update and the vault has no deployment credential. The manager raises it before approval. The plan file lists it under Prerequisites.
2. **Self-resolution.** With an approved plan, a worker reports that no production backup exists and the manager has SSH access. The manager checks, has one built and documented, leaves one note, and completes the upgrade. The client gets no question.
3. **Question check.** During delivery the manager calls its question tool about the approved plan. The hook pushes back once and the manager resolves it. During intake the same call goes straight through.
4. **Turn end.** During delivery a turn ends waiting on the client. It is pushed back once, and the following stop is allowed. On Claude this holds after an `asyncRewake` cockpit message.
5. **Mirroring.** A native question passes the check. It appears as a card in the cockpit and on a paired phone. Answering on the phone resumes the terminal session.
6. **Plan files.** Flipping the status line activates the record. A linked task's settlement marks its step awaiting verification. The manager's checkbox marks it done. A worker's brief contains the plan path and the worker can read it.
7. **Native skills.** `/client-intake` runs in the Claude and Codex manager terminals. `git status` in the project shows none of the links.
8. **Long-running session.** After `/clear` and after a context compaction, the manager still states its mode and continues the approved plan from its file. A worker report that arrives while a native question waits reaches the session after the answer.
9. **Repeat QDTS.** The CRIT question on QDTS goes straight to the repository with no detour. The cause was fixed in `31c6ba11`, so this case is a regression check, not a work item.

Each case runs on Claude Code and on Codex (once its usage limit resets), and on OpenCode where the adapter can do it.

## Left to the builder

- Final wording of the framing block and the skills, within the length and writing rules above.
- How Cezar watches the plan and note folders, and how file edits map onto record revisions.
- Turn-end "waiting on the client" detection.
- The Claude mechanism for answering a native question from the cockpit.
- How `withdrawn` expresses `finishInFlight`.
- Order of work, as long as the gitignore allowlist lands with the first file Cezar writes.
