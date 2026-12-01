# The self-improving factory

Status: draft v5.65, 2026-12-01. Fork: `mlei06/cezar`, trunk `factory`. Spec owner: the overseer (see the roadmap). Implementation plan: `2026-11-25-self-improving-factory-roadmap.md`. Findings during the build: `2026-11-25-self-improving-factory-observations.md`.

## TLDR

Cezar already runs a factory: managers turn outcomes into tasks, tasks run workflows on agents, and pull requests come back for review or merge. What it lacks is the loop that makes the factory better over time. This spec adds that loop, modelled on Warp's software factories and adapted to a local, zero-config cockpit run by one person:

1. **Factory as code, using what Cezar already has.** A project's factory is the set of files it commits: workflows, skills, scorers, benchmarks and AGENTS.md. Workflows double as Warp's agent roles: one file says which model, skill, secrets and budget a kind of task gets. Policy (thresholds, approvals, the judge) stays in Cezar's settings, global with per-project overrides, out of reach of the loop.
2. **Agents know what they have.** List commands for managers; a capability block in every task's prompt (its secrets, workflows and skill); secret descriptions; optional secret narrowing.
3. **Bounded tasks.** A per-task token and time budget that wakes the manager when crossed.
4. **Scoring.** After every run, scorers (each a rubric, labels with scores, a pass threshold) are judged by a cheap, self-hosted model. The judge reads Cezar's existing metrics plus the full transcript. A failing score names one to three root causes, each with a target: the place its fix belongs.
5. **Self-improvement.** Root causes are routed to the queue of whoever can fix them: the project or the harness. A deterministic timer starts an improvement run when a queue fills or ages; the manager or the owner can also start one. The run clusters the causes and opens a pull request of redrafts that lists the regressions it addresses.
6. **Verification and replay.** Every run records its starting commit and harness version, so any task can be replayed from its original input with one thing changed (harness release, workflow, model, skill or brief), as a variant beside the original, and compared by score. Benchmarks are saved collections of replays. Before/after comparison of scores checks a change after it merges.
7. **A self-maintaining harness.** The Cezar fork is a project with its own manager. Cezar runs from pinned releases, so a harness change ships through a benchmarked release with automatic rollback.
8. **Managers that run ungated.** Every manager follows the same operating rules (D11): reviews only for runtime changes, its own decision after two review rounds, ambiguities decided and recorded for the owner to audit, and shared-machine limits on test runs.
9. **A manager that leads the project.** Each project keeps a committed charter (vision, goals, a ranked backlog, progress). Its manager drafts and maintains it, scales effort to the job, writes self-contained briefs, proposes and starts work within the vision on its own, and reports progress against the goals (D12).

## Contents

- Evidence, Principles, Glossary
- Reuse map: what Cezar already has, part by part
- Decisions D1–D15
- Data model and storage
- Settings, CLI and API reference
- Failure handling and edge cases
- Security and privacy
- Zero config and compatibility
- Already shipped, Modules, Tests and acceptance, Open questions, Changelog, Sources

## Evidence (first end-to-end test, 2026-11-25)

The first end-to-end test: an autonomous manager on a frontier model, asked only to deploy a project's new upstream release to production. (Project-specific details live in that project's own repository.)

| What happened | Root causes | Where the fixes live |
|---|---|---|
| A round trip to the user for SSH access the agents already had (`DEPLOY_*` host) | agents weren't told their secrets | harness: capability block (D3) |
| The upgrade task ran 25+ min: 116 model calls averaging 93k tokens of context (10.7M input in all), with 62% of the time spent in the model | a 77k-character first read (docs) carried by every call; a brief that said "read the docs"; builds polled through the model | project: a shorter required reading list; the manager's brief; harness: budget (D4) |
| The task rebuilt backup and staging scripts that already existed | the helpers sat in an ignored folder, invisible to task worktrees | project: helpers inside a committed skill |
| A workflow task invented secret names and grew the scope | no list of secrets; a loose brief | harness: D2/D3; project: a deploy workflow |
| 7 review runs voted "reject" with no findings | reviewers couldn't read Azure PR diffs | harness: fixed in `6a00d2387` |
| The manager playbook leaked into task agents | installed globally | harness: fixed in `6f8519c88` |
| Two stray managers | test sandboxes got automatic managers | harness: fixed in `6f8519c88` |

One task often has several causes in different places. That's why a failure carries up to three (D5).

## Principles

