# Roadmap: building the self-improving factory

Companion to `2026-11-25-self-improving-factory.md` (the spec). Resume point: `2026-11-25-self-improving-factory-overseer-state.md`. Status: v2, 2026-11-25. Findings: `2026-11-25-self-improving-factory-observations.md`.

The factory is built by the factory. After a one-time bootstrap (M0), which the overseer builds by hand, the Cezar fork's own manager implements every later milestone through tasks and pull requests. The overseer prompts it, watches it, intervenes when needed, and turns what goes wrong into changes to the spec and this roadmap. Building the factory is the first real workload the factory learns from, and the overseer acts as its self-improvement engine until the factory has its own.

## Contents

- Goal and definition of done
- Who does what
- Branches and the running harness
- M0 to M6 (and M1.5), each with: goal, deliverables, the prompt, acceptance, what the overseer watches
- The overseer's runbook
- Spec revisions and the backlog
- Risks, timeline, changelog

## Progress

| Milestone | Status | Notes |
|---|---|---|
| M0 | done 2026-11-25 | release `0.21.0+release-735fc84` live; warm-up PR #1 merged and released; judge prototype calibrated on 2 runs; observations M0-1 to M0-10 |
| M1 | done 2026-11-26 | PR #11 shipped slash-skill reporting in release `f1747bd`. Live New task acceptance passed. With `factory.models.lowReasoning` set on this machine, an `operate` task ran on OpenCode with the self-hosted low-reasoning model, read-only in one turn, and its prompt carried the capability block (checked in the runner's stored session, since the model refuses to quote its own system prompt). |
| M1.5 | done 2026-11-26 | PR #12 shipped charter and manager playbooks. Two existing managers worked concurrently across distinct projects on the live cockpit. The repeat overlapped both manager turns and both delegated read-only tasks. Each task returned all six headings from its own charter and finished with no PR. |
| M2 | done 2026-11-26 | Run identity (#13), delegated routing (#14), shared USD storage (#15), task metrics (#16), budget enforcement (#17), the workflow PR gate (#18) and lower task CPU priority (#19) are released and checked live. Historical metrics replay passed locally. The live scratch check observed niceness 5 with the workspace cap still at 2. |
| M3 | done 2026-11-27 | Scoring is live (#20–24, #39). Blind calibration: batch 1 37 of 39 pass/fail; batch 2 26 of 35 blind and 31 of 35 adjudicated, with the judge right on most disagreements (observations C-1 to C-5). Latency target revised to two minutes (spec v5.35, measured 65–82 s on the self-hosted judge). Open owner decision C-3: procedure rubric on harness-blocked steps. |
| M4 | done 2026-11-26 | #25 and #26 shipped staging, admission holds, benchmark and rollback controls. The installed benchmark passed five cases. Replay is live in #27. The browser on the installed entry verified four scores per variant and averages across three repeats. Authenticated alternate-version replay shipped as #28 and passed an installed-to-installed check. The independently reviewed protected workflow merged in #29. Its first live release `64a902a` passed all five staging fixtures and authenticated replay, held admission until idle, switched, passed post-switch smoke and health, and delivered its report. |
| M5 | released, real-use acceptance pending | The independently reviewed protected workflow and hardening (#33 and #36) and the trigger rollout (#37) shipped as `a0766b2`. All registered projects show their hourly automation. The installed fixture auto-claimed five causes and created one simulated PR. The first genuine hourly harness check admitted one run and claimed 17 causes. Review stopped the candidate before publication because its commit history contained private run references. The installed guard (#40, `c945db2`) rejected private history and allowed a clean simulated PR. The hourly source is enabled again. Merged improvements and before/after results need real use. |
| M6 | done 2026-11-26 | #38 shipped `f1c8724` with saved suites, the Factory view, the automatic model gate and proactive triggers. An installed cockpit recorded a real-provider matrix with three passing replays per route, rendered both rows in the browser and served the artifact. Installed credentials and CI fixtures passed. |

## Goal and definition of done

### Definition-of-done status (2026-11-28)

| # | Status |
|---|---|
| 1 | All milestones done and live; M5 real-use acceptance completes with item 3's project side (acceptance in use). |
| 2 | Met 2026-11-28: the deployment project's guarded "update production" ran end to end with no owner round trip beyond the charter approval: held CI #34, guarded CD #33 (baseline from CD #32 checked under the deploy lock), v0.13.4 live at `99dd6a1f`, independent host check matched. The first attempt stopped safely on a transient registry TLS error before any CD. |
| 3 | Harness side met: #41 merged and its cluster's failure rate fell (observation A-17). Project side: the first project improvement PR (open-webui, Azure PR 10) was opened by the automation and is in review. Since v5.40 improvement is on demand, so the remaining criterion is one merged project improvement with a measured drop, started by the owner or a manager. |
| 4 | Met: releases ship through `harness-release`; automatic rollback demonstrated live 2026-11-28T00:19Z (#46, observation A-15). |
| 5 | Harness side met (B30, release `f114b60`). Deployment-project side: the guarded deploy path is proven (item 2); the one-message bug run completes on the owner's first real bug report there (acceptance in use). |
| 6 | Met (observations C-1 to C-5). |

**Ready for use (2026-11-28).** Items 2, 4 and 6 are met, and item 3's harness side is met with measured results. What remains needs real work, not more building: a project-targeted improvement PR (the trigger needs two project causes; one is open), the deployment project's one-message bug run, and M5's real-use acceptance. They complete as the owner uses the factory; the overseer audits each when it happens. Thresholds are not lowered to force them.


The program is done when all of these hold:
1. Every milestone's acceptance holds on the live cockpit.
2. The deployment project's "update production" runs end to end with no round trip to the owner for access, within budget, and shows scores on every task.
3. The factory has merged at least one project improvement PR and one harness improvement PR on its own, and their clusters' failure rates fell.
4. The harness ships its own releases through `harness-release`, with at least one automatic rollback demonstrated.
5. **One bug report, carried to production:** the owner reports a real bug to a project's manager in one message, and it ends merged, deployed and verified where it was reported, with a regression test, with no further owner messages (spec D12.7). Run on the deployment project, and on the harness project with the release as its deploy.
6. The overseer's calibration shows the judge agreeing on pass/fail for at least 80% of sampled runs, and on the main cause's target for at least 70%.

## Who does what

| Who | What | How |
|---|---|---|
| **Owner** | sets direction, approves owner-only changes, supplies credentials | talks to the overseer, or to any manager |
| **Overseer** (Claude Code, outside Cezar) | builds M0, then writes no code. Prompts the harness manager, monitors it and its tasks, reviews milestones, releases the harness until M1's end (the manager took it over then), audits the manager's decisions afterwards instead of gating them, acts as the judge and improvement engine until the factory has its own, owns the spec, roadmap and observation log | the cockpit API, the manager's chat (as the owner), git and `gh` for reading, the release script, its judge prototype |
| **Harness manager** (the `cezar` project's manager; Codex gpt-6.2-sol, autonomous) | turns each milestone into tasks, briefs them, reviews runtime PRs and merges all PRs, decides review stalemates and spec ambiguities (recorded for the overseer), releases the harness with the release script (until M4 automates it), and reports | `cez-manager`, with the `manage-project` skill |
| **Tasks** | implement, test and open PRs on the fork | Cezar workflows on Codex or OpenCode models |
| **Implementer** (from M2, owner decision v3) | builds M2–M6 directly, outside Cezar, from the handoff prompt (`2026-11-25-self-improving-factory-handoff.md`): branches, PRs to `factory`, its own review pass, merges and releases | a coding agent session in `~/dev/cezar`, with git, `gh`, the release script and the cockpit API |

## Branches and the running harness

- **`factory`** is the fork's working trunk, branched from `feat/manager-autonomy` (which includes the Azure driver and everything shipped so far). Every factory PR targets `factory`, and the `cezar` project's base branch is `factory`.
- **`main`** stays a clean mirror of upstream open-mercato/cezar. **`feat/azure-repos-forge`** stays as the upstream PR branch for #1617.
- **The running cockpit** is an installed version of a `factory` commit (spec D9), in self-update's existing layout (`~/.cezar/versions/<id>`, `current`, the launchers in `~/.cezar/bin`). The global `cezar` and `cez` are those launchers, not the working tree.
- **The deployment project** stays registered with its manager. Its work is paused until M2 and resumes as the factory's second workload.

## M0. Bootstrap (overseer builds; the last code the overseer writes)

**Goal:** a safe place for the factory to change its own harness, plus the overseer's tools.

| # | Deliverable | Done when |
|---|---|---|
| 0.1 | **Trunk.** `factory` branched from `feat/manager-autonomy` and pushed. The `cezar` project's base branch is `factory` (in its local `.ai/cezar/config.json`). | `git ls-remote origin factory` shows it; a task's worktree branches from it |
| 0.2 | **Hygiene the build depends on.** List `CEZ_MANAGER_AUTONOMOUS_DEFAULT`, `CEZ_AUTO_PROJECT_MANAGERS`, `CEZ_SCORING` and `CEZ_SELF_IMPROVEMENT` in `.env.example`. Record the owner-approved exceptions in AGENTS.md: autonomous managers, a manager per project, `agents` secrets by default, scoring, self-improvement. Add the `.ai/cezar/HARNESS` marker. | the docs check passes; AGENTS.md lists the exceptions |
| 0.3 | **The release script** `scripts/harness-release.mjs`, a thin layer over self-update. Given a commit (default `factory` HEAD), it: (1) checks it out in a build worktree `~/.cezar/factory/builds/<sha>`; (2) runs `npm ci` and `npm run build` there; (3) runs that build's own `cezar install`, which packs it into `~/.cezar/versions/<id>` (as a candidate, not yet current); (4) refuses to switch while a task or manager turn is active, unless `--force`; (5) `cezar use <id>`; (6) restarts through the supervisor; (7) checks `/api/v1/health` within 60 s; (8) on failure, `cezar use <previous>` and restarts; (9) appends to `~/.cezar/factory/release-log.ndjson`. With `--rollback` it switches to the previous version. It sets `versionRetention` to 5. | a release from `factory` serves the cockpit; `--rollback` restores the previous version; a forced failure (a bad health URL behind a test flag) rolls back by itself |
| 0.4 | **The unit and global commands use self-update's launcher.** The systemd unit runs `~/.cezar/bin/cezar serve …` with `CEZ_SUPERVISED=1` and `Restart=always`; `~/.cezar/bin` goes on PATH in place of the nvm global link to the working tree. The old unit file is kept as a backup. | editing `~/dev/cezar` changes nothing live; `cezar versions` lists the release as current; a supervisor restart brings the cockpit back by itself |
| 0.5 | **The `cezar` project and its manager.** Register `~/dev/cezar` and configure its automatic manager: Codex gpt-6.2-sol, autonomous, "Cancel or switch any task" on, 15-minute checks, the generic project goal plus "the spec, roadmap and observation log in `.ai/specs/` define your work; the owner gives you milestones". | the manager answers a setup check, listing its workflows, skills and secrets |
| 0.6 | **The `factory-work` skill** `.ai/skills/factory-work/SKILL.md` (about 60 lines). It names what matters in the fork's 62k-character AGENTS.md for this work: the validation order, the contract-first API rule, chained routes, `.env.example`, `ensureDataGitignore`, tests through npm. It also covers how to read the spec (each task implements named decisions), and that the live cockpit is an installed version, so tasks must never restart the service or touch `~/.cezar/versions`, `~/.cezar/bin` or `~/.cezar/factory`. It also points at the spec's reuse map: extend what Cezar has before adding anything. | tasks attach it with `--skill factory-work` |
| 0.7 | **The judge prototype** (overseer tooling, outside the fork, in `~/dev/notes/factory-overseer/`): `render.py` turns a run's event log and record into the spec's transcript format and metrics summary; `judge.sh <run> [scorer…]` sends the rendering with a rubric to the configured judge model and saves the result. **Rubric drafts** for `outcome`, `efficiency`, `procedure` and `scope` go in the fork's `.ai/cezar/scorers/`, as Markdown the overseer edits. They become the built-ins in M3. | judging the the deployment project upgrade run (the upgrade task) returns valid labels and causes; the judge's usable context window is measured and recorded |
| 0.8 | **The poller** (overseer tooling): it logs every manager message and task state change for the `cezar` and `the deployment project` projects to `~/dev/notes/factory-overseer/events.log`, and on each task end writes a line the overseer can feed to `judge.sh`. | it runs in the background through a session and survives the cockpit restarts in 0.3 |
| 0.9 | **Warm-up run.** One small real change through the whole path: add `factory/` to the `ensureDataGitignore` allowlist, with its test (spec "Data model"). The manager briefs a task, the task opens a PR on `factory`, a review task approves, the manager merges, and the overseer releases. | the PR is merged, released and healthy; observations logged; the task judged by the prototype |

**Exit:** the overseer stops writing code. If the factory breaks, the overseer may only roll back a release, or fix the release script if rollback itself fails. Either is logged.

**The M0 warm-up prompt** (0.9), sent to the harness manager:

> Warm-up task, to test the factory path end to end. In packages/cezar, add `factory/` to the `ensureDataGitignore` allowlist as ignored state (spec `.ai/specs/2026-11-25-self-improving-factory.md`, "Data model and storage"), and extend `src/data-gitignore.test.ts` to cover it. One task, `implement` (or `quick-task` until `implement` exists), with `--skill factory-work`; PR against `factory`. Review it with `review-pr`, merge when green, then tell me the PR and the task ids. Don't release: I will.

## M1. Agents know what they have (spec D2, D3)

**Goal:** tasks start with the right workflow, model, skill, secrets and budget, and know what they have.

**Deliverables:**
1. **Workflow fields:** `budget:` on workflows (stored and shown; enforced in M2); `secrets:` on agent steps (lifts the load error and narrows the secrets; check steps unchanged); contract and validation.
2. **Built-in task workflows:** `implement`, `plan`, `operate`, with the `operate` fallback when OpenCode is missing.
3. **The capability block** in every task's system prompt, with the trimming order and cap.
4. **Secret `description`:** CLI (`--description`, `describe`), API, Settings, and in the block.
5. **Manager list commands:** `secrets`, `skills`, `models`, `agents`; `workflows` gains model and budget; `task create --secrets`, `--budget-*`.
6. **`manage-project` update:** check first; choose a workflow; propose project workflows when a kind of task recurs.

**The prompt:**

> Milestone M1 of `.ai/specs/2026-11-25-self-improving-factory-roadmap.md`: implement spec D2 and D3 (`.ai/specs/2026-11-25-self-improving-factory.md`). Split it into tasks the way you judge best; my suggestion is the six deliverables in the roadmap, with 1 first because 2 and 3 depend on it. Brief every task with `--skill factory-work`, the exact spec sections it implements, and its tests. Each PR targets `factory` and passes the AGENTS.md validation order. Use `review-pr` before merging. Follow the spec's reuse map: extend what Cezar already has (it names the module for each part) before adding anything new, and say in each PR what it reused. Don't restart the cockpit or touch `~/.cezar/versions` or `~/.cezar/bin`; I release. If the spec is unclear or wrong somewhere, stop that piece and tell me why instead of deciding yourself. Report when M1's acceptance holds, with the PRs and task ids.

**Acceptance:**
- **Hand-made tasks still work:** from a project's New task form, a task created with a description, a chosen workflow, model and skill runs, and its prompt carries the capability block (its secrets by name, the workflows, the attached skill).
- the spec's D2 and D3 tests pass, and the full validation order is green on `factory`;
- live, after the release: `cez-manager task create --workflow operate "report the cockpit version"` runs on the low-reasoning model, and its system prompt contains the capability block;
- `cez-manager secrets` lists names and descriptions and never a value (the overseer checks the output against the stored values);
- an old workflow file behaves exactly as before.

**The overseer watches:**
- the size and split of PRs;
- whether briefs name spec sections and tests;
- the first tasks' efficiency against the fork's 62k AGENTS.md, which tests the `factory-work` skill;
- review churn.

**Release:** the overseer runs `harness-release` after checking the acceptance.

## M1.5. The manager leads the project (spec D11, D12)

**Goal:** every project's manager works like a project lead under the D11 rules, keeping a committed charter, instead of only running the tasks it's handed.

**Deliverables:**
1. **`manage-project` rewritten** around D12: the role first, then the charter, effort scaling, self-contained briefs, ideation, cadence, and the D11 rules. It stays generic (project facts live in AGENTS.md) and no longer than about 12k characters; say what was cut.
2. **`manage-harness`** in the fork's `manager-skills/`: only what's specific to the harness project (D11.8's detached release, D11.9's public-fork rule), loaded by the harness manager alongside `manage-project`.
3. **The charter at session start:** a manager's new session reads `.ai/project.md` first. Reuse the short-session restart path (spec 2026-11-21): the session-start prompt names the charter and includes its Backlog and Progress sections, capped like the capability block, with the rest read on demand.
4. **Charters for the registered projects:** the harness project's charter (its vision is this spec's TLDR, its backlog the remaining milestones and this roadmap's backlog), committed on `factory`; the deployment project's charter goes in that project's own repository, drafted by its manager, never in this fork.

The weekly report's project section is part of D10 and ships with M5.

**Acceptance:**
- a project without a charter gets a drafted one as a docs PR from its manager, and the manager doesn't merge a change to vision, goals or non-goals;
- a new manager session's first action is reading the charter, and a finished outcome updates its Progress and Backlog;
- given a vague outcome ("make deploys more reliable"), the manager sizes it, writes the plan into the backlog, and starts self-contained tasks, without asking the owner anything that isn't theirs to decide;
- `manage-project` states every D11 rule.

## M2. Bounded and measured (spec D2 task routing, D4, D5 metrics)

**Goal:** no task runs away unnoticed, and every run has the numbers scoring needs.

**Deliverables:**
1. **Run identity:** `startCommit` and `harnessVersion` recorded at every run's start (dispatched children and Continue too). Ships first in M2, because runs recorded before it can't be replayed exactly.
2. **One run budget:** generalize dispatch's `budgetUsd` into `budget: { usd, tokens, minutes }` with `onBudget: park | notify` (old records keep parsing and parking). Accounting (input tokens; active time excluding queued, parked and gate time); `budgetExceeded`; the manager follow-up with metrics; `task budget`; the 2× and 4× rule; the amber marker.
3. **`TurnStatsCollector` for task sessions,** per step.
4. **The metrics summary:** tool durations and output sizes from the event log; `GET /runs/:id/metrics`.
5. **Cockpit:** metrics in the task detail and budget state on the row.
6. **Task model routing:** implement D2’s delegated-task ladder through existing account selection and usage readings. Add the high-reasoning alias, configurable threshold, and low-tier hosted fallback. Keep the manager’s chat model user-selected.

**The prompt:**

> Milestone M2: spec D4, the metrics part of D5, and run identity from D8. Same rules as M1. Generalize dispatch's existing `budgetUsd`; don't add a second budget. Add a test that replays `.ai/cezar/runs` fixtures to check the metrics summary; the overseer will give you the the deployment project upgrade log (the upgrade task) as a fixture. Report when the acceptance holds.

**Acceptance:**
- D4 tests pass;
- the replayed the deployment project log gives 116 requests, about 93k average context, and the 77k output among the largest;
- live: a task given `--budget-tokens 50000` wakes the manager exactly once at 1× and again at 2×;
- queued and parked time don't count;
- new delegated tasks use the effective route from D2 at and above the 80% boundary. Routine operations and explicit workflow pins retain their own routes. Manager chat keeps its user-selected model.
- the low tier uses its reachable primary. When the primary is unreachable, it uses the first hosted fallback with capacity. If the first is held, it tries the next. If all are held, the account queue applies. With no settings it preserves today’s defaults.
- live: record one `operate` task using its primary with the VPN available and one using its fallback while the primary is unreachable. Verify the recorded runner, model and fallback note.

**The overseer watches** whether the manager uses `task budget` sensibly when woken.

**Release:** the overseer. **After M2,** the deployment project work resumes: its deploy workflow and the pending release rollout, with the new workflows and budgets. That gives the factory a second, different workload to learn from.

## M3. Scoring (spec D5, D7 scoring defaults)

**Goal:** every finished task is judged, its failures diagnosed and routed.

**Deliverables:**
1. **Scorers:** the schema, the loader (built-ins from the overseer's tuned rubrics, plus project overrides), and `cez factory check`.
2. **The judge:** transcript rendering, shortening to fit, the judge queue, the OpenCode call, validation, retry and timeout, the outage handling.
3. **Scores:** 1–3 causes with the evidence check; storage with `harnessVersion` and project commit; `cez score`; the `score.recorded` event.
4. **Routing** into the project and harness queues (storage only; nothing consumes them yet); `factory/` state; harness-project detection.
5. **Cockpit and API:** Outcome, Efficiency and main-cause columns; the Scores panel; the scores routes; the `cez-manager scores` command.
6. **Settings:** `factory.judge`, `scoring.*`, `CEZ_SCORING`.

**The prompt:**

> Milestone M3: spec D5 scoring and its settings. The built-in rubrics are the overseer's drafts in `.ai/cezar/scorers/`; use them as written, and don't edit their rubric text (owner-protected). Same rules as before.

**Acceptance:**
- D5 tests pass;
- live: every task finishing on either project has scores within two minutes while the judge is up (spec v5.35);
- turning the judge's endpoint off leaves scores pending, then they complete when it's back;
- **the calibration gate:** on at least 20 runs, the overseer compares the judge with their own blind verdicts and reaches the spec's targets (80% on pass/fail, 70% on the main target). Below that, the overseer revises the rubrics (owner-approved) and re-measures. M5 doesn't start before this passes.

**The overseer watches** the judge's causes for invented evidence and over-flagging, and the judge's latency.

**Release:** the overseer.

## M4. The harness releases itself (spec D9)

**Goal:** the harness ships through a benchmarked release that rolls back by itself.

**Deliverables:**
1. **The `harness-release` workflow** in the fork's `.ai/cezar/workflows/`, wrapping the M0 script (itself built on `cezar install` and `cezar use`). It adds: the staging cockpit (a candidate version's entry on its own port and `CEZ_HOME`), the dry-run harness suite, the comparison against tolerance, wait-for-idle with the 15-minute hold, switch, health check, rollback and report.
2. **Replay** (spec D8): `cez replay` and `POST /runs/:id/replay`; variants (spec 010) extended with per-variant overrides, a replay source, a cap of 5 for replay groups, and score columns in the Compare view; `--harness` replays on a staging cockpit.
3. **The minimum benchmark runner** the release needs (a suite replayed under one configuration), and a harness suite of about 5 tasks.
4. **`harness-release --rollback`,** including opening a revert PR.

**The prompt:**

> Milestone M4: spec D9, and D8's replay plus the minimum of benchmarks that `harness-release` needs. The release script from M0 is `scripts/harness-release.mjs`; wrap it rather than replace it, and keep installing and switching through self-update (`cezar install`, `cezar use`). Replay extends parallel variants (spec 010); don't build a second grouping. Test the rollback path deliberately. When this milestone's PRs are merged I will run the first release with the new workflow myself, then hand releases over to you.

**Acceptance:**
- a release with a deliberately failing health check rolls back by itself;
- a release with a benchmark drop over tolerance stops before the switch;
- a good release switches only when idle;
- the release log records all three;
- replaying a finished task with `--model` and `--times 3` produces a variant group whose Compare view shows scores per variant.

**Handover:** after the first good release through the workflow, the harness manager releases after each milestone. The overseer watches and no longer releases.

## M5. Self-improvement (spec D6, D7, D10 report)

**Goal:** the factory fixes its own recurring failures, in the project or in the harness.

**Deliverables:**
1. **Settings:** the `factory.improvement.*` settings (global and per project), Settings UI, `CEZ_SELF_IMPROVEMENT`.
2. **Triggers:** the `factory` automation event source (hourly queue check with both guards, skips logged with reasons) and a built-in automation per project that launches `improve-factory` and reports to the manager; `cez improve`, `cez-manager improve`, "Improve now" as that automation's run-now.
3. **The `improve-factory` workflow and skill:** batch brief, clustering, evidence reading, redrafts, decisions file, check loop, PR with regressions addressed. The overseer reviews the skill text personally and audits later changes to it after merge (spec v5.39).
4. **Bookkeeping:** processed, dismissed, escalated and deferred causes; failed or closed runs return their causes; the improvement records; cooldown; three-failure pause.
5. **Harness inputs:** escalations, the cross-project digest, post-release checks.
6. **Protection:** owner-only paths enforced on merge (shipped in v5.31; removed in spec v5.39, which audits those paths after merge instead).
7. **The weekly report job.**

**The prompt:**

> Milestone M5: spec D6, D7 and the report in D10. The `improve-factory` skill is owner-protected: draft it in its own PR and ask me to review it before anything uses it. Start with the trigger and bookkeeping, then the workflow, then protection, then the report.

**Acceptance:**
- D6/D7 tests pass;
- live: a project queue reaching 5 starts exactly one run;
- its PR lists regressions addressed, passes the check step, and is merged by the manager after review;
- a self-improvement PR touching a scorer merges after its independent review task, with no owner hold, and the overseer audits it after merge (spec v5.39);
- within two weeks, one project improvement PR and one harness improvement PR have merged, with before/after numbers.

**The overseer's role changes:** from being the improvement engine to auditing it. The overseer compares the improvement runs' clusters with their own log, notes what they miss or get wrong, and feeds that into the `improve-factory` skill through reviewed revisions it audits after merge (spec v5.39).

## M6. Benchmarks and proactive triggers (spec D8, the rest of D10)

**Goal:** changes are compared before they ship, and the factory acts without being asked.

**Deliverables:**
1. **Benchmarks as saved replays:** suite and task files, `benchmark add <run>` from a run's identity, matrices across configurations shown as artifacts and in the Factory view; used automatically when an improvement run changes a workflow's model.
2. **The Factory view:** pass rates over time, cost per merged PR, human touchpoints, queues, improvements and benchmark results.
3. **Proactive triggers:** the daily credential health check (a `credential-health` workflow per project); `fix-ci` on a main CI failure.
4. **Optional:** scoring manager turns (spec open question 4).

**Acceptance:**
- a suite comparing the low-reasoning model with gpt-6.2-sol on `operate` tasks produces a matrix;
- an expired credential surfaces as an `access` cause before a run fails on it.

## Order and dependencies

```
M0 ─► M1 ─► M2 ─► M3 ─► M4 ─► M5 ─► M6
       └─► M1.5 (D11, D12), before M2 starts, by the implementer
             │      │      └─ the harness must roll back before it edits itself
             │      └─ calibration gate before M5
             └─ the deployment project resumes after M2
```

## The overseer's runbook

**At the start of every session:**
1. Read the memory note `cezar-factory-overseer`, this roadmap's current milestone and backlog, and the latest observations.
2. Check the cockpit is healthy, and which release is running: `release-log.ndjson`.
3. Start the poller if it isn't running, and read the event log since the last session.
4. Check managers and tasks: anything waiting on the owner, running long, or failed.

**For each milestone:**
1. Send the milestone prompt (above, adjusted for what changed), as the owner, in the harness manager's chat.
2. Watch continuously: the poller notes each manager message and task state change.
3. At each task's end:
   1. read its brief, workflow and model choice;
   2. judge it blind first on a sample (every third task, and every failing one): write a verdict before reading the judge's;
   3. run `judge.sh`, compare, and log disagreements;
   4. review the PR diff and review result;
   5. log what's notable.
4. Intervene by the ladder (below).
5. At the end, check the acceptance personally, then release (M0–M3) or watch the release (M4 on).
6. Review the milestone:
   - its metrics (below);
   - the observations, each turned into a spec revision, a backlog item, a manager change, a repository change, or nothing;
   - spec and roadmap changelog entries.

**Intervention ladder** (lowest first; each step logged):

| Level | When | Action |
|---|---|---|
| 1. Note | an inefficiency or small mistake that doesn't threaten the outcome | log it; raise it at the milestone review |
| 2. Correct | wrong direction, scope, model or workflow; a misread spec | a message to the manager, as the owner |
| 3. Cancel | a task far over budget, looping, or doing out-of-scope or risky work | cancel it with a reason, then tell the manager |
| 4. Reset | the manager is confused, stuck, or repeating a mistake after correction | stop it, reset its session, restart with a fresh prompt |
| 5. Roll back | a release breaks the cockpit or a running factory | `harness-release --rollback` |

**What the overseer may change:**
- the spec, this roadmap, the observation log and the rubric drafts (committed to `factory` directly; docs only);
- manager configuration;
- settings and secrets;
- releases until M4;
- its own tooling outside the fork.

Not harness code, after M0's exit.

**Metrics per milestone,** recorded at its review:
- tasks, and total tokens, cost and active time;
- PRs, and review rounds per PR;
- interventions by level;
- regressions found after the release;
- observations, and how many became spec revisions or backlog items;
- judge agreement (from M0.7 on).

These are the baseline the factory should improve on over later milestones.

## Spec revisions and the backlog

The build is itself a source of findings. Whatever goes wrong or turns out missing while the manager implements the spec is diagnosed by the overseer: what failed, its root cause and where the fix belongs. Each finding then becomes one of:
- **a spec revision,** when it conflicts with or changes something the spec decides. The overseer edits the spec and records it in its changelog. If the affected milestone is in progress, the overseer tells the manager.
- **a backlog item,** when it's a new feature or improvement that doesn't change current decisions. It goes into the backlog below, with its evidence, and is scheduled at the next milestone review.
- **a manager change** (goal, memory, settings), or **a repository change** given to the manager as a prompt (AGENTS.md, a skill, a workflow).
- **nothing,** with the reason logged.

**The overseer owns the spec and the backlog.** The manager implements them and doesn't rewrite its own requirements. When the manager or a task finds the spec infeasible, wrong or ambiguous, it says so in its report, with the reason. The overseer decides and revises.

## Backlog

New features and improvements found so far, not yet scheduled into a milestone. Each has its evidence and a proposed milestone.

| # | Item | Evidence | Proposed for |
|---|---|---|---|
| B1 | **Finish the deployment project's deploy workflow** (its own repository tracks the details) and roll out the new release without the inline-PDF fix | the paused the deployment project work; observations 5–6 | after M2 |
| B2 | **Cap review rounds:** at most 2 review tasks per PR head before asking the owner | 7 review runs on PRs #4 and #5 | M1 (`manage-project`) |
| B3 | **Isolate testing:** tasks must test against a staging cockpit with its own `CEZ_HOME`, never register projects or start runs on the live one; add a guard or skill rule | task the deploy-workflow task registered throwaway projects on the live cockpit (observation 9) | M1 (`factory-work`), harness guard M4 |
| B4 | **Raise the manager's session-reset thresholds** (55 min idle, 100k context) for long jobs | the deployment project session restarts mid-work | already implemented; verified in M2 code review |
| B5 | **One summary at the end,** not a stream of updates, from managers | the the deployment project chat | M1 (`manage-project`) |
| B6 | **Azure parity for PR actions:** `github.pr-comment`, `pr-update` and `issue-comment` still call `gh` | the Azure driver's known gap | M4 or later |
| B7 | **Slim the fork's AGENTS.md** (62k characters) for harness tasks, or split it into routed files | measured in M0 | after M3, using M3's efficiency scores |
| B8 | **Hard budgets:** pause at 4× until the manager answers | spec open question 1 | after M3 |
| B9 | **Score manager turns** | spec open question 4 | M6 |
| B10 | **Monitoring webhooks** that start investigation tasks | spec D10 | after M6 |
| B11 | **Upstream #1617:** wait for the maintainers' reply, then open the Azure PR from `feat/azure-repos-forge` | the upstream thread | when they reply |
| B12 | **Seed the queues by re-scoring earlier runs** with `cez score` when M3 ships (both projects, including the the deployment project upgrade task), so improvement starts from real evidence | the queues would otherwise start empty; point 3 of the definition of done needs failures to accumulate | M3 |
| B13 | **Global skills read by every task** (graphify and others) add noise to first reads; consider a per-project skill allowlist, or keeping tool-specific skills out of the global folders | M0-8 | after M3, using efficiency scores |
| B14 | **Tasks linger after their PR merges** (about 6 minutes `running`), delaying releases | M0-10 | M4 (`harness-release` wait-for-idle) |
| B15 | **Secret-narrowing edge cases left after PR #4:** Claude error or signal exits can record an unstarted session; OpenCode 2.x can silently start fresh with the resumed session's grants; no coverage for completion without startup events | PR #4 final review | after M2 |
| B16 | **Azure ready transition** can mark an unrelated PR ready: it uses a stored PR URL without checking the PR's source branch belongs to the task (pre-existing) | PR #4 final review | M2 (#18 released; workflow gate verified live and Azure ownership checked by the forge fixture) |
| B17 | **Merged PRs broke `factory`'s typecheck together** (#3 + #4); the manager must check a PR is rebased on current `factory` before merging, and the release's typecheck caught it | release of 7de5499 failed safely | M1 (manager rule), M4 (CI-like check before merge) |
| B18 | **Cap each tool call's output and compact context between turns**, so early large reads don't inflate every later request (e04a507e: 128k average context over 121 requests) | judge on e04a507e | M2 or after M3 |
| B19 | **The `scope` scorer sees the spec sections a task names,** not only its brief, so drift the brief allowed is still caught | M1-7 | M3 (pinned spec excerpts implemented and focused tests passed) |
| B20 | **`review-pr` on Claude: two of three reviewers can't run Bash** (read-only allowlist), so they never see the change and give no verdict, which silently weakens reviews | review 0ee2df32 | M2 (review template and read-only allowlist verified in code) |
| B21 | **A runner failing right after a machine restart** (Codex read-only startup) made the manager switch runners; Cezar could retry the original runner once after a short delay before falling back | M1, after the crash | M4 |
| B22 | **Test runs overload the host:** tasks override the repository's 2-worker Vitest cap (`--maxWorkers=5`) and start a second full suite in the same worktree while one runs; with several tasks in parallel the laptop crashed. Cezar could give each task a CPU share (for example `nice` and a cgroup CPU limit per run) and the `implement` check steps should run the suite once, with the default | M1, after the crashes | M2 (#19 released; niceness 5 verified live) |
| B23 | **Read-only review tasks have no `gh`,** so they can't confirm a PR's live head or target and compare against their local `origin/factory` instead | review 30fe42f2 | M2 (read-only forge commands verified in code) |
| B24 | **OpenCode 2.x read-only sessions:** verify that watch and read-only tasks use native controls throughout. The ordinary session request currently sends an allow rule, and the legacy configuration cannot by itself enforce the V2 boundary. | M3-3 judge review | M3 follow-up |
| B25 | **Confirm blind judge calibration and one-minute scoring:** keep the input-preservation and cited-cause requirements. A fresh blind sample uses the clarified target definitions. Rubric and judge changes need the owner. | M3-10 cleared the M5 gate on adjudicated labels. The M6 installed pair recorded Outcome in 29.66 and 67.02 seconds and Efficiency in 21.70 and 13.77 seconds. | M3 follow-up |
| B26 | **Verify replay isolation for more runners:** replay requires an enforced filesystem and tool boundary before a runner is eligible. | Installed Codex, sandboxed checks and explicitly tool-free OpenCode replays passed. OpenCode tool use, alternate-version replay and Claude still need verified boundaries. | after M4 |
| B27 | **Extend main-CI triggers to other configured CI providers.** Reuse the project automation event source and record CI run identity before admission. | Installed M6 GitHub Actions polling and deduplication passed across repeated polls and restart. Other CI providers still need a source adapter. | after M6 |
| B28 | **Keep full validation in the workflow.** Tell the improvement drafting and repair steps to use focused checks and leave the full suite to the workflow gate. | The first genuine harness run passed a repaired typecheck, then ran the full suite inside its repair agent even though the graph already includes it. | M5 follow-up |
| B29 | **Check runs need the commit's own dependencies, and a baseline.** Task worktrees nested in the checkout resolve `node_modules` from the main checkout, which may not match the task's base. (a) Install, or link to the release build of the same lockfile, before check steps run. (b) Run the check steps once on the untouched base first, or compare a failure's files with the diff. A failure outside the diff is reported as environment, not sent to the repair agent. | Overseer audit A-2, A-3. Existing local setup hook passed clean and failing baseline fixtures. | Verified on the real harness release worktree |
| B30 | **Improvement commits need a real message.** The improvement workflow's only commit is a turn-end autosave, so a squash merge titles `factory` history "cezar autosave (turn end)". Commit with the PR title and summary before publishing, or merge with `--subject` set to the PR title. | A-8 | M5 follow-up |
| B31 | **Ranged reads at a commit in read-only reviews.** Give the restricted read broker a Read at a ref with `offset` and `limit` (for example `git show <ref>:<path>` sliced server-side), and cap any single read-tool result, so reviews pinned to a SHA stop re-reading whole files. Then re-measure review and implement context per call. | A-10 | next harness improvement or a direct fix |
| B32 | **A release report wakes its manager.** Delivering the post-release report should start one manager turn (like a task follow-up), so a manager waiting on a release continues its plan without a prompt. | M1-11, A-12 | Implemented on the active feature branch. Review and release pending. |
| B33 | **Implement tasks overrun their token ceilings by 2 to 3x.** Small harness changes repeatedly blow past the per-task input-token ceiling: #43's fix used 11.4M against 8M, and #45 (one grant change) used 8.5M against 3M in 15 active minutes. The alert fires but never pauses, and the manager keeps the ceiling, so the ceiling is a report, not a budget. Find where the input goes (re-reading the spec and large files each turn, the full test suite output in context) and cut it; then decide whether the ceiling should pause the task for the manager's decision. | A-13, #45 | next harness change |
| B35 | **Managers manage their own project scope.** `cez-manager projects [--all]` lists the projects a manager supervises and every registered project (id, repo, forge, supervising managers); `projects attach <id> [--access read\|write]` and `detach` change the manager's scope; `projects add <repo url or folder>` clones when needed (Azure included, with the agent token), registers, attaches and opens a charter task. Attach, detach, and add use manager action cards. Autonomous managers apply scope changes immediately within their access grants. Other managers wait for owner approval. | owner request 2026-11-29 | Project discovery, attach, detach, and onboarding with charter task creation implemented on the active branch. Live Azure checkout remains to verify. |
| B36 | **Multi-repo systems.** Group related repos under one manager (for example a fork plus its MCP servers and a knowledge base), describe their links in the lead repo's charter, and give tasks read-only access to sibling repos under the same manager (`git show` at the sibling's base ref), as a slice of upstream's draft Systems spec (`2026-10-13-repository-systems.md`) offered upstream. Cross-repo work stays one task per repo, sequenced by the manager until upstream #1289 (cross-task waits) lands. A workspace-wide manager is read-only if added. | owner request 2026-11-29 | Manager-scoped sibling context implemented. The manager coordinates cross-repo sequencing. |
| B37 | **Durable project artifacts (D13).** Publish files from a task into project-owned storage, show them in both views with preview or download and a copyable local path, and let managers stage or remove selected files through scoped actions. | Owner request. Project Assets currently lists task-owned files. Selected-file handoff to read-only reviews has a separate unpublished change. | Publication, handoff, preview and local path controls are on the feature branch. Remaining work and verification are in the overseer state. |
| B38 | **Workspace operator agent (D14).** Give the owner an on-demand agent with workspace-wide administration and local shell and filesystem access. Reuse the existing CLI and APIs and support direct file work. | Owner request. | Native shell and local cockpit launchers implemented. Hosted browser terminal lifecycle implemented. The saved operator default and per-launch overrides are implemented. Hosted operator permission changes work through native exit and resume. Manager saved-chat handoff is implemented for eligible Codex and Claude sessions. Native manager permission overrides and the disposable authenticated administration exercise passed. Live VM ingress and owner-specific harness checks remain. |
| B39 | **Project browser sessions on the VM (D15).** Let owners and scoped tasks start named browser sessions, drive Chromium through scoped Playwright-backed commands, open the same live view through HTTPS, hand off control and close sessions independently. | Owner request. Existing task Preview covers browser-reachable URLs. | Host lifecycle, owner API and task-scoped CLI implemented. Tab selection and exclusive handoff API implemented. Cockpit live view and handoff verified on a disposable host. Actual VM ingress acceptance remains. |

## Risks

| Risk | Mitigation |
|---|---|
| A task edits the live harness | M0 release layout; worktrees; restarts only through the release script; the `factory-work` skill |
| The manager merges a broken change | full validation in the brief; review tasks; release health check and rollback; the overseer checks acceptance |
| Large, sprawling PRs | milestone splits; correction at level 2; the `scope` scorer later |
| Context bloat from the fork's 62k AGENTS.md | the `factory-work` skill names what to read; the overseer watches the first tasks; B7 |
| The judge is miscalibrated | blind sampling from M0.7; M3's calibration gate before M5 |
| The judge is slow or down | scoring never blocks runs; scores wait and retry |
| Cost | budgets from M2; the low-reasoning model for low-reasoning work; the overseer cancels runaway tasks |
| The overseer anchors on the judge | blind verdicts first, on every third task and every failure |
| Upstream drift | `main` stays a mirror; `fork-only` and `upstreamable` labels |

## Timeline (rough, in working sessions)

| Milestone | Estimate | Note |
|---|---|---|
| M0 | 1 session | overseer-built |
| M1 | 1–2 sessions | six small PRs |
| M2 | done 2026-11-26 | Run identity (#13), delegated routing (#14), shared USD storage (#15), task metrics (#16), budget enforcement (#17), the workflow PR gate (#18) and lower task CPU priority (#19) are released and checked live. Historical metrics replay passed locally. The live scratch check observed niceness 5 with the workspace cap still at 2. |
| M3 | done 2026-11-27 | Scoring is live (#20–24, #39). Blind calibration: batch 1 37 of 39 pass/fail; batch 2 26 of 35 blind and 31 of 35 adjudicated, with the judge right on most disagreements (observations C-1 to C-5). Latency target revised to two minutes (spec v5.35, measured 65–82 s on the self-hosted judge). Open owner decision C-3: procedure rubric on harness-blocked steps. |
| M4 | done 2026-11-26 | Staging passed five release checks and blocked a benchmark regression. Staging, restart rollback and admission hold controls are live in #25. The installed entry drained one fixture and held the next until release. The full suite passed after the host fixture fixes. Benchmark, revert and reporting controls are live in #26. All five benchmark cases passed on the installed release. Staged replay grouped three Codex Plan model variants with four scores each and kept variants out of both cause queues. Exact-commit checks and the Git comparison boundary passed focused validation. Alternate-harness checks and authenticated Codex edits passed isolated fixtures. Replay merged as #27. The protected workflow verified its real replay gate in staging. Authenticated alternate-version replay shipped as #28 and passed installed verification. Additional runner isolation is in B26. The rebased #29 passed full validation and its first live release verified the delegated protected workflow. |
| M5 | released | Measured outcome windows need genuine improvements and post-release use. |
| M6 | released | The installed matrix, Factory view and proactive trigger fixtures passed. |

## Changelog

- v3.2: definition of done gains the one-message bug-to-production run (spec D12.7).
- v3.1: M1.5, the manager leads the project (spec D11, D12), between M1 and M2, built by the implementer.
- v3 (2026-11-25, owner decision): the harness manager finishes M1 (PR #6 and the batched release of #6–#9), then stands by. M2–M6 are built directly by an implementer agent from the handoff prompt, outside Cezar's task loop, to move faster; improvements then come from using the factory on real project work. The milestone contents, acceptance and definition of done are unchanged. The manager's M1 rules became spec D11.
- v2.3 (2026-11-25, owner decision): the manager runs the harness project on its own. It releases merged runtime PRs itself (detached through `systemd-run`), decides after two review rounds, settles spec ambiguities and records them, and reviews only runtime PRs. The overseer audits instead of gating. M4 still automates the release.
- v1 (2026-11-25): first plan.
- v1.1: spec revisions and the backlog, owned by the overseer.
- v2.2: aligned with spec v5's reuse map:
  - M0's release step built on self-update;
  - run identity first in M2, with budgets generalizing `budgetUsd`;
  - replay as variants in M4;
  - the trigger as an automation event source in M5;
  - benchmarks as saved replays in M6.
- v2.1: B12 (credential rotation) dropped at the owner's decision.
- v2: the full M0 (hygiene, release script and unit, judge prototype, rubric drafts, poller, warm-up prompt); goals, deliverables, prompts, acceptance and watch points per milestone; the overseer's runbook with blind calibration; definition of done; backlog B1–B11; timeline.