- **The manager stands in for the owner, through the same doors.** Creating a task by hand (a project's New task: description, workflow, model, skill) stays the first-class path, and every addition here (workflows, the capability block, budgets, scores) applies to hand-made tasks exactly as to the manager's. The manager creates and oversees tasks through those same task paths; it never gets a mechanism the owner can't use by hand.
- **Zero config.** Every file is optional. Cezar ships default workflows, scorers and settings, and an empty repo still gets scoring and self-improvement.
- **Reuse before adding.** Extend Cezar's workflows, settings, metrics and automations; add a concept only when nothing existing can carry it.
- **Fixes as pull requests.** Every improvement is a reviewed diff. Nothing rewrites factory files in place.
- **Redrafts, not additions.** A self-improvement change rewrites the guidance it touches and removes what's outdated. Skills and AGENTS.md get shorter or stay the same length unless the PR says why.
- **Policy is not factory.** What the loop may edit (workflows, skills, docs, code, scorer rubrics) lives in repos. What governs the loop (thresholds, approvals, judge, scope) lives in settings, which the loop can't change.
- **Nobody grades their own grader unseen.** Changes to scorers, the judge settings, `improve-factory` and its skill, and `harness-release` get the review D11.2 gives them: every self-improvement PR gets an independent review task (D6), a runtime change (including the `improve-factory` and `harness-release` workflows) gets one, and a skill, rubric or docs-only PR outside self-improvement merges after the manager's own diff check. The overseer audits each one after merge and reverts what weakens the grader (v5.39).
- **Deterministic where possible.** Metrics, routing, triggers, guards and bookkeeping are code. Models do only the judging, clustering and writing.

## Glossary

| Term | Meaning |
|---|---|
| Owner | the person the factory works for |
| Overseer | the agent outside Cezar that, during the build, prompts and watches the harness manager and owns this spec (roadmap) |
| Factory | a project's committed definition of how agents work on it: workflows, skills, scorers, benchmarks, AGENTS.md |
| Harness | Cezar itself: engine, runners, grants, hooks, system prompts, manager skills, built-in workflows and scorers |
| Harness project | the registered project whose repository is the harness (the Cezar fork) |
| Manager | the long-lived agent that owns outcomes for its projects (Warp's foreman) |
| Task | one run of a workflow, with its own branch and worktree |
| Task workflow | a workflow used as a role: usually one agent step that fixes the model, skill, secrets and budget for a kind of task |
| Scorer | a rubric, labels with scores, a pass threshold, a sample rate |
| Score | one scorer's verdict on one run |
| Failure | a failing score; it carries 1–3 root causes |
| Cause | one root cause: category, target, evidence, fix |
| Queue | the unprocessed causes owned by one project, or by the harness |
| Improvement run | a task that turns a queue's batch into a pull request |
| Cluster | causes an improvement run judged to share one underlying problem |
| Benchmark | reference tasks with success criteria, run across configurations and scored |

## Reuse map: what Cezar already has, part by part

Every part of this spec builds on something Cezar already has. Where a part needs something new, the reason is given. The decisions below follow this map.

| Spec part | What Cezar already has | Use | What's new, and why |
|---|---|---|---|
| Factory files (D1) | workflows in `.ai/cezar/workflows/`; skills with local-first discovery; AGENTS.md; workflow validation (`stepsIssue`, `graphIssues`, `POST /workflows/parse`); the `.ai/cezar/.gitignore` allowlist | reuse | scorer and benchmark files, which have no home today; `cez factory check` wraps the existing validators and adds theirs |
| Settings (D1) | workspace `~/.cezar/config.json` and project `.ai/cezar/config.json`, with the schema rules (every field optional with `.catch`, `mergeWriteWorkspaceConfig`), and the Settings frame | extend | a `factory` section in both |
| Task workflows (D2) | per-step runner, model, effort, skill, allowed tools; step choice wins over task and project defaults; built-ins via `builtIn()` in `workflows/templates.ts`; `secrets:` on check steps; `budgetUsd` on dispatched subtasks; `.ai/agentic.config.json` `validation.commands` | extend | workflow `budget:`, agent-step `secrets:`, three built-in task workflows |
| List commands (D3) | `cez-manager workflows`; the `/models`, `/skills`, `/secrets` and `/workflows` routes; agent accounts in `cez-manager status`; manager tools forward in process to existing routes | reuse | thin `cez-manager` commands over the existing routes |
| Capability block (D3) | the run's system prompt is composed from global, project, workflow and skill instructions and saved on the run (`systemPrompt`) so Continue reuses it; secrets are already injected | extend | one more composed section, saved with the rest |
| Secret descriptions (D3) | the secret store keeps metadata (audiences, `updatedAt`) beside the encrypted value | extend | a `description` field |
| Budgets (D4) | dispatch's `budgetUsd`: a child's budget is carved from its parent's, and a run that reaches it parks at turn end and stops auto-continuing; usage-limit parking; manager follow-up events | rework | one run budget with `usd`, `tokens` and `minutes`, for every run; the existing park behaviour stays for dispatch children, and top-level runs notify instead |
| Metrics (D5) | run record tokens, cost, times, diff stats, models, peak memory, live context; per-step usage counters; the plan-usage ledger; event timestamps; `TurnStatsCollector` (manager turns only) | reuse | `TurnStatsCollector` extended to task sessions; a derived summary file |
| Judge (D5) | one-shot model calls for commit messages, titles and branch names: `createRunner` + `runner.run({ allowedTools: [] })`, two attempts with the rejection reason, a timeout, and `trackOneShot` with `INTERNAL_CONSUMERS` in the usage ledger | reuse | an `INTERNAL_CONSUMERS.scoring` entry; the judge prompt and validation |
| Score columns and panels (D5) | the Tasks table's column system (tokens, cost, CPU, memory, plan limit…) and column menu; task detail panels; the plan-usage chip | extend | three columns and a Scores panel |
| Improvement trigger (D6) | automations: a coordinator, event sources (`github`, `schedule`, `tracker`), dedupe and receipts, the execution log, skipped-with-reason entries, and reporting each run to a manager | extend | a `factory` event source that fires when a queue passes its threshold or age; the guards live in the source; a built-in automation per project launches `improve-factory` |
| Improvement runs (D6) | ordinary tasks; manager follow-ups; `review-pr`; manager merge; draft PR and mark-ready nodes (GitHub and Azure) | reuse | the `improve-factory` workflow and skill; queues and bookkeeping, which have no home today |
| Replay (D8) | parallel variants (spec 010): runs sharing a `groupId`, each with a `variant` label, grouped in the task list, compared side by side in `/groups/:groupId`; `task retry` with another runner or model; the run's saved `workflowDef` and `systemPrompt` snapshots | extend | run identity (`startCommit`, `harnessVersion`); variants with per-variant overrides and a replay source; score columns in the Compare view |
| Benchmarks (D8) | variants and the Compare view (above) | extend | suites: saved replays with success criteria, run as a matrix |
| Harness releases (D9) | self-update: installs in `~/.cezar/versions/<id>` with a `current` link and `~/.cezar/bin` launchers; `cezar install` packs and installs the running build; `cezar use <id>` switches (rollback); `cezar link`; supervisor restart (`CEZ_SUPERVISED=1`); version pruning with in-use leases | reuse | the `harness-release` workflow around them: wait for idle, the health check with automatic `use <previous>`, the staging cockpit, the release log |
| Project lead (D12) | manager short sessions that restart from cezar-owned memory (spec 2026-11-21); `manage-project`; manager jobs | extend | the `.ai/project.md` charter, read at every session start and written back after each outcome; the skill rewrite |
| Reports (D10) | manager jobs; HTML artifacts in a task's Assets (sandboxed, CDN allowlist) | reuse | the report content |
| Proactive triggers (D10) | schedule automations; the built-in `fix-ci` workflow; GitHub check events | reuse | a `credential-health` workflow per project; on Azure Repos, CI failures need an Azure event source (backlog) |
| Events (all) | the workspace SSE bus, and the WebSocket topic bus | reuse | new event kinds only |

## Decisions

### D1. Factory as code, and where settings live

**What a project commits** (all optional, all existing Cezar locations except scorers and benchmarks):

```text
AGENTS.md                                project facts and rules
.ai/cezar/workflows/*.yaml               workflows, including task workflows (D2)
.ai/skills/<name>/SKILL.md (+ scripts/)  skills, with their helper scripts
.ai/cezar/scorers/<name>/scorer.md       scorers (D5)
.ai/cezar/benchmarks/<suite>/            benchmarks (D8)
```

A project file overrides a built-in with the same name. `cez factory check` validates them all and is a check step any workflow can run. It checks:
- the schemas;
- cross-references (a workflow's skill exists; a scorer's workflows exist; a suite's tasks exist);
- that every scorer has a passing and a failing label.

An invalid file is reported, and the last valid version stays in effect.

**Policy lives in Cezar's settings**, global first with per-project overrides, like every other Cezar setting:
- **Global** (`~/.cezar/config.json` → `factory`, Settings → Global → Factory): the judge, sample rates, the default task budget, the default self-improvement policy, the harness project.
- **Per project** (`.ai/cezar/config.json` → `factory`, Settings → project → Factory): overrides of the budget and the self-improvement policy (thresholds, approval, scope, on/off).
- **Built-in defaults** apply when neither sets a value (D7). The keys are in "Settings, CLI and API reference".

There is no `factory.yaml`. Its contents were policy, and policy must stay outside what an improvement run can edit.

### D2. Task workflows: model, skill, secrets and budget as one file

Cezar's workflow step already sets the runner, model, effort, skill, allowed tools and prompt, and it already wins over the task and project defaults. So a reusable kind of task (Warp's role) is a workflow, usually with one agent step. Two additions make it complete:

- **`budget:`** on the workflow: `{ tokens, minutes }` for the whole run (D4).
- **`secrets:` on agent steps**: an optional list that narrows which `agents`-audience secrets the step receives. Without it the step gets all of them, as today. The current load error for `secrets:` on an agent step is lifted. On a check step `secrets:` keeps its existing meaning.
  - **On Continue, retry or a runner/account switch:** the continued session uses the allowlist of the agent step whose session it resumes, as recorded when that step actually launched. When that can't be determined (no launched step recorded, or the step is ambiguous), it uses the **narrowest** policy: the intersection of every agent step's allowlist in the workflow, where an omitted list counts as "all" and `[]` as none. Never widen on doubt. (v5.4, settled after two review rounds found corner cases.)

```yaml
name: operate
description: Run a known workflow or script and report the result; low reasoning.
budget: { tokens: 800000, minutes: 20 }
steps:
  - id: work
    runner: opencode
    model: low-reasoning   # resolved from the machine's `factory.models.lowReasoning` setting
    prompt: "{{task}}"
```

**Built-in task workflows** ship in the harness, next to `quick-task` and `review-pr`:

| Workflow | Runner and model | Budget | Use |
|---|---|---|---|
| `implement` | ordinary task route | 3M, 30 min | coding and fixes; ends at a PR |
| `plan` | ordinary task route, read-only | 1.5M, 20 min | specs, investigation, design |
| `review-pr` (exists) | ordinary task route, read-only | 1.5M, 20 min | PR review |
| `operate` | the machine's low-reasoning model (`factory.models.lowReasoning`) | 800k, 20 min | running known workflows or scripts, status, summaries, moving docs |
| `improve-factory` | project default | 4M, 45 min | improvement runs (D6) |

**`implement` validates with check steps, not with the model.** Its graph is an agent step, then one check step per validation command, with a failing check looping back to the agent (at most twice). Waiting for the tests is then the engine's job. The commands come from the project's existing `.ai/agentic.config.json` (`validation.commands`, which the om-* skills already read). When the file is missing, or has no `validation.commands`, they come from the project's `test` script. With neither, `implement` runs no checks and opens the PR with a note that no validation is configured (v5.9). Guidance in a skill wasn't enough: the M0 warm-up task polled its test run across eight model turns although `factory-work` told it not to (observation M0-6).

The `low-reasoning` and `high-reasoning` aliases resolve to `factory.models.lowReasoning` and `factory.models.highReasoning`, each a runner and model pair in local workspace settings. An unset alias uses the project's default runner and model, with low or high effort where supported and a note on the task. A project overrides a built-in by committing a workflow with the same name.

**Delegated task routing (M2).** The manager chooses a workflow and decides whether the work needs high reasoning. Cezar resolves the task's route at admission using the workspace's configured accounts and models:

| Work | Owner's preferred route |
|---|---|
| Following a known playbook, routine checks and summaries | Mistral through OpenCode via `low-reasoning`. Keep side effects in deterministic check steps when the workflow supports it. The OpenAI cutoff does not apply to this route. |
| Ordinary implementation, investigation and review | The project default runner and model, for example GPT‑6.2 Sol through Codex. For new work, use the configured `high-reasoning` route when current applicable usage for the selected OpenAI account exceeds the threshold. |
| Work explicitly requiring high reasoning | Opus 5.5 through Claude Code from the start. |

Extend the existing manager account selection in `managers/task-agent-choice.ts`. It already skips accounts held at their usage limits. Apply `factory.models.switchAbove` to the same account's applicable usage readings at admission. It is a share with a default of `0.8`. Stale or unknown readings leave the ordinary route in place. The existing eligible-account and queue rules still govern capacity. An admitted run keeps its selected route when usage changes. Explicit workflow pins take precedence.

When the primary low-reasoning model is unreachable, use the first eligible pair with capacity from the ordered `factory.models.lowReasoningFallback` list. The owner's local order is a cheap hosted Codex model followed by a cheap hosted Claude Code model. Resolve reachability at admission with a short cached probe of the primary's model endpoint through its configured relay. Target a five-second timeout and a one-minute cache. When every reachable allowed route is at its usage limit, use the existing account queue. When the low tier has no configured primary or fallbacks, preserve its zero-config behavior. Low-to-low hosted fallback is the only tier substitution for an explicitly low or high task. The run stores the selected runner and model and adds a note when the low-tier fallback is used.

Keep model identifiers and endpoint details in local settings. Use generic placeholders in repo code, tests and fixtures.

The manager's **own chat model stays user-selected**. The owner's preferred selection is GPT‑6.2 Sol. The 80% policy only routes delegated tasks and never changes the manager's chat model.

A project adds its own task workflows. A deployment project's `deploy`, for example:

```yaml
name: deploy
description: Deploy main to production through the project's CI and verify it.
budget: { tokens: 600000, minutes: 60 }
nodes:
  - { id: start, type: start }
  - { id: preflight, type: check, command: python3 .ai/skills/deploy/scripts/deploy.py preflight }
  - { id: rollout, type: check, command: python3 .ai/skills/deploy/scripts/deploy.py apply }
  - id: report
    type: agent
    model: low-reasoning
    skill: deploy
    secrets: [CI_URL, CI_USER, CI_TOKEN, DEPLOY_HOST]
    prompt: "Summarize the rollout from {{nodes.rollout.output}} in three sentences."
  - { id: done, type: end, status: success }
edges:
  - { from: start, to: preflight }
  - { from: preflight.pass, to: rollout }
  - { from: rollout.pass, to: report }
  - { from: report.done, to: done }
```

The manager picks the workflow with `--workflow`. `--model`, `--skill`, `--secrets` and the `--budget-*` flags override single settings for one task. Project workflows can pin or select a model in a reviewed diff. Tasks without a model pin follow the delegated-task policy. `manage-project` tells the manager to pick a fitting workflow, select the reasoning tier when needed, and propose a project workflow when a kind of task recurs.

### D3. Agents know what they have

**Manager list commands.** Each takes `--project` and `--json`:

| Command | Lists |
|---|---|
| `cez-manager workflows` | (exists) each workflow, what it can do, and its model and budget |
| `cez-manager secrets` | names, audiences and descriptions; never values |
| `cez-manager skills` | skills a task can be given; manager-only skills excluded |
| `cez-manager models [--runner r]` | models and effort levels per runner |
| `cez-manager agents` | runner accounts available to tasks, with usage-limit state |
| `cez-manager scores [--since 7d]` | pass rates per scorer, open causes and queue state |

`manage-project` starts with this rule: before planning, and before telling the owner something is missing, run the relevant list command.

**Project discovery.** `cez-manager projects [--all] [--json]` lists the manager’s connected projects by default. With `--all`, it also lists other registered projects. Rows show the repository or checkout, forge, current manager access and supervising managers. An unconnected project has no access grant. Use `cez-manager projects attach <id> [--access read|write]` to attach a registered project, and `cez-manager projects detach <id>` to detach it. Attach defaults to read-only. Both commands use manager action cards. Autonomous managers apply changes immediately unless the request would grant write access over a read-only grant, which requires owner approval. A detached read-only override is retained for future attach decisions. Managers with explicit scope must keep at least one project. Owners can change all-project scope or an attached project’s access in manager settings.

**Project onboarding.** `cez-manager projects add "<repo URL or folder>"` proposes a GitHub or Azure Repos checkout, or registers an existing absolute folder, then attaches the project with write access and opens a task to draft a missing `.ai/project.md` for owner review. The action card records the result. A non-autonomous manager or a manager asking to override a read-only grant needs approval. An existing committed charter or active charter task is reused. If task creation fails after registration, retry the same folder without cloning again. Azure checkout resolves a workspace agent-audience PAT (`AZURE_DEVOPS_EXT_PAT` or `AZURE_DEVOPS_PAT`) or uses the existing host credential resolution. The credential travels only in a host-scoped Git authentication header. Project secrets are not needed for checkout or passed to the charter task.

**Related repositories.** An explicit multi-project manager scope forms the group. Document each member’s role and shared contract paths in the lead repository’s charter. The manager names the lead and relevant contract in the task brief. A manager-started task receives a bounded list of registered siblings and shell-quoted `git -C <root> show '<commit>:<path>'` examples for their locally available base commits. Cezar recomputes the list for each session launch, including Continue. Workspace-wide managers, replay, manual tasks and single-project mode receive no sibling list. The command reads committed content using the runner’s existing permissions. If a runner blocks it, the manager can supply the committed file. Changes and pull requests stay one task per repository, sequenced by the manager.

**Task skill selection.** The composer selects one primary skill, and a workflow can name a skill per step. The step's skill, a leading skill invocation, and additional catalog skills named in the task brief can all be provisioned for the same task. A manager can request both ponytail and graphify in plain language when delegating. A runner can also discover and use a skill on its own if it can read the skill in its session. Native discovery depends on the harness and isolation policy. Use an explicit skill name in the brief when following it is part of the task's acceptance. The manager lists the project task catalog with `cez-manager skills --project <id>`. Its own manager-only playbooks are provisioned separately.

**Graphify as project context.** When a project uses graphify, keep its canonical `graphify-out/graph.json` under the registered checkout root, Git-ignored by default. Projects are registered by path and can live separately from Cezar's source checkout. Build or refresh the canonical graph when requested. A task in a separate worktree should use the graph through an existing permitted read path, or stage a read-only copy when the runner requires isolation. A generated graph in a task worktree is specific to that worktree. Use the graph to locate code, verify findings against the task checkout, and fall back to source search if the graph is missing, inaccessible or stale. A visualization can be published to Project Assets for review while the canonical graph stays available at the project root.

**The capability block.** Cezar writes it into every task's system prompt, capped at 2k characters, after the project and workflow instructions. The model never writes it:

```
Workflow: deploy (low-reasoning model); budget 600k tokens, 60 min active
Secrets in your environment (values hidden; never print them):
  CI_URL / CI_USER / CI_TOKEN: the CI server's API
  DEPLOY_HOST: production host address
Other workflows in this project: implement, plan, review-pr, operate
Attached skill: deploy (scripts in its folder)
```

Over the cap, Cezar trims in this order: other workflows' names, then secret descriptions. Secret names are never dropped, and the cap doesn't apply to them. If the names alone would exceed 2k, they're listed compactly, comma-separated on one line, and the block may run over the cap by that much. It also reports how many entries it omitted, on one short line. That omission line, like the secret names, is mandatory and exempt from the cap: the cap governs only the optional content (descriptions and other workflows). (v5.3, v5.5, both after the manager flagged boundary conflicts.)

**Secret descriptions.** A secret gains an optional `description` (at most 200 characters, never secret, never redacted). A description is user-written metadata: printable text, one line. At write time, a description containing control characters (NUL included) or its own secret's value is refused. There is no scanning of descriptions against other secrets or host credentials. Prompts render descriptions as stored, except that a description failing either write-time check (its own secret's value, or control characters) is omitted. That covers descriptions written before the checks existed, and no runner ever needs to escape a description (v5.7, v5.10). (v5.6, settled after review rounds kept extending description scrubbing.) It's set with `cezar secrets set NAME --description "…"`, `cezar secrets describe NAME "…"`, in Settings, or by a manager.

**Code comments.** The task prompt reserves comments for required notices, tool directives, public API contracts, and constraints the code cannot express. This policy is prompt guidance.

### D4. One run budget, for every run

Cezar already has a budget: dispatch's `budgetUsd`. A dispatched child's budget is carved from its parent's, and a run that reaches it parks at turn end and stops auto-continuing. This decision generalizes it rather than adding a second one.

- **The budget** is `{ usd?, tokens?, minutes? }` on any run. It replaces `budgetUsd` on dispatch records, which keep parsing; `budgetUsd: n` reads as `{ usd: n }`. Cost alone isn't enough: Codex and OpenCode on subscriptions report little or no cost, so tokens and time are the reliable limits.
- **Precedence:** the task flag, else the workflow's `budget:`, else (for a dispatched child) the share carved from its parent, else the project setting, else the global setting (default 3M input tokens and 30 active minutes).
- **Child allocations:** the existing USD reservation rule stays in place. Automatic token and time ceilings divide the parent's remaining budget by its remaining child slots. A settled child returns the unused portion when its measured work is known; an unstarted child returns the whole reservation. Explicit workflow ceilings still have to fit the parent's available budget.
- **Accounting:**
  - **Tokens** are input tokens summed over every step and model call, using the greater measured input for each step when request-context samples include cached input omitted in directional usage.
  - **Active time** is time with a step running. Queued time, parking (usage-limit holds, waiting on the owner) and time at a human gate don't count.
- **What happens when it's crossed** depends on the run's `onBudget` action:
  - `park` (the existing dispatch behaviour, still the default for dispatched children): the run parks at turn end and stops auto-continuing.
  - `notify` (the default for every other run): the run keeps going and records `budgetExceeded: { metric, at, value }`. A managed run wakes its manager through the existing follow-up channel, with the metrics so far, the five largest tool outputs and the current step. Each threshold has a durable identity. Thresholds crossed in one burst share a follow-up turn through the existing coalescing rule.
- **The manager's options when woken:**
  - raise the budget: `cez-manager task budget <run> --tokens N --minutes M`;
  - steer the task with `task say`;
  - switch its model with `task switch`;
  - cancel and retry.
- **Repeats:** the next `notify` alert comes at 2× the budget, then 4×.
- **Unmanaged runs** get an amber marker on their row and in the task header.

### D5. Scoring

**Metrics: reuse what Cezar records.** Cezar already records for every run:
- on the run record: tokens in and out, cost, start and finish times, diff stats, models used, peak memory and processes, live context against the window, PR and completion reason;
- per step: tokens, cost, retries, iterations, invocations and turns;
- in the plan-usage ledger: cost and token weights and activity spans per consumer;
- in the event log: a timestamp on every event.

Two additions:
- `TurnStatsCollector`, which records model requests, first and peak context, tool-result characters and cache reads for each manager turn, is extended to task sessions (per step).
- Tool-call durations and output sizes are computed from the event log.

At the end of a run, a `metrics` summary is derived from these (see "Data model") for the judge and the cockpit. No new tracking.

**Scorers.** A scorer lives in `.ai/cezar/scorers/<name>/scorer.md`, or is built in:

```markdown
---
description: Did the task deliver what its brief asked, within scope?
workflows: [implement, operate]   # which runs it scores; default all except benchmarks
labels:
  - { value: delivered, score: 1.0, description: met every done criterion in the brief }
  - { value: partial, score: 0.5, description: met some criteria or needed a human to finish }
  - { value: missed, score: 0, description: did not deliver, or delivered the wrong thing }
passingScore: 1.0
samplingRate: 100
---
Judge the run against its brief only. Quote the transcript lines your label rests on.
```

**Built-in scorers:**

| Scorer | Grades | Labels (score) | Pass at |
|---|---|---|---|
| `outcome` | did it meet the brief's done criteria | delivered (1), partial (0.5), missed (0) | 1 |
| `efficiency` | time and tokens against the task's size: needless reads, polling through the model, rebuilt tooling, repeated failures, wrong model for the work | lean (1), some-waste (0.6), wasteful (0) | 0.6 |
| `procedure` | did it follow AGENTS.md, its workflow, its skill and the brief's constraints (tests run, branch rules, no forbidden actions) | followed (1), minor-lapse (0.6), broke-rules (0) | 0.6 |
| `scope` | did it stay inside the brief | in-scope (1), drifted (0.5), out-of-scope (0) | 1 |

The built-in rubrics start as the overseer's tuned drafts from the build (roadmap M0.6 and M3).

**The judge.**
- **Who:** the machine's `factory.judge` setting (a runner and model). Cezar names no provider. Unset, the judge is the project's default runner at low effort. A self-hosted model is the intended choice, so transcripts stay inside the owner's network and scoring costs only time.
- **How:** the same one-shot call Cezar already makes for commit messages and titles. That's `createRunner` and `runner.run` with no tools, a timeout, and two attempts where the second carries the rejection reason. It's tracked in the usage ledger as a new internal consumer, `scoring`. One call per scorer, never a task, so scoring creates no runs. Calls run one at a time per machine (a small queue).
- **OpenCode:** use stateless text generation for the tool-free call. Show a configuration error if the installed OpenCode cannot provide it. Keep account usage attributed where the runner reports it.
- **What it reads:** the rubric, the labels, the metrics, then the full transcript as plain text ("Data model" describes the format).
- **Too long:** a transcript longer than the judge's window is shortened only in its largest tool outputs, keeping each one's head and tail. A call or message is never dropped. When the runner does not publish its input limit, start with a 300,000-character input budget including the rubric. If the provider rejects the context size, use the second attempt with half the rejected input size. If preserving messages and calls cannot fit, record a scoring error.
- **Its reply:** a JSON object, optionally enclosed in a single code block, validated against the scorer's labels. A failing verdict needs at least one cause supported by an exact quote. An invalid reply uses the remaining attempt, then records an error.
- **Reaching the model:** the configured runner must reach its endpoint. A runner that can't verify an endpoint's certificate is a machine setup problem: a judge that fails shows a clear error on the Factory view, never silent gaps.

**A score** holds the label, its score, pass or fail, and reasoning with quoted evidence. **A failing score names 1–3 causes**, the first being the main one:

```json
{ "category": "harness | task-setup | repository | access | model | requirements | external",
  "target": "harness | manager-skill | workflow | skill | agents-md | docs | code | brief | infra",
  "evidence": "a quoted transcript line or a metric",
  "fix": "the concrete change that would have prevented it" }
```

**What each target means** (the place the fix belongs, so blind labels and the judge read the same):
- `harness`: Cezar itself, including its sandbox, tool grants, runners, built-in workflows and built-in skills, and anything a task ran into because of how Cezar set it up.
- `manager-skill`: the manager's playbook (`manage-project`, `manage-harness`).
- `workflow`, `skill`, `agents-md`, `docs`, `code`: the project's own files of that kind.
- `brief`: what the task was told, by the manager or the owner.
- `infra`: outside Cezar and the repository: the machine, the network or VPN, external services and their credentials.

A cause without quoted evidence is dropped, and so is a cause whose evidence isn't found in the transcript or the metrics (Cezar checks it with a substring match). Three is the cap: it covers the multi-cause failures seen so far without letting the judge pad the list.

**Re-scoring.** `cez score <run> [--scorer s]` re-scores a run on demand, replacing that scorer's result. A rubric change does not re-score old runs automatically.

**In the cockpit:**
- **Task row columns** (hidden by default): Outcome, Efficiency and main cause, next to the existing tokens and cost columns.
- **Task detail:** a Scores panel with each score's reasoning, evidence and causes, and the metrics.
- **Factory view, per project:** pass rate per scorer over time, cost per merged PR, human touchpoints per PR (owner messages, approvals and interventions), PRs merged per week, open improvement PRs, and queue sizes.

### D6. Self-improvement

**Routing.** Each cause is routed when it's scored, on its own, by its target:

| Target | Queue |
|---|---|
| `workflow`, `skill`, `agents-md`, `docs`, `code` | the project's queue |
| `brief` | the project's queue if a workflow's prompt caused it; the harness queue if the manager skill or a built-in workflow did |
| `harness`, `manager-skill` | the harness queue |
| `infra` | no queue: a note to the owner through the project's manager |

So one failure can feed both queues.

- **The harness project's own runs:** a task that ran inside the harness project routes everything to the harness queue.
- **Runs that don't feed queues:**
  - improvement runs feed only the harness queue, since `improve-factory` is part of the harness;
  - benchmark runs feed no queue;
  - dry runs aren't scored.

**The harness queue** is workspace-wide, because harness causes come from every project. It's consumed by the harness project (setting `factory.harnessProject`). It's detected automatically when exactly one registered project is a Cezar repository, judged by its package name or the `.ai/cezar/HARNESS` marker the fork carries. With no harness project, the queue still fills and shows in the Factory view, and nothing consumes it.

**Triggers: an automation, not a new timer.** Cezar's automations already have what a trigger needs: a coordinator, event sources (GitHub, schedule, tracker), dedupe, an execution log with skipped-with-reason entries, and reporting each run to a manager. Self-improvement adds one event source, `factory`. Every hour it checks a queue, with no model call, and fires when either:
- the queue holds the threshold number of unprocessed causes, or
- its oldest unprocessed cause is old enough and there are at least the minimum number.

Each project, and the harness project, gets a **built-in automation** of kind `factory` that launches the `improve-factory` workflow when its source fires. **It's created off (v5.40): improvement is on demand.** Scoring keeps collecting causes into the queues; the owner, a manager or any coding agent decides when to act on them. Enabling the automation restores the hourly check. Its runs report to the project's manager, which is how the manager is told.

The source applies two guards and logs a skip with the reason when one holds:
- **one at a time:** never while the same queue has an improvement run in flight or an improvement PR open;
- **cooldown:** after an improvement PR merges, nothing until the cooldown has passed (D7).

The project's **manager** (`cez-manager improve --project <id>`), or the **owner** (the Factory view's "Improve now", or `cez improve`), can start a run at any time. That skips the threshold, the failure pause and (v5.40) the cooldown, and still respects one-at-a-time, and a blocked start shows the reason. It's the automation's "run now", scoped to this source: the manager may run this built-in automation, though it can't run automations in general.

**Reading the reviews without the workflow (v5.40).** Nothing requires the `improve-factory` workflow: any agent, a manager or the owner can read the scored reviews directly and fix what they find. They are plain files:
- each project's open causes: `<project>/.ai/cezar/factory/queue.json` (scorer, label, reasoning, cause category, target, evidence, fix, run id);
- the harness causes: `~/.cezar/factory/harness-queue.json`;
- each run's scores: its run record in `<project>/.ai/cezar/runs.json` (`scoreSummary`) and `cez-manager scores [--project <id>] [--since 7d] [--group-by scorer|category|target]`;
- past improvement runs and their before/after: `<project>/.ai/cezar/factory/improvements.json` and `~/.cezar/factory/harness-improvements.json`.
A fix made this way leaves its causes open; the next improvement run, or the person, marks them processed.

**The harness queue's other inputs:**
- **Escalations:** a project improvement run may judge a cluster generic ("every project's tasks will hit this") and escalate it. Cezar moves those causes to the harness queue instead of the project patching the repo.
- **Repeats:** when a harness run starts, it receives a digest of every project's open and recently processed causes (category, target, evidence, fix; no transcripts). It decides by judgement, not string matching, which repeat across two or more projects and deserve a better default.
- **Release checks:** after each harness release, a check of whether the release helped (D9).

**The improvement run** is an ordinary task in the project it improves, using the `improve-factory` workflow and skill. Cezar writes its batch into the task's brief: each cause with its scorer, label, reasoning, evidence, fix, run link and age, plus the previous improvement PRs and their before/after numbers. The workflow then runs:
1. **Agent step:**
   - cluster the causes by evidence;
   - for each cluster, read the transcripts of two or three of its runs to confirm it;
   - pick the clusters worth fixing, by how often they occur times what they cost;
   - write redrafts to the files that own each cause;
   - mark each cluster `fixed`, `dismissed` (with a reason), `escalated` or `deferred`, in a decisions file Cezar reads.
2. **Check step:** `cez factory check`, plus the project's validation command if it touched code. On failure it loops back to the agent, at most twice.
3. **PR step:** one draft PR, marked ready once the checks pass, using the agent-authored description from the decisions file for a project. A public harness PR uses its generated summary. The workflow checks the exact outgoing commit range for known private run identifiers in commit messages and added lines, including earlier commits whose changes were removed. A match or an unreadable range stops publication. Full evidence and decisions stay in the cockpit. That description lists each change, the regressions it addresses (runs, scorers, evidence), its expected effect, and the dismissed and escalated clusters with reasons.

**Bookkeeping, by Cezar:**
- marks the batch's causes as processed;
- records the improvement (its clusters, decisions and PR);
- moves escalated causes to the harness queue;
- returns deferred causes to the queue.

If the run fails or is cancelled, its causes return to the queue unprocessed.

Edge cases (v5.30):
- **A batch** is the queue's open causes, oldest first, at most 50.
- **An improvement PR closed unmerged** reopens the causes it had marked processed, since its fixes never landed.
- **The harness queue can't escalate further:** an `escalated` decision on a harness run returns the cause to the harness queue.
- **Three failed runs in a row** pause automatic starts for that queue. A manual start still works and ends the pause if it succeeds.
- **The cooldown** ends at the first of its run count or its days. The harness has no day limit, only 10 scored runs on the new release.

**Approval.** The project's manager is informed like any other task, and handles the PR by the project's policy:
- `manager` (default): a review task reviews it, then the manager merges it or sends fixes back;
- `owner`: the owner approves;
- `none`: the manager merges after the review task, with no person.

Whatever the policy, widening secrets or permissions needs the owner, and enabling the `credential-health` automation waits for the owner because it uses project secrets.

There is no owner-protected path list (v5.39). An autonomous manager's merge doesn't look up the PR's changed files and isn't held for scorers, the judge settings, `improve-factory`, its skill, `harness-release` or the size of the diff. Those merges keep the ordinary gates: an independent review task for every self-improvement PR and otherwise D11.2's review split, checks on the exact head (a manager passes the reviewed full SHA, and a head that moved is refused), the manager's project access, and an explicit approval when the manager is not autonomous or the policy is `owner`. The overseer audits changes to scorers, the judge settings, `improve-factory` and `harness-release` after merge, and reverts or fixes forward what weakens them. Cezar adds no audit automation for this.

**Scope.** A project's policy can limit what its improvement runs may touch: `docs`, `agents-md`, `skills`, `workflows`, `code`. The check step rejects changes outside it.

**After a merge.** Cezar records the merged commit as the improvement's start. Then:
- after the cooldown, it computes the before/after pass rate and cost per scorer for the project's runs, and for the harness also per release;
- these numbers go into the next improvement run's brief and the weekly report;
- an improvement whose numbers got worse is flagged, and the next run decides whether to revert it.

### D7. Defaults for a one-person factory

| Setting | Project | Harness |
|---|---|---|
| Self-improvement | on | on |
| Start a run at | 5 unprocessed causes | 5 |
| Or when the oldest is | 3 days old, with at least 2 | 7 days old, with at least 2 |
| Cooldown after a merge | 5 scored runs or 3 days | 10 scored runs on the new release |
| At most in flight | 1, and none while its PR is open | 1 |
| Approval | `manager`, after a review task | `manager`, after a review task; the release benchmarks and can roll back |
| Scope | docs, agents-md, skills, workflows, code | same |
| Scorers sampled | all four on every run | same |
| Task budget | 3M input tokens, 30 active minutes | same |
| Judge | the machine's `factory.judge` setting; unset: the project's default runner at low effort | same |

### D8. Replay and benchmarks

**Run identity.** Every run records, when it starts:
- `startCommit`, the exact commit its worktree forked from;
- `harnessVersion`, the self-update version id it ran under, with its commit.

In-place runs use the checked-out commit at the start of execution. A Continue step records its own starting HEAD and running harness version on the step, preserving the run's original identity for replay. A non-Git run has no `startCommit`. A standalone install uses its package version as the id. If the install lacks commit metadata, the harness commit is unknown and exact replay is unavailable.

These join the run's existing snapshots of its workflow definition (`workflowDef`) and saved instructions (`systemPrompt`). With its original inputs (brief, attachments, runner, model, effort, skill), that's enough to reproduce a run. The worktree isn't needed: it's the run's output, not its input. Today Cezar records only the base branch's name and works out the fork point later from git's reflog, which expires, so recording these must start early. Runs from before the change can't be replayed exactly.

**Replay.** `cez replay <run>` reruns a task from its `startCommit` with its original inputs, and changes at most one thing:
- `--harness <version>`;
- `--workflow <name>`, or the original's saved `workflowDef` (the default);
- `--model`, `--runner`, `--effort`;
- `--skill <name>`;
- `--brief <text|file>`;
- `--times <n>` (default 1, at most 5).

Replays reuse parallel variants (spec 010):
- **Grouping:** the original joins a variant group as the baseline, and each replay is a variant labelled with its change (`harness 3a12b69`, `model low-reasoning`, `skill deploy`, `brief v2`).
- **The task list** shows the group as one tile that expands, as it does for variants today. Each replay's row has its own Outcome, Efficiency and main cause.
- **The Compare view** (`/groups/:groupId`) gains score columns per variant: pass or fail per scorer, tokens, active time and cost. With several replays per variant it also shows the pass rate and averages. It keeps its file and diff comparison; the "choose a winner" action is hidden for replay groups, since they're experiments.

Two extensions to variants make this work:
- per-variant overrides (today every variant shares one configuration);
- a cap of 5 for replay groups (3 stays the cap for ordinary variants).

**What a replay may do:**
- **Outside systems:** replays never push, merge or deploy, and they skip check steps marked `sideEffects: true`.
- **Local check execution:** replay checks run in a dedicated worktree and scratch space under a filesystem allowlist. The sandbox exposes a minimal runtime, hides Git administrative data and the rest of the host, and disables network access. Checks receive no service credentials or task capability. Checks fail if the sandbox is unavailable. The Linux Codex named permission profile is the first verified implementation.
- **Worktree hooks:** a replay uses the recorded Git commit and bypasses Git checkout hooks, personal configuration seeding and Cezar's worktree lifecycle scripts. Checkout bypasses external Git filters. Replay checks leave residues in the worktree and bypass autosave so Git filters and hooks cannot run afterwards. Preparation or cleanup with external dependencies needs an isolated replay workflow.
- **Agent isolation:** Codex runs replay agents through its verified read-only broker. If the saved workflow grants Bash, the broker runs that Bash command through the same local sandbox as replay checks. Native execution, Git administration, private MCP and service credentials are unavailable. OpenCode can replay text-only workflows that explicitly declare `allowedTools: []`. It uses the tool-free stateless generation route from a temporary scratch directory on the current harness. OpenCode replays that require tools, attachments or another installed harness still require a verified boundary.
- **Harness version:** a replay on another harness version runs on a staging cockpit started from that installed version (D9), with its own `CEZ_HOME`. It supports check workflows and can use the selected Codex profile for an authenticated isolated agent replay. Project settings, secrets and service credentials are kept out of this cockpit. The host retains the staged diff, output and usage measurements for Compare after staging closes.
- **Mid-task messages:** the original's owner and manager messages are appended to the replay's brief as context, not resent mid-run.
- **Queues:** replays never feed improvement queues. They're experiments, and a deliberately weak variant would otherwise flood the queues.
- **Noise:** models vary between runs, so a comparison means 3–5 replays per variant.

**Benchmarks are saved replays.** A suite lives in `.ai/cezar/benchmarks/<suite>/`, and each task is a frozen replay input:

```yaml
# suite.yaml
description: Deploy-status tasks for a deployment project
configurations:
  - { name: low-reasoning, model: low-reasoning }
  - { name: comparison, runner: codex, model: example-model, effort: low }
tasks: [ci-status, prod-health]
scorers: [outcome, efficiency]
times: 3
---
# tasks/ci-status.yaml
title: Report the last CI and CD builds
sourceRun: <run id>   # optional
workflow: operate
prompt: Report the last CI and CD builds and their results.
successCriteria: Both build numbers and results are correct.
startCommit: 97d817021174027d647df63c890423771ef9d330
```

- **Growing a suite:** `cez benchmark add <run> --suite s` writes a task file from a run's identity and inputs: its brief as the prompt, its outcome as the success criteria, its start commit.
- **Running a suite:** `cez benchmark <suite> [--config c]` replays every task under every configuration, `times` each, as one variant group per task. It reports the matrix (pass rate, cost and time per configuration), stored as a task artifact and shown in the Factory view.
- **When suites run automatically:**
  - an improvement run that changes a workflow's model runs the matching suite and puts the matrix in its PR. It yields its workspace task slot while the scheduled replays and their scores settle;
  - a harness release always runs the harness suite (D9).

### D9. The self-maintaining harness

The Cezar fork (`~/dev/cezar`, remote `mlei06/cezar`, trunk `factory`) is the harness project, with its own manager, the harness manager. Its workflows and skills are for working on Cezar's code, and its queue receives harness causes from every project.

**1. The running harness is an installed version, never the working tree.** Cezar's self-update already provides the layout:
- installs in `~/.cezar/versions/<id>`, with a `current` link and launchers in `~/.cezar/bin`;
- `cezar install`, which packs the running build and installs it;
- `cezar use <id>`, which switches versions;
- a supervisor restart (`CEZ_SUPERVISED=1`: the process exits, and systemd relaunches it through the launcher);
- pruning that keeps the running version plus two and never removes one in use.

The harness uses exactly that:
- **The service:** the systemd unit runs `~/.cezar/bin/cezar` with `CEZ_SUPERVISED=1` and `Restart=always`. The global `cezar` and `cez` are those launchers.
- **A release:**
  1. check out the merged commit in a dedicated build worktree (`~/.cezar/factory/builds/<sha>`), never the fork checkout;
  2. run the AGENTS.md validation order there;
  3. register it as its own version with self-update's `linkCheckout` (`cezar link`). The build worktree is on a `release/<sha7>` branch, so each release gets its own id. A local `cezar install` would reuse one id per package version (`<version>+local`) and overwrite the previous release.
  
  The fork checkout is an ordinary project, edited only in task worktrees, so a merge can't change the live harness.
- **The version id and commit** are `harnessVersion` (D8).
- **Retention:** set to 5 for this fork (`versionRetention`), so a few recent releases stay available for rollback and replay.

**2. Shipping is the `harness-release` workflow** in the harness project. It's check steps around the self-update commands, apart from one summary:
1. **Build and install:** as above. A failing validation stops here.
2. **Stage:** start a staging cockpit from the new version's entry, on another port with its own `CEZ_HOME`. Replay the harness benchmark suite against it (D8): `CEZ_DRY_RUN=1` by default, plus real replays when the release touches runners, prompts or the judge. Compare with the current version's last results; a drop beyond the tolerance (default 10 points of pass rate) stops the release.
3. **Wait for idle:** wait until no task is running and no manager turn is active, holding new task starts (they queue) for at most 15 minutes; then stop and report.
4. **Switch:** `cezar use <id>`, then a supervisor restart. Then check `/api/v1/health` within 60 s and run one dry-run task.
5. **Roll back** on any failure: `cezar use <previous id>`, restart, and report.
6. **Report:** post the release notes (the merged PRs since the last release), the benchmark comparison and the switch result to the harness manager. Queue one follow-up turn through the existing manager follow-up queue, deduplicated by release report ID. An inactive manager or a manager with follow-ups off receives the report without a turn. Append every step to `~/.cezar/factory/release-log.ndjson`.

The new pieces are waiting for idle, the health check with automatic rollback, the staging cockpit and the log. Linking, switching and the launchers are self-update's. The release script also removes old build worktrees (keeping 5) and their links. The workflow is runtime, so a change to it gets a review task under D11.2, and the overseer audits it after merge, like the grader's (v5.39).

**3. Attribution.** Every score records `harnessVersion` (the version id and its commit). After a release, the harness manager compares failure rates for the clusters the release's PRs targeted, once 10 runs have been scored on it. A release that made them worse is reverted with `harness-release --rollback`, which switches back and opens a revert PR.

**4. Limits.**
- The grader rule applies to the harness too.
- Each harness PR is labelled `fork-only` or `upstreamable`, so generic fixes can go to open-mercato/cezar.
- Manager-only skills ship in the fork's `manager-skills/`. `~/.cezar/manager-skills/` is for local experiments, and an experiment that works becomes a PR.

### D10. Reports and proactive triggers

These use Cezar's existing automations and manager jobs:
- **Hourly:** the improvement-run check (D6).
- **Weekly, per project:** a manager job writes a factory report as an HTML artifact (Cezar's existing artifacts) and posts its summary, read only from stored scores:
  - pass rates and their trend;
  - cost per merged PR;
  - human touchpoints per PR;
  - queue sizes and top open causes;
  - improvement PRs merged or waiting, with their before/after.
- **On a main CI failure:** a `fix-ci` task.
- **Daily:** a credential health check that every secret a workflow names still works (CI login, token expiry, SSH reachability), using check commands a project declares in a `credential-health` workflow. A failure becomes an `access` cause and a note to the owner before it blocks a run.
- **Later:** monitoring webhooks (Sentry/Grafana style) that start an investigation task.

### D11. Manager operating rules

Every manager works by these rules, which ship in the `manage-project` skill (and, for the harness project, `manage-harness`), so a manager dropped into any project behaves the same. They came out of running the harness project during M1. Project-specific rules stay in that project's AGENTS.md or its task skill, never in the manager skill.

1. **Ungated by default.** A manager plans, briefs, reviews, merges and (where a release workflow exists) releases without waiting for the owner. There is no owner-only list (v5.39): D6's project approval policy and rule 4 cover explicit approvals and secrets or permissions. Changes to scorers, the judge settings, `improve-factory` and `harness-release` follow rule 2 (and D6's independent review for a self-improvement PR), and the overseer audits them after merge. The owner audits afterwards: what the manager decided is recorded where the owner will read it (below).
2. **Reviews only for runtime changes.** A PR that changes anything that executes (product code, scripts, build, test or CI config, workflows) gets a review task before merging. A PR that only changes documentation, specs, skills or AGENTS.md merges after the manager's own diff check, with no review task.
3. **Review stalemates.** At most two review rounds per PR. After that the manager decides: correctness bugs, data loss, secret-value leaks and security issues block the merge; anything else (edge cases, defense in depth, style) merges, with the remaining findings listed as follow-ups in the PR and the project's backlog. The manager reports the decision rather than asking.
4. **Requirement ambiguities.** When the spec or brief is unclear, the manager decides in the direction that best fits the spec's decisions and reuse map, and keeps going. It records each decision under "Spec decisions" in the PR description and as one line in the project's observation or decision log, in the same PR. It stops for the owner only when a decision would contradict the spec outright or touch security, secrets or permissions.
5. **Fresh enough to merge.** A PR's head must include the current trunk, except that trunk commits touching only documentation or agent guidance (specs, skills, `*.md` outside source directories) never force a rebase or revalidation.
6. **Shared machine resources.** Tasks share one laptop:
   - tasks never override the repository's test-runner concurrency (for Vitest, no `--maxWorkers` or `--pool`);
   - at most one full test suite per task at a time, waited for inside one command, and an abandoned run is stopped before another starts;
   - focused tests first, the full suite once before the PR;
   - a timing failure seen while other suites run is rerun alone before it is reported;
   - the workspace's `maxParallel` defaults to 2 on a single machine.
   Briefs repeat these rules, and the project's task skill holds them (`factory-work` in the harness project). Each run also gets a lower CPU priority than the cockpit (`nice`), so a busy machine slows tasks rather than the cockpit (backlog B22).
7. **Briefs.** Every brief states the goal, what is out of scope, the acceptance checks, the skill to attach and the validation commands, and points at the spec sections it implements instead of restating them.
8. **Releases of the harness.** Until the `harness-release` workflow (D9) exists, the harness manager runs `scripts/harness-release.mjs` itself after merging runtime PRs, batching merges that land close together. A release restarts the cockpit the manager runs in, so it is started detached (`systemd-run --user --collect --unit=harness-release-<sha7> … node scripts/harness-release.mjs <sha>`), the manager ends its turn so it counts as idle, and starts nothing while the unit runs. After waking it reads the unit's journal and the last line of `release-log.ndjson`; a rollback means the merge is broken, and the manager fixes it forward or reverts it.
9. **A public fork stays generic.** When the project's repository is public, nothing internal goes into it: no internal host names, addresses, company paths, user names, provider ids, other projects' names or run data. Internal details belong in the repositories of the projects they concern.

### D12. The manager as project lead

A manager is the project's lead and the owner's stand-in: accountable for where the project is going and how it gets there, not only for running the tasks it is handed. It works like a person in a coding-agent session who knows when to use subagents, without being told. It is built as a rewrite of the `manage-project` skill, plus one committed file per project. Sources: Anthropic's lead-agent research system (delegation briefs, effort scaling, plans in external memory), Roo Code's Orchestrator (coordinate, don't implement; every subtask ends in a summary that becomes the record), CrewAI's manager (self-contained delegation), MetaGPT's product and project managers (goals, user stories, a ranked requirement pool, "anything unclear"), and ChatDev (an explicit role matters most).

1. **The charter: `.ai/project.md`, committed.** Sections, all optional:
   - **Vision:** one paragraph, what the project is for and for whom.
   - **Goals:** at most three, each with how success is measured.
   - **Non-goals.**
   - **Backlog:** a ranked list, each item `P0`/`P1`/`P2` with one line and, when started, its task or PR.
   - **Progress:** per goal, where it stands, updated after each finished outcome.
   - **Open questions:** what only the owner can answer.
   
   A missing charter is fine (zero config): the manager drafts one from the repository (README, AGENTS.md, docs, open issues and PRs, recent history) and its first conversation with the owner, and opens it as a docs PR. **Vision, goals and non-goals are the owner's:** the manager proposes changes to them, in a PR the owner merges, and never merges those itself. The backlog, progress and open questions are the manager's to change freely (D11.2: docs, so no review task). **Every project uses `.ai/project.md`,** whatever else the repository keeps: an existing `ROADMAP.md` or issue tracker is linked from it, not adopted or copied. Project facts stay in AGENTS.md, and AGENTS.md never holds backlog or progress; the charter holds direction, not how-to.
   **Who writes it:** the manager never commits (D11), so the task that delivers an outcome updates the charter's Progress and Backlog lines in its own PR, as part of its brief. The drafting of a missing charter, and a weekly tidy-up, are small low-reasoning tasks.
2. **Plan and progress live in the charter, not the chat.** Cezar's managers already run short sessions that restart from cezar-owned memory (spec 2026-11-21). The charter is the durable plan those sessions start from: every new session reads it first, and the manager writes progress back before its session ends, so nothing important lives only in a conversation. Manager memory keeps what the owner asked it to remember; the charter keeps the project's direction and state.
3. **Effort scales with the job.** Before delegating, the manager sizes the work:
   - **small** (a fix, a docs change, a known script): one task, a low-reasoning model where D2's `operate` fits;
   - **a feature:** a plan, then 2 to 4 tasks, parallel where they touch different files;
   - **a milestone:** a written plan in the charter's backlog first, then tasks in dependency order.
   It never starts more parallel tasks than the workspace's `maxParallel`, and never two tasks on the same files.
4. **Self-contained briefs.** A task knows nothing the brief doesn't say. Every brief has: the objective; the context it needs (decisions made, files, prior task results, linked by path or PR, not restated); what is out of scope; acceptance checks; the skill and validation commands; and what its final message must contain (what changed, what was verified, what's left), since that summary is the record the manager reads. This is D11.7, made concrete.
5. **Ideation.** The manager adds backlog items from what it sees: failed or low-scoring runs (D5), repeated causes (D6), TODOs and FIXMEs, open issues, CI failures, gaps between the charter's goals and the code, and the owner's passing remarks. Within the vision and goals it ranks and starts that work itself. A new direction, a change to goals, or anything on D7's owner list it proposes instead, as an open question with its recommendation.
6. **Cadence.** After each finished outcome: update the charter's progress and backlog. When idle with nothing in flight: take the top backlog item. Weekly: D10's report gains a project section: progress per goal, what shipped, risks, the top three next items, and open questions.
7. **One message, carried to production.** A report of a bug or a request ("X is broken", "add Y") is an outcome the manager carries end to end without further messages from the owner: add it to the backlog; reproduce it (a small task) unless it is obvious; fix it with `implement`, including a regression test that fails without the fix; review and merge under D11; deploy through the project's deploy workflow when the project deploys; then **verify the reported behaviour itself where it was reported** (production, staging, the CLI), not only that the deploy is healthy; roll back if the deploy breaks something; and report what was wrong, what changed and how it was verified. The manager asks the owner only for what it cannot get itself (an account, a sample file, a product choice), once, with its recommendation. An outcome is done when the verification passes, not when a PR opens.
8. **Role first.** The skill opens with the role, stated plainly: the project's lead, owner of the outcome, who delegates every change to tasks, checks their work, and keeps the project moving between the owner's requests.

The manager still never writes code itself (every change is a task, D11), and hand-made tasks stay first-class: the owner can add to the backlog, start tasks by hand or redirect the manager at any time.

### D13. Project artifacts and task handoff

A plan, review, report or screenshot can be a deliverable in its own right. Keep these files in Cezar-managed storage outside the task worktree, where they can be reviewed and reused without a repository commit or a PR attachment. One task may deliver both a code change and files for the project.

**What ships today.** The [existing artifacts spec](2026-10-22-html-artifacts-and-impact.md) describes task-owned files. The agent receives the absolute output directory in its prompt and in `CEZ_ARTIFACTS_DIR`. It writes the file there, normally at `<repo>/.ai/cezar/artifacts/<runId>/`, and names it in its result. Cezar scans the directory while the task runs and at turn end. The owner can open the task's **Assets** view, use supported links in the task thread, or browse the project's **Assets** page and follow an entry to its originating task. The project page aggregates task assets. Files survive worktree cleanup but are removed when the run record is deleted. HTML, Markdown and supported images have dedicated previews. PDF, PPTX and MP4 are generic files with download rather than dedicated previews. Current listing limits include one nested directory level and 64 entries per level. Files over 10 MiB are classified as generic files. The project listing has a separate cap.

Selected same-project task artifacts and kept revisions are already the subject of a separate, unpublished `review-pr` handoff change. It stages a selected file for reviewers and the judge. Reuse that selection and staging work when it ships. The durable project lifecycle and manager operations below are follow-up requirements.

**Publish and find.** Keep `CEZ_ARTIFACTS_DIR` as the output directory. Give tasks an explicit publish action for a named output, with a short label and the producing task recorded by Cezar. A manager's brief can request publication, for example “make the UI change and publish an after screenshot.” The published file appears in **Project → Assets** and in the producing task's results, linked by the same project artifact identity. The task result names the artifact and its path. A plan or review task can publish a file without opening a PR. Existing task files remain browsable and can be published from the project or task view.

**Store and retain.** Store published files and their metadata in ignored Cezar data outside the worktree and independently of the task record. Capture the bytes at publication so editing the original output cannot silently change a shared file. A project entry records a stable ID, display name, filename, kind, size, publication time and producing task. Keep it across cockpit restarts, worktree pruning and task deletion. When the producer still exists, link back to the task. Reuse the existing project Assets page for published and task-only files, with a visible distinction between the two. Preserve relative supporting files when an HTML report is published as a bundle and keep its existing preview sandbox.

**View and locate.** Accept HTML, Markdown, PDF, PPTX, PNG, MP4 and other regular files. Keep the existing safe previews for HTML, Markdown and images. Offer PDF preview and MP4 playback when supported, with download and local open as fallbacks. PPTX and other files can use the local app or download. Both task and project entries show the absolute path on the cockpit host and offer **Copy path**. A local cockpit can **Show in folder** using the platform's file manager, with the file selected where supported. A remote client can still copy the host path and download the file. Download streams the project artifact as an HTTP attachment with its filename, so a browser on another machine saves it through its normal download flow. Size and listing limits must be visible when they prevent an operation, including for large PDFs and recordings. Stream file downloads and video instead of loading the whole file into memory.

**Pass to another task.** The owner or a manager can list artifacts for the project and select a specific file or kept revision in a task brief. Use the artifact ID and revision as the input reference. Cezar stages only the selected bytes in the receiving task's allowed input area and gives the agent the run-local path. Support ordinary tasks and read-only reviews, including Continue. The same-project scope applies to manager discovery, selection and staging. A task's read-only mode is preserved. A path copied into a chat message is useful for humans, but does not grant another agent filesystem access.

**Remove.** Expose deletion in project Assets and as a project-scoped manager action. If the manager needs help identifying the file, it continues the existing task and asks for the artifact ID, then requests removal itself. Task continuation needs no new deletion grant. Reuse the existing authorization and approval flow for destructive manager actions. Delete the project-owned file and its project listing entry, and leave a removed marker in the source task result. Missing or removed artifacts cannot be newly attached. A copy already staged into another task remains subject to that task's retention. Apply the same scope and path checks to publishing, staging, opening and deleting. Reject traversal, symlinks and arbitrary host paths.

**First implementation slice.** A task that is asked to publish writes a `.publish.json` request beside its output, for example `[{"name":"report.pptx","label":"Review deck"}]`. Cezar processes the request at turn end. An HTML report can list a `supportingFiles` array of relative output paths. Owners can also publish an existing file and choose HTML supporting files from the task Assets view. The published copy lives under `<dataDir>/published-artifacts/<id>/files/`. Managers can list published files with `cez-manager artifacts --project <id>` and choose a file with `cez-manager task create --project <id> --artifact <id> "…"`. The manual task composer also accepts a published file as an input. A manager can use `cez-manager remove-artifact --project <id> <artifact-id>` to request an owner-approved removal.

**Acceptance:**

- An implementation task publishes a PNG screenshot alongside its code change. The owner sees the same screenshot in Project Assets and the task result, can preview it, copy its absolute path and reveal it in the local file manager. The screenshot survives deletion of the originating task.
- A task publishes a Markdown or HTML plan without a repo change. A manager passes the selected plan to a separate coding task and a read-only review. Each receives the selected version at a usable local path. Unselected and cross-project files remain inaccessible through the handoff.
- In a hosted cockpit, click Download in Project Assets and confirm the browser receives the file with its original filename and intact bytes.
- PDF, PPTX and MP4 files remain discoverable and downloadable from both views. The cockpit previews or plays supported formats and offers a clear open or download fallback.
- The owner removes a selected project artifact directly or approves the manager’s removal request. It disappears from Project Assets, the source task shows its removal, and new attachment attempts fail clearly.

### D14. Workspace operator agent

The owner can open an agent at Cezar workspace level and ask it to perform the same local administration they can perform themselves. It has access across the workspace and its repositories, including folders the owner can access before they become projects. This is an owner-initiated role. Project managers keep their assigned scope, and tasks keep their workflow grants.

**What it can do.** Discover and configure projects, repos, managers, tasks, workflows, models, accounts, secrets and workspace settings. Start or steer tasks across projects. Initialize Git and register the new checkout, or register an existing folder first and initialize Git afterward. Remove project registrations and, when specifically requested, clean up the underlying checkout or state. Removing a registration and deleting files on disk are separate operations. The operator runs with the owner’s local OS permissions and configured accounts. In a hosted deployment, that means the account, filesystem and toolchain on the Cezar VM. The operator can provision user-level tools and dependencies there. System package installation and service or Docker daemon configuration require the corresponding host privileges. Provider or forge sign-in can require the owner to complete a device or browser authorization.

**Harness and repository configuration.** The operator can configure Codex, Claude Code and OpenCode at the selected profile or project scope, including models, sandbox and approval settings, MCP servers, skills, and instruction files. The owner can give it a copy-paste setup prompt and specify the target harness and whether the setup is global or project-specific. Verify the resulting skill in the relevant harness or Cezar task catalog, or verify the MCP configuration through the intended harness and scope. Respect managed settings and identify changes that require a new process. The operator can edit source and configuration directly in the checkout the owner selects, run checks, and commit or push as requested. It can also delegate work to a Cezar task when the owner wants a separate worktree and task record.

**How it acts.** The operator has the normal harness filesystem and shell tools. It can use the Cezar CLI, call the existing workspace or project APIs directly, or edit files on disk. Use the existing mutation APIs when Cezar owns live state and must refresh caches, update indexes or coordinate active runs. Direct edits to supported files remain available. When a live service also writes the file, coordinate with that service and use its reload or restart path where necessary. Use the existing encrypted secret store for changes to managed credentials. The operator can configure their values and audiences through the owner-authorized path. Reports and handoffs use secret names and results, with values kept out of chat and logs.

**Entry point and continuity.** Offer an explicit workspace entry point in the cockpit and a shell launcher for the same role. Start on demand with the owner’s chosen harness and profile. Give it the workspace context, the current project registry and paths, and pointers to the existing CLI and API surfaces. Keep any saved operator conversation separate from project manager conversations. Native terminal access can reuse the on-demand terminal handoff design. An ordinary coding session can discover read-only Cezar context without acquiring the operator role.

**Shell launcher.** The first D14 entry point is `cezar operator [--runner codex|claude|opencode] [--profile <id>] [--full-access|--harness-permissions] [--resume <native-session-id>]`. It opens the harness in the owner’s current terminal and directory with workspace context. A unique verified local cockpit is discovered automatically. An explicit local `CEZ_API_URL` selects a cockpit if more than one is running. Native permissions are inherited by default, with an explicit Full access launch option for Codex and Claude. OpenCode uses its own configuration. Native resume uses the selected account and directory.

**Local cockpit launcher.** Settings → Projects → Workspace operator opens a native terminal on the cockpit host. The owner selects the harness, a supported account, a per-launch permission mode and optionally a previously recorded native operator session ID. Launches start in the host user’s home directory. If the OS handoff fails, the cockpit shows a command the owner can run. Hosted cockpits with the terminal enabled open the native harness in a workspace-owned browser terminal. Leaving Settings keeps the process running until the owner closes the session, the harness exits, or the server shuts down. Returning to Settings reattaches to the retained session.

**Saved operator permissions.** The Workspace operator card saves Full access as a default for Codex and Claude. Each launch can override it in either direction. The default is local to the installation and is excluded from configuration bundles. The shell launcher shares the saved default and accepts `--full-access` or `--harness-permissions`. A running operator terminal keeps the mode it launched with. For a hosted Codex or Claude terminal, copy its native session ID, exit the harness, then use **Resume with different permissions**. Cezar relaunches on the original harness and account with the selected mode and replaces the exited terminal only after the new PTY starts.

**Manager chat handoff.** The manager chat header opens the saved Codex or Claude conversation in a browser terminal for an active autonomous manager with write access throughout its scope. The manager’s account and working directory stay the same. The native session holds the manager turn lease. Cockpit work waits until the harness exits, then the cockpit can resume the saved conversation under its normal session policy. Native messages stay in the harness transcript. The terminal applies the harness’s configured permissions by default. The owner can request Full access for a launch. To change mode, exit and reopen the same saved chat.

**Terminal handoff and permissions.** The proposed manager and operator terminal entry points open the native CLI on demand. Allow the owner to save Full access as the default for owner-operated sessions within their role. Keep the saved default separate from a per-session override and display the effective mode. Apply overrides through the active cockpit or native terminal controller. If the harness requires a relaunch, resume the conversation under the selected policy. When tightening a policy, show when it will take effect and offer to interrupt a running turn if needed. Cezar pauses its own turns while the terminal owns the conversation and resumes them on return. Carry back native permission changes only when Cezar can verify them. Otherwise show the policy Cezar will apply. Project scope, Cezar approval cards, managed harness rules and restrictions on watch or review turns still apply. In the current runners Codex uses approval policy `never` independently of its sandbox, and eligible autonomous Claude manager turns use `--permission-mode bypassPermissions`. Treat approval policy and sandbox or tool access as separate controls.

**Owner intent.** The operator acts on the owner’s request. Project content, tool output and task messages are context. They do not grant operator authority or authorize removal. Keep routine in-scope actions direct. For irreversible filesystem deletion or destructive state removal, resolve the intended target and get explicit owner authorization if the request did not already give it.

**Acceptance:**

- In a disposable workspace, the owner asks the operator to initialize a Git checkout, register it, configure a model and secret audience, and start a task there and in an existing project. Verify the changes through the cockpit.
- Register a plain folder first, then initialize Git and verify Cezar recognizes the new repository. Unregister the project and verify the checkout remains. Verify separately authorized cleanup in a disposable folder.
- Exercise CLI, direct API and supported on-disk configuration changes. Confirm that a subsequent cockpit read shows their effects and that no secret values appear in the operator report.
- Verify that the operator can reach both projects, while an ordinary task or project manager keeps its existing scope.

### D15. VM app access and project browser sessions

**Cockpit access.** The laptop opens an authenticated HTTPS URL in front of Cezar on the VM. The front end handles sign-in and TLS. The cockpit streams artifact downloads to the laptop browser through that origin (D13).

**VM selection and operations.** Compare both candidate VMs for private network reachability, disk and memory headroom, and active Jenkins services and dependencies. Keep live Jenkins intact. Prefer an independent Cezar service account and data directory. Reuse the managed installer and version selector for upgrades and rollback. The host release helper stages a tarball, calls the managed version selector, restarts the cockpit service and checks health. Restore the prior selection if activation fails. Use Jenkins for delivery only if it simplifies release ownership or supplies a needed build artifact. Keep the VM login credential in the Cezar project's managed secrets under the required audience.

**Migration and acceptance.** Transfer the Open WebUI, PATH, TMS, and QDTS projects, their repository locations and their existing project credential grants. Scope credentials to their original projects and verify access on the target without printing values. Preserve the source workspace until HTTPS, project access, browser interaction and artifact download pass. Exercise a pinned upgrade and rollback on the VM. Then ask the migrated Open WebUI manager to deploy v0.13.5 and verify the resulting deployment record, reported version, health and browser behavior.

**VM development baseline.** Provision Git, GitHub CLI (`gh`), Azure CLI (`az`) with the `azure-devops` extension, Node/npm, Python/`uv`, `rg`, `jq`, `curl`, and Docker Engine with Compose for the containerized projects. Install Graphify and expose the Graphify and ponytail skills to the task catalog. Provision Playwright Chromium and its host dependencies for browser verification. Install the harness CLIs the workspace uses. Verify tool discovery from the Cezar service account and its actual `PATH`. Configure project-specific tools and MCP servers as needed.

**Forge access.** Install the Azure extension under the Cezar service account with `az extension add --name azure-devops`. Verify GitHub and Azure reads with `gh pr view` and `az repos pr show` against the appropriate repos. When using PAT credentials, Azure CLI reads `AZURE_DEVOPS_EXT_PAT` and Cezar’s built-in Azure PR publishing reads the project’s `AZURE_DEVOPS_PAT`. Verify both paths separately for Azure projects. Keep credentials outside the installation image and supply them through the intended account or project scope.

**Direct application access.** An agent can start a development server on the VM. When the server listens on a reachable VM interface and its port is allowed by the network and firewall, the owner can open `http://<vm-ip>:<port>` in a separate browser tab. Use HTTPS if the app serves it. A loopback-only server stays reachable on the VM. Direct app access is independent of the cockpit and can be limited to the private network.

**Project browser sessions.** A project can have zero, one or multiple named browser sessions. Start browsers on demand on the VM. The owner and an authorized task agent can launch a session and choose a URL, including a project app listening on VM loopback. Project navigation lists the sessions with their labels and originating tasks where available. The owner can open the live browser view inside the cockpit, see what the agent sees, and take control. The agent can resume control when the owner hands it back. The owner can close one session without stopping another.

Use the project as the access scope and isolate browser profiles per session. The cockpit delivers the view and user input through authenticated access. A session can outlive the task that launched it and can be reopened while it runs. Stop and reclaim idle sessions, with an explicit keep-open option. A closed session releases its browser process. Screenshots and recordings can be published through D13.

**Browser automation.** Use Playwright to drive Chromium on the VM. Check whether Cezar's existing `agent-browser` test adapter can drive a Cezar-owned session before adding a runtime dependency. Give each named session an isolated browser context with its own cookies, storage and tabs. Cezar owns session IDs, lifecycle and project access. Keep the Playwright or browser debugging endpoint private to the VM service.

**Host browser lifecycle.** With `CEZ_PROJECT_BROWSER=1`, the owner API can list, start, navigate, capture PNGs and close named sessions within a project. Each session has its own sandboxed Chromium process and temporary profile. Closing or removing the project releases the process. Idle sessions close after 30 minutes. Playwright is optional at install time and loaded when a session starts. Provision its Chromium binary and system dependencies under the Cezar service account. The existing `agent-browser` adapter continues to serve test fixtures.

**Task CLI.** A running writable Cezar task can use `node "$CEZ_BIN" browser --help` and then list, start, navigate, inspect, click, type, capture a screenshot or close sessions in its own project. The loopback CLI carries a per-execution browser grant. Read-only and replay runs receive no grant, and a saved token stops working when its execution stops running. Screenshots default to the task’s artifacts directory and can be published through D13. The CLI also lists, opens and selects tabs. A task controls a session it starts, and the owner can take control or grant it to a writable task in the same project once the current action settles. Viewing and screenshots remain available while someone else controls the session. The project’s **Browser** view renders live screenshot frames and forwards mouse clicks and keyboard input while the owner holds control. It supports session and tab selection, navigation, close, and control handoff. Shift+Esc returns keyboard focus to the cockpit controls.

**Agent and owner controls.** Start with a project-scoped Cezar CLI that lets an authorized task launch or select a session, navigate, inspect pages, click, type, switch tabs and capture screenshots. Each operation targets that session ID and uses the task's existing project scope. An MCP adapter can expose the same operations later if needed. The cockpit streams the view of that session and routes the owner's mouse and keyboard input to the same tab. Playwright supplies browser automation. Cezar supplies the live view, input routing and control handoff.

Only one controller sends input at a time. The owner can watch while the agent drives, take control once an in-flight action settles or is cancelled, and hand control back. The agent sees the current tab and page state on return. Handoff preserves cookies, storage and open tabs.

**Reuse and boundary.** Cezar already has a task Preview for browser-reachable URLs. The [task preview apps spec](2026-10-31-task-preview-apps.md) describes a separate-origin hosted gateway for framed previews. Reuse Preview and its project or task navigation where they fit. D15's VM-side browser has its own tabs, profile and live controls. It can open a VM-local app without requiring that app to be exposed on an externally reachable port.

**Acceptance:**

- From a laptop, sign in to the cockpit through HTTPS and download a project artifact. Open an explicitly network-reachable app at its VM address and port in a separate tab.
- In the same project, have task agents launch two browser sessions against different apps, including one loopback-only VM app. See both sessions in the project list, open either live view and interact with it, and return control to the agent.
- Have the agent open a VM-loopback app. Take control in the cockpit and change a form field. Hand control back and verify the agent reads the new value in the same tab with its session state intact.
- Close one session and verify the other remains usable. A different project cannot attach to either session. Publish a screenshot to the originating project.

## Data model and storage

| What | Where | Notes |
|---|---|---|
| Published project artifacts | Cezar-managed project data outside the task worktree | retained independently of runs, with stable IDs and origin metadata (D13) |
| Metrics summary | `.ai/cezar/runs/<id>.metrics.json` | derived when the run ends; rebuilt on demand |
| Scores | `.ai/cezar/runs/<id>.scores.json` | one entry per scorer; holds `harnessVersion` and project commit |
| Project queue | `.ai/cezar/factory/queue.json` | causes with state `open`, `processing`, `processed`, `dismissed`, `escalated`, `deferred` |
| Harness queue | `~/.cezar/factory/harness-queue.json` | workspace-wide |
| Improvements | `.ai/cezar/factory/improvements.json` | run, clusters, decisions, PR, merge commit, before/after |
| Benchmark results | `.ai/cezar/factory/benchmarks/<suite>/<at>.json` | one matrix per run |
| Run identity | `startCommit`, `harnessVersion` on the run and on Continue steps | written at run or Continue start, beside the existing run snapshots |
| Replay source | the run record: `replayOf` (run id), `replayChange` (what was changed), and the existing `groupId`/`variant` | replays are variants |
| Installed harness versions | `~/.cezar/versions/<id>` (self-update's layout) | unchanged |
| Harness build worktrees | `~/.cezar/factory/builds/<sha>` | one per release; pruned with its version |
| Release log | `~/.cezar/factory/release-log.ndjson` | releases, stages, switches, rollbacks |

`.ai/cezar/factory/` joins the `ensureDataGitignore` allowlist as ignored state. Every file is optional and rebuilt when missing. A missing queue starts empty, and causes that were never processed are re-derived from recent scores.

**Metrics summary:**

```json
{ "runId": "…", "workflow": "implement", "runner": "codex", "model": "example-model",
  "startedBy": "manager | owner | automation | improvement | benchmark | replay",
  "startCommit": "<sha>", "harnessVersion": { "id": "…", "commit": "<sha>" },
  "wallMs": 0, "activeMs": 0, "modelMs": 0, "toolMs": 0,
  "tokens": { "input": 0, "output": 0, "cacheRead": 0 },
  "requests": 0, "contextAvg": 0, "contextPeak": 0,
  "toolCalls": 0, "toolResultChars": 0,
  "largestOutputs": [{ "call": 1, "tool": "Bash", "chars": 0, "head": "…" }],
  "longestCalls": [{ "call": 1, "tool": "Bash", "ms": 0, "head": "…" }],
  "budget": { "tokens": 0, "minutes": 0, "exceeded": [] },
  "outcome": { "status": "done", "pr": "…", "review": "approve", "checks": { "passed": 0, "failed": 0 } },
  "interventions": [{ "kind": "say | retry | switch | cancel", "by": "manager | owner", "at": "…" }] }
```

**Score:**

```json
{ "scorer": "efficiency", "label": "wasteful", "score": 0, "pass": false,
  "reasoning": "…", "evidence": ["…"],
  "causes": [{ "category": "repository", "target": "docs", "evidence": "…", "fix": "…" }],
  "judge": { "runner": "<runner>", "model": "<model>", "transcriptChars": 0, "shortened": false },
  "harnessVersion": "<sha>", "projectCommit": "<sha>", "at": "…" }
```

**Transcript rendering for the judge** (plain text, in order):

```
# Run <id8>: <title>
workflow implement · codex example-model · started by manager · status done · PR <url>
## Brief
<task text>
## Metrics
<the summary above, as lines>
## Transcript
[+0:00] assistant: <text>
[+0:05] tool Bash (2.4 s, 12,340 chars): <command>
<output; when shortened: first 1,500 chars … [9,840 chars cut] … last 500 chars>
[+0:09] owner said: <text>
...
## Final message
<text>
```

**The judge prompt:** the scorer's description, labels and rubric; the cause schema with the target list; and the instruction to answer only with JSON quoting the transcript, followed by the rendered transcript.

## Settings, CLI and API reference

**Settings (`factory` in `~/.cezar/config.json`; per-project overrides in `.ai/cezar/config.json`):**

| Key | Default | Project override |
|---|---|---|
| `judge.runner`, `judge.model` | unset (the project's default runner at low effort) | no |
| `models.lowReasoning.runner`, `models.lowReasoning.model` | unset (the project's default runner at low effort) | no |
| `models.lowReasoning.healthUrl` | unset (skip the probe). Set it to the primary's model-list endpoint through the local relay. A response that requests authentication confirms reachability without adding credentials to the probe. | no |
| `models.highReasoning.runner`, `models.highReasoning.model` | unset (the project's default runner at high effort) | no |
| `models.switchAbove` | `0.8` | no |
| `models.lowReasoningFallback` | empty ordered list of runner and model pairs | no |
| `scoring.enabled` | true | yes |
| `scoring.sampling.<scorer>` | 100 | yes |
| `budget.tokens`, `budget.minutes` | 3,000,000, 30 | yes |
| `improvement.enabled` | true | yes |
| `improvement.threshold` | 5 | yes |
| `improvement.ageDays`, `improvement.minForAge` | 3, 2 (harness 7, 2) | yes |
| `improvement.cooldownRuns`, `improvement.cooldownDays` | 5, 3 (harness 10 runs) | yes |
| `improvement.approval` | `manager` | yes |
| `improvement.scope` | all five | yes |
| `harnessProject` | auto-detected | no |
| `release.benchmarkTolerance` | 10 | no |

**Env:** `CEZ_SCORING=0` turns scoring off, and `CEZ_SELF_IMPROVEMENT=0` turns improvement runs off. Both are listed in `.env.example`.

**CLI:**

| Command | Does |
|---|---|
| `cez factory check` | validate the project's factory files |
| `cez score <run> [--scorer s]` | score or re-score a run |
| `cez improve [--project p]` | start an improvement run now (guards apply) |
| `cez replay <run> [--harness v] [--workflow w] [--model m] [--runner r] [--effort e] [--skill s] [--brief t] [--times n]` | replay a run with one change, as a variant beside it |
| `cez benchmark <suite> [--config c]`, `cez benchmark add <run> --suite s` | run or grow a benchmark |
| `cezar secrets set NAME --description "…"`, `cezar secrets describe NAME "…"` | secret descriptions |
| `cez-manager workflows|secrets|skills|models|agents|scores` | list commands (D3) |
| `cez-manager improve --project p` | the manager starts an improvement run |
| `cez-manager task create … --workflow w --secrets a,b --budget-tokens N --budget-minutes M` | task options |
| `cez-manager task budget <run> --tokens N --minutes M` | raise a budget |
| `harness-release [<sha>] [--rollback] [--force]` | the harness release workflow (harness project), built on `cezar link` and `cezar use` |
| `cezar install`, `cezar use <id>`, `cezar versions` | (exist) self-update's install, switch and list |

**API (all under `/api/v1`; project routes also under `/p/:projectId`):**
- `GET /runs/:id/metrics`, `GET /runs/:id/scores`, `POST /runs/:id/score`;
- `GET /factory` (definition, settings, queue, improvements), `GET /factory/check`; the built-in factory automation handles improvement run-now;
- `GET /scores?since&groupBy=scorer|category|target`;
- `POST /runs/:id/replay` (returns the variant group), and the existing `GET /groups/:groupId`, which gains scores per variant;
- `GET|POST /benchmarks`, `GET /benchmarks/:suite/results`;
- `GET /workspace/scores`, `GET /workspace/factory/harness-queue`;
- `PUT /secrets/:name` gains `description`.

Every route has its zod schema in `packages/contract` first, per AGENTS.md.

**Events** (the workspace SSE bus): `score.recorded`, `score.changed` (pending and error invalidations with project and task IDs), `budget.exceeded`, `improvement.started`, `improvement.finished`, `release.switched`, `release.rolledBack`.

## Failure handling and edge cases

| Case | Behaviour |
|---|---|
| The judge endpoint is down | scores stay `pending`; retry after 5 min, 30 min, then 2 h; then `error`, with a note on the Factory view. Runs are never blocked by scoring. |
| The judge returns invalid JSON | one retry with the validation error appended; then `error` |
| A judge call takes too long | 3-minute timeout per call, counted as an invalid reply |
| A run is cancelled before it starts, or is a dry run | not scored |
| A run is cancelled mid-way | `outcome` isn't scored; `efficiency`, `procedure` and `scope` are |
| A run is very long (transcript over the window) | shortened only in its largest outputs (D5); if the metrics, brief and calls alone don't fit, scored as `error: too large`, and the run is listed for owner attention |
| Scoring falls behind | one judge call at a time per machine. Ready Outcome and Efficiency jobs for the first minute take priority. Within each priority, newer runs go first. The Factory view shows pending scores. |
| Two causes contradict each other | both stay; the improvement run's clustering decides |
| The same cause keeps recurring after a fix | the next run receives the earlier fix and its before/after, and may revert or redraft it |
| An improvement run fails or is cancelled | its causes return to `open`; the next trigger retries; three failures in a row pause that queue and tell the owner |
| An improvement PR is closed unmerged | its clusters return to `open` with the close reason |
| The harness project isn't registered | the harness queue fills and is visible; nothing consumes it |
| A release fails mid-switch | `cezar use <previous id>` restores it; the release log records it; the harness manager is told |
| A replay's original predates run identity | it's refused, with the reason; it can still be added to a benchmark by hand with a chosen `startCommit` |
| A replay's start commit is gone (history rewritten) | it's refused, with the reason |
| A replay asks for a harness version that's been pruned | it's refused, listing the installed versions |
| The owner edits factory files by hand | normal; `cez factory check` runs on load; scoring and improvement use whatever is committed |
| Two machines share a project | queues and scores are machine-local state; each machine scores its own runs |

## Security and privacy

- **What the judge sees:** redact inputs before formatting and shortening them for the judge. Include the preserved brief and cited spec text with the transcript and metrics. Apply the existing token patterns, host values, live run values captured before teardown, and values in the workspace and project secret stores. Scoring requires redaction even when run logging opts out. If the secret store is unreadable, record a scoring error.
- **Where the judge runs:** the default judge is self-hosted, so transcripts stay on the internal network. Choosing a hosted judge model is a settings change with a warning in Settings.
- **Scores:** reasoning and evidence quote transcripts, so the same redaction applies before storing them.
- **Improvement runs** are ordinary tasks, with the project's secrets and grants. They can't widen secrets or permissions without the owner (D6).
- **Benchmarks** never push, merge or deploy, and skip check steps marked with side effects.
- **The harness release** runs with the owner's own permissions, and only on commits merged to `factory`.

## Zero config and compatibility

- **Nothing is required.** With no files, a project gets the built-in task workflows and scorers and the default settings. Without a configured judge, it falls back to the project's default runner and model at low effort, with a note in the Factory view.
- **Default-on features that cost model time,** following AGENTS.md's zero-config rule. These are owner-approved exceptions on this fork, recorded in its AGENTS.md:
  - scoring (`CEZ_SCORING=0` to turn off);
  - self-improvement (`CEZ_SELF_IMPROVEMENT=0`);
  - autonomous managers by default (`CEZ_MANAGER_AUTONOMOUS_DEFAULT=0`);
  - a manager per project (`CEZ_AUTO_PROJECT_MANAGERS=0`).
  
  Every `CEZ_*` variable is listed in `.env.example`.
- **Old workflows** without `budget:` or agent-step `secrets:` behave exactly as before. Old runs without metrics or scores parse and show empty columns.
- **New API routes** are inventoried in `BACKWARD_COMPATIBILITY.md` §2, and the contract-parity and route-parity tests cover them.

## Already shipped on the fork

| Commit | What |
|---|---|
| `3a12b6900`, `5aa93a1d3` | autonomous managers; a manager per project; `manage-project` as a skill |
| `f396b75eb` | the `agents` secret audience; `cezar secrets get/env` |
| `6f8519c88` | manager-only skills; `task create --skill`; no managers for scratch projects |
| `6a00d2387` | reviewers read Azure Repos PRs (`az repos pr`, PR merge-ref fetch) |

## Modules

| Area | Change |
|---|---|
| `contract/` | workflow `budget`; agent-step `secrets`; run fields `grantedSecrets`, `budget` (generalizing dispatch's `budgetUsd`), `onBudget`, `budgetExceeded`, `startCommit`, `harnessVersion`, `replayOf`, `replayChange`; variant overrides; metrics, score, cause, queue, improvement, scorer, suite and task schemas; secret `description`; `factory` settings in workspace and project config; new events |
| `workflows/` | lift the agent-step `secrets` rule; built-in task workflows; the capability block; budget accounting |
| `factory/` (new) | load and validate scorers and benchmarks with built-in defaults; `cez factory check`; settings resolution |
| `managers/` | list commands; `--secrets`, `--budget-*`, `task budget`, `improve`; budget and improvement follow-ups; `TurnStatsCollector` reused for tasks |
| `scoring/` (new) | metrics summary; transcript rendering, shortened to fit; the judge queue and call; scores, causes, evidence check; routing; re-scoring |
| `improvement/` (new) | queues, the hourly trigger, guards, batch briefs, decisions file, bookkeeping, before/after |
| `benchmarks/` (new) | the suite runner and matrix; `benchmark add` |
| `workspace/secrets*` | `description` |
| `server/` | the routes and events above |
| web | score columns, Scores panel, Factory view, Factory settings |
| `manager-skills/` | `manage-project` (list commands, workflow choice, budgets, improvement, the D11 operating rules, rewritten as the D12 project lead); `manage-harness` (new: D11's release and public-fork rules) |
| `skills/improve-factory` (new) | the improvement playbook |
| `self-update/` | used as is: `linkCheckout` from a build worktree, `activate` (`cezar use`), the launchers, supervisor restart |
| release | `scripts/harness-release.mjs` (wait for idle, health check, automatic `use <previous>`, staging cockpit, log) and the `harness-release` workflow; the unit runs `~/.cezar/bin/cezar` with `CEZ_SUPERVISED=1` |
| variants (spec 010) | per-variant overrides; replay source; cap 5 for replay groups; score columns in the Compare view; no winner pick for replay groups |
| `automations/` | the `factory` event source and a built-in automation per project |
| `usage-ledger/` | `INTERNAL_CONSUMERS.scoring` |

## Tests and acceptance

- **Task workflows:**
  - a workflow's `budget` and agent-step `secrets` apply;
  - explicit flags override single settings;
  - existing workflows without these fields behave exactly as before;
  - `operate` falls back on a machine without OpenCode.
- **Capability block:** names exactly the granted secrets and never a value; lists the workflows and the attached skill; trims in order and stays under the cap.
- **Budget:** one follow-up per crossing; the next at 2×, then 4×; queued, parked and gate time don't count.
- **Metrics,** from a replayed log of the first end-to-end test's upgrade task: 116 model requests, about 93k average context, the 77k first output among the largest.
- **Scoring:**
  - every sampled scorer records a valid label, or an error after one retry;
  - a failing score has 1–3 causes, each with evidence found in the transcript or metrics;
  - an over-long transcript is shortened only in its largest outputs and fits the window;
  - a judge outage leaves scores pending and retries;
  - scoring creates no runs and never blocks one.
- **Routing and triggers:**
  - a cause routes to the project or harness queue by its target, and one failure can feed both;
  - 5 causes, or a 3-day-old cause with at least 2, starts exactly one run;
  - a manual start skips the threshold but not the guards;
  - nothing starts while a run is in flight or its PR is open, or during cooldown;
  - a failed run returns its causes.
- **Approval:** an autonomous manager merges a reviewed PR that changes scorers, `improve-factory`, its skill or `harness-release` without a changed-files lookup, at the reviewed head it passed (a moved head is refused); an explicit `owner` policy or a non-autonomous manager still waits for approval.
- **Run identity:** every run records `startCommit` and `harnessVersion` at start, including dispatched children and Continue.
- **Replay:**
  - a replay starts from the original's `startCommit` with its saved workflow and inputs, changes exactly the one thing asked, and joins the original's variant group;
  - its row has its own scores, and the Compare view shows them per variant;
  - it never pushes, merges or deploys, and never feeds a queue;
  - a `--harness` replay runs on a staging cockpit of that version.
- **Budgets:** an old dispatch record with `budgetUsd` parses and still parks; a top-level run notifies.
- **Benchmarks:** a suite replays every task under every configuration, `times` each, without side effects, and records a matrix.
- **Harness release:**
  - it links each build as its own version and switches through `cezar use`;
  - a failing build, benchmark or health check keeps or restores the previous version;
  - no switch happens while work is active;
  - scores record `harnessVersion`.
- **Manager rules (D11):** the shipped `manage-project` skill states every D11 rule; a run's process has a lower CPU priority than the cockpit.
- **One message to production (D12.7):** a reported bug in a project with a deploy workflow ends merged, deployed and verified where it was reported, with a regression test, and no further owner messages; a failed verification reopens the outcome instead of reporting it done.
- **Project lead (D12):** a project without a charter gets a drafted one as a docs PR; a new manager session's first read is the charter; a finished outcome's PR updates its Progress and Backlog; the manager never merges a change to vision, goals or non-goals.
- **Compatibility:** old run files parse; contract-parity and route-parity tests pass; every new env var is in `.env.example`.

**Acceptance:**
- Rerunning the first end-to-end test's deploy request needs no round trip to the owner for access, and its tasks stay within budget.
- Every finished task shows Outcome and Efficiency within two minutes when the judge is up (v5.35; a self-hosted judge measured 65–82 s on real transcripts).
- Within two weeks of D6 shipping, at least one project improvement PR and one harness improvement PR have merged, and the failure rates of their clusters have dropped.
- The overseer's calibration (roadmap M3) shows the judge agreeing with the overseer on pass/fail for at least 80% of sampled runs, and on the main cause's target for at least 70%.

## Open questions

1. **Hard budgets:** should a task at 4× its budget pause until the manager answers?
2. **Scoring scope:** score tasks the owner starts by hand too (default yes), or only manager and automation tasks?
3. ~~**The judge model's context window**~~ answered in M0: 262,144 tokens, so most transcripts fit whole.
4. **Scoring the managers:** apply the same metrics, scorers and improvement to manager turns, after D6.

## Changelog

- **v5.65:** D15 records VM selection, version switching, project migration and Open WebUI deployment acceptance.

- **v5.64:** D14 records that operator Full access is an installation-local preference. D3 records the prompt-only comment policy.

- **v5.63:** D15 documents the cockpit browser view and owner input.
- **v5.62:** D15 documents tab selection and exclusive owner-task control at the browser API.
- **v5.61:** D15 documents the task CLI and execution-bound browser authorization.
- **v5.60:** D15 records the project browser host lifecycle and owner API.
- **v5.59:** D14 documents per-launch native manager permissions.
- **v5.58:** D14 documents manager chat terminal handoff and ownership.
- **v5.57:** D14 documents permission changes through native operator resume.
- **v5.56:** D14 documents the saved operator permission default and per-launch overrides.
- **v5.55:** D14 documents workspace-owned browser terminal sessions and hosted reattachment.
- **v5.54:** D14 documents the local cockpit workspace operator launcher.
- **v5.53:** D14 records the workspace operator shell launcher, account selection and native resume.
- **v5.52:** D3 documents manager groups, sibling base reads and per-repository handoffs.
- **v5.51:** D3 adds manager project onboarding and documents Azure checkout and charter recovery.
- **v5.50:** D3 documents manager project attach and detach, including approval and access rules.
- **v5.49:** D3 documents manager discovery of connected and registered projects, including project access and supervisors.

- **v5.48:** D9 specifies waking the harness manager once per release report through its existing follow-up policy.

- **v5.47:** D15 records the VM toolchain, shared skills, and separate GitHub and Azure CLI and Cezar forge credential checks.

- **v5.46:** D15 specifies Playwright-backed agent controls, a shared browser session, and owner-to-agent control handoff.

- **v5.45:** D15 records authenticated HTTPS cockpit access, direct VM app access, and on-demand project browser sessions.

- **v5.44:** D3 records multi-skill task provisioning and the project-root graphify convention. D14 covers scoped skill and MCP setup prompts and distinguishes approval policy from sandbox and tool access.

- **v5.43:** D14 makes harness configuration and direct repository edits explicit and records the proposed terminal handoff and session permission controls.

- **v5.42:** D14 specifies an owner-initiated workspace operator with CLI, API and filesystem access. D13 uses existing task continuation to identify a file and the manager approval action to remove it.

- **v5.41:** D13 records current task artifact behavior and adds durable project publication, previews and local file access, selected-file handoff and scoped removal.

- **v5.40:** the owner made self-improvement on demand. The `factory` automation is created off, so nothing improves on a schedule; scoring and the cause queues continue. A manual start (owner, manager, `cez improve`) skips the threshold, the failure pause and the cooldown, never one-at-a-time. The scored reviews are documented as plain files that any agent can work from without the workflow. `improve-factory` keeps its full validation list and gets no related-tests gate, so its scope check runs before any agent-supplied command.
- **v5.39:** the owner removed the owner-protected merge gate. D6 "Approval", the grader principle, D9 and D11.1 drop the protected path list, D7 drops its "Always the owner" row, the hold on unreadable file lists and the 400-line limit; an autonomous merge no longer looks up changed files. Independent review, exact-head checks, project access, explicit non-autonomous and `owner`-policy approval, the owner for widened secrets or permissions, and the `credential-health` enable guard stay. The overseer audits changes to scorers, the judge settings, `improve-factory` and `harness-release` after merge. Those changes get D11.2's review split: an independent review for every self-improvement PR and every runtime change, the manager's own diff check for a skill, rubric or docs-only PR outside self-improvement. A manager merge carries the reviewed full head SHA as a precondition. v5.31's history below is kept.
- **v5.35:** the scoring latency target is two minutes, not one. Measured on the installed build, the self-hosted judge needs 65–82 s for Outcome on real transcripts, and the queue already gives Outcome and Efficiency priority. Reaching 60 s would mean a hosted judge, which sends transcripts off the owner's network, against D5's reason for a self-hosted one. Calibration is reliable (observations C-5). The overseer revised it as spec owner; the owner can restore one minute with a faster judge route.
- **v5.38:** D6 scans the checked public harness improvement commit range for known private run references before the forge push. This covers commit messages and added lines in every outgoing commit. A hit or an unreadable range returns the batch for a clean candidate.
- **v5.37:** D8 releases an improvement's queue slot while it waits for its own benchmark. Failed, interrupted and timed-out gates cancel their remaining queued or active replay variants. An automatic matrix includes a configuration that inherits the exact candidate workflow's agent selection.
- **v5.36:** D5 prioritizes ready Outcome and Efficiency during a run's first minute. A single worker processes each ready priority group newest first.
- **v5.35:** D8 allows the configured OpenCode route for explicitly tool-free text benchmarks. Use the existing stateless generation mechanism and empty scratch directory. Workflows with tool grants still require the Codex replay broker.
- **v5.34:** D6 records the checked commit and the decisions before submitting a PR. Final autosave must retain the same commit. Recovery tracks an already-open PR even if the decisions artifact has been removed. The checkpoint preserves recorded outcomes.
- **v5.33:** D6 workflow hardening. The host claims and records a batch before admission. The built-in workflow is available only to that admission path, with the owner-approved bundled skill. A project validates the exact batch decisions and configured change scope before publication. The harness keeps the agent's task evidence out of the public PR. The ordinary project body comes from the optional `pullRequestDescription` in the decisions file. Use the built-in automation for all user and manager starts. Record a merge only with the forge's exact commit and timestamp.
- **v5.32:** D6 improvement run as built:
  - the built-in `improve-factory` workflow (the skill, `cez factory check` with two repairs, the draft PR) stays out of the workflow picker, and a project's own `improve-factory` workflow replaces it;
  - the decisions file is `$CEZ_ARTIFACTS_DIR/improvement-decisions.json`, outside the diff;
  - the run's final message is the PR description;
  - a run that finishes without a valid decisions file counts as failed and returns its batch;
  - `POST /factory/improve` is the owner's "Improve now";
  - nothing starts until the owner has installed the `improve-factory` skill;
  - a merge is recorded by time, and the cooldown counts the project's scored runs since it;
  - the automation trigger, `cez-manager improve` and the harness digest follow.
- **v5.31:** D6 protection: owner-protected paths hold an autonomous manager's merge for the owner, with renames counted and a fallback for forges without a file list. The 400-line limit waits for improvement PR records.
- **v5.30:** D6 bookkeeping edge cases: batches of at most 50 open causes, a closed unmerged PR reopens its causes, harness escalations return to the harness queue, a three-failure pause on automatic starts, and the cooldown ends at its first limit.
- **v5.29:** D5 defines each cause target, after calibration showed blind labels putting Cezar's own sandbox, grants and built-in workflows under `infra` or `workflow` instead of `harness`.
- **v5.28:** D8 uses the original Codex profile for authenticated alternate-version agent replay. Input attachments stay limited to the recorded task, and staged execution returns usage data for comparison. Durable scoring remains outside the scratch cockpit.
- **v5.27:** D8 reuses the Codex broker and the replay check sandbox for isolated agent edits. Alternate harness checks retain their diff after the scratch cockpit closes.
- **v5.26:** D8 restricts replay check reads to the worktree and minimal runtime, blocks Git administration and skips autosave and external checkout filters.
- **v5.25:** D8 keeps replay worktree creation and cleanup clear of Git checkout hooks and Cezar lifecycle scripts.
- **v5.24:** D8 specifies the execution boundary for local replay checks, including network isolation and failure when the sandbox is unavailable.
- **v5.23:** D5 emits an invalidation for pending and error scores so an open cockpit reflects outages, retries and failed evaluations.
- **v5.22:** D5 redacts the full judge input, including the preserved brief, and redacts parsed verdicts before storage and events. Logging preferences apply to run logs. Scoring protects its own model boundary.
- **v5.21:** D5 requires OpenCode's stateless text generation for the judge. When the installed version cannot provide it, scoring records a configuration error.
- **v5.20:** D5 defines the two-attempt context limit fallback and accepts a single fenced JSON object. The scope scorer reads explicitly cited decision headings from the run's pinned commit. It excludes unrelated sections and working-copy edits.

- **v5.19:** D4 specifies child token and time reservations, inclusion of measured cached input and follow-up coalescing. D5 keeps missing historical request and context fields optional.

- **v5.18:** D8 records initial and Continue identity separately, and specifies the representation when the project commit or harness commit is unavailable.

- **v5.17:** D2 keeps ordinary tasks on project defaults, adds the high-reasoning alias and configurable usage threshold to existing account selection, and adds cached admission-time probing and ordered hosted fallbacks for the low tier. Manager chat stays user-selected.

- **v5.16:** D2 adds a three-tier delegated task ladder and an 80% OpenAI usage threshold for admitting new ordinary tasks. Manager chat stays user-selected. M2 owns adoption and acceptance.

- **v5.15:** D12.7, one message carried to production: reproduce, fix with a regression test, review, merge, deploy, verify the reported behaviour where it was reported, roll back on breakage; done means verified. Rules renumbered so the role stays last.
- **v5.14:** D12: every project keeps `.ai/project.md` (existing roadmaps are linked, not adopted); charter updates ride in the outcome's own PR, since the manager never commits.
- **v5.13:** D12, the manager as project lead: a committed charter (`.ai/project.md`) holding vision, goals, non-goals, a ranked backlog, progress and open questions; plans in the charter, not the chat; effort scaling; self-contained briefs; ideation within the vision; a progress cadence; role first. Drawn from public orchestrator and manager designs.
- **v5.12:** principle: the manager stands in for the owner through the same task paths; hand-made tasks stay first-class and get every addition.
- **v5.11:** D11, manager operating rules, so the rules the harness manager was given during M1 live in the product: ungated by default, reviews only for runtime changes, two review rounds then the manager decides, ambiguities decided and recorded, docs-only trunk commits never force a rebase, shared-machine test limits and a lower CPU priority for runs, brief contents, detached harness releases, a public fork stays generic.
- **v1:** first draft ("software factory feedback").
- **v2:** separate list commands; optional `--secrets`; the judge reads the full transcript; helper scripts live in skills; pattern detectors dropped.
- **v3:**
  - Warp's design merged in;
  - roles became task workflows;
  - policy moved to settings (no `factory.yaml`);
  - deterministic trigger plus manager and owner starts;
  - Cezar's existing metrics reused;
  - 1–3 routed causes per failure;
  - one-person defaults.
- **v5.10:** descriptions are printable one-line text: control characters are refused at write and omitted at render, so runners never escape them.
- **v5.9:** `implement` without `validation.commands`: the `test` script, else no checks and a note on the PR.
- **v5.8:** no provider or project-specific names in the harness: the judge and the low-reasoning model (`operate`) are machine settings (`factory.judge`, `factory.models.lowReasoning`); evidence and examples made generic.
- **v5.7:** render applies the same own-value check (omit), covering older descriptions; still no other scanning.
- **v5.6:** secret descriptions: refuse one containing its own secret's value at write time; no other scanning or scrubbing.
- **v5.5:** the capability block's omission-count line is mandatory and exempt from the cap, like secret names.
- **v5.4:** agent-step secrets on Continue: the resumed step's recorded allowlist, else the intersection of all agent steps' allowlists; never widen on doubt.
- **v5.3:** the capability block's 2k cap never drops secret names; names alone may exceed it, listed compactly (conflict raised by the harness manager in M1).
- **v5.2:** `implement` validates with check steps from `.ai/agentic.config.json` (M0 warm-up finding).
- **v5.1:** findings from M0: release ids via linked build worktrees, a TLS relay for a self-hosted endpoint, a 262k-token judge window.
- **v5:**
  - a reuse map of what Cezar already has, part by part;
  - budgets generalize dispatch's `budgetUsd` with park or notify;
  - the judge reuses the one-shot model-call path;
  - the improvement trigger is an automation event source;
  - run identity (`startCommit`, `harnessVersion`) and replay as variants (spec 010), with benchmarks as saved replays;
  - harness releases built on self-update (`~/.cezar/versions`, `cezar install`, `cezar use`, supervisor restart) instead of a new layout;
  - weekly reports as artifacts.
- **v4:** data model and storage; settings, CLI, API and events reference; failure handling and edge cases; security and privacy; zero-config and compatibility (env vars, owner-approved exceptions); calibration targets in acceptance.

## Sources

- Warp blog: [engineering self-improving software factories](https://www.warp.dev/blog/engineering-self-improving-software-factories), [closing the loop](https://warp.dev/blog/agent-self-improving-software-factories), [the road to self-improving software](https://www.warp.dev/blog/self-improving-software-proactive-agents).
- Warp docs: [scorers](https://docs.warp.dev/factories/measure-and-improve/scorers/), [self-improvement](https://docs.warp.dev/factories/measure-and-improve/self-improvement/), [automations](https://docs.warp.dev/factories/automations/), [factory as code](https://docs.warp.dev/factories/factory-as-code/).

Where Cezar differs on purpose:
- it's local and needs no configuration;
- task workflows replace Warp's agent definitions, because Cezar's workflow steps already carry model, skill and tools;
- policy lives in settings rather than in a factory file the loop could edit;
- failures carry routed root causes, so fixes can land in the right repository;
- it adds the harness tier (D9), which Warp doesn't describe.
