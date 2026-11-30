# Overseer state

The overseer's resume point for the self-improving factory build. Updated and pushed at every milestone step and every overseer decision, so the work survives a crashed machine or a new session. Read this first, then the roadmap's Progress table and the observation log.

Last updated: 2026-11-30 05:54 UTC.

## Resume here: on-demand factory and project artifacts

- Base: fork `factory` at `00de9a5ce` (#51). The released factory still scores tasks and collects causes. Scheduled improvement is disabled across registered projects. Manual improvement remains available. The project-side acceptance still needs measured results after the first project improvement merged, and the deployment project still needs its one-message bug trial.
- Owner deferred the two original factory live acceptance checks. Continue implementation independently of those trials.
- B32 is implemented on the active feature branch. A release report queues an ordinary harness-manager follow-up once per report ID, subject to the manager’s activity and follow-up settings. Typecheck, all 350 manager engine tests, 54 unit tests, build and 35 package tests passed. The older full suite was still running and its startup-port failure passed when rerun alone. Review and release are pending.
- B35 is implemented on the active branch. Managers can list, attach, detach and onboard projects. `projects add <URL or folder>` uses the existing approval card and registry, accepts GitHub and Azure Repos URLs or an existing folder, attaches with write access and starts a missing charter task. If task admission fails, the project remains registered and attached and the card gives a folder path for retry. Read-only upgrades require owner approval. Azure uses the workspace agent-audience PAT or existing host Azure auth. The credential-free checkout URL and host-scoped header passed fixture tests. Typecheck, focused manager and checkout checks, 1,272 affected tests, build, 35 package tests and an isolated built-cockpit CLI approval-to-charter smoke passed. Live Azure checkout with a real credential remains unverified.
- B36 is implemented on the active branch. Explicit manager groups give their tasks a bounded sibling context with pinned, locally available base commits and read-only Git commands. A new session or Continue recalculates scope. Runner shell restrictions still apply, and a manager can supply a committed file when needed. The lead charter records relationships and contract paths, and managers sequence separate tasks per repository. The HTTP-to-runner regression failed on the prior head and passed with this change, including scope refresh after detach. Typecheck, 856 affected tests, build and 35 package tests passed. Next implement B38/D14 workspace operator, then B39/D15 VM browser sessions.
- D13 and B37 are on `feat/project-artifact-lifecycle`, based on `factory`. The first runtime checkpoint incorporates the earlier selected-file handoff for PR reviews. Its unpublished investigation records stayed local.
- Runtime checkpoint: project copies live in `<dataDir>/published-artifacts/<id>/files/`. An agent publishes a requested file with `.publish.json` in its output directory. The owner can also publish afterward in task Assets. Both Assets views show published files with their local path, open/download controls and local folder reveal. Removal keeps a tombstone for the producing task. Manual tasks and managers can select a published file for staging, and the manager can request removal through an owner approval card.
- Validation: typecheck, the focused artifact and manager suites, 54 unit tests, build and 35 package tests passed. An isolated built cockpit verified publish, fetch after source removal, deletion and the source-task tombstone. An earlier full-suite run overlapped edits and reported failures, including two changed artifact suites that passed in focused runs. Re-run the full suite on a fixed head before merging. No deployment or live configuration changes were made.
- Preview and path checkpoint: the same branch adds explicit supporting files for HTML bundles, Markdown and image previews, native PDF open and MP4 playback, source-task links, and path and reveal controls for unpublished task outputs. Project handoff preserves the extension for supported binary files without putting another copy in the shared attachment library. The route inventory now covers the new HTTP surface. Typecheck, focused artifact and UI checks, route parity, 54 unit tests, build and 35 package tests passed for this checkpoint.
- D13 gate follow-up: the full suite at runtime commit `78e4e1d22` had 19,619 passes, 11 skips and seven failures. The cockpit design guard exposed native artifact pickers. The revised pickers use the shared Select component, and the run artifact route now matches the backward-compatible optional path schema. Typecheck, 157 picker and design-guard tests, 54 unit tests, build, and 35 package tests passed. The route-parity timeout passed on focused rerun. Five terminal discovery and agent-profile timeouts recurred under the inherited host PATH. All 126 tests in the three affected suites passed with a Linux-only PATH. An exact runtime-head full run was started with the Linux-only PATH.
- Browser acceptance: an isolated built cockpit with a stub backend passed task UI publication, the absolute project path, Markdown preview, project UI deletion and the removal marker on the source task. An authenticated Codex task in a disposable cockpit wrote a synthetic Markdown file, published it on request, and left the checkout clean outside Cezar state. The remaining D13 gates are the fixed-head full-suite result, review, merge and release. Managers can continue a task to identify an artifact and then request removal through the existing approval card.
- Hosted download checkpoint: Project Assets streams explicit browser downloads with the original basename. In an isolated hosted-mode cockpit, Chromium downloaded an HTML report with its filename and intact bytes. Typecheck, focused artifact tests, unit, build and package checks passed. Actual VM ingress remains untested. The older full-suite check was started before this follow-up. Its startup-port and four UI failures all passed on focused reruns.
- Spec v5.49 retains D14 and backlog B38 for an owner-initiated workspace operator, including harness setup, direct repo edits, and proposed native terminal handoff and permission controls. Implementation and acceptance are pending.
- D3 now documents the existing task skill catalog and multi-skill provisioning. The agreed graphify convention is one Git-ignored canonical graph per registered checkout, with permitted reads or staged copies for isolated tasks. D14 includes applying and verifying global or project-specific skill and MCP setup prompts.
- D15 and B39 specify authenticated HTTPS cockpit access, direct VM app ports when reachable, and project-scoped VM browser sessions. D15 uses Playwright-backed project-scoped CLI controls and one active controller for the same live tab. Check reuse of the existing browser adapter first. Browser-session implementation and VM acceptance are pending.
- D15 records the VM development baseline, including Azure CLI with the Azure DevOps extension under the Cezar service account. Verify Azure CLI access and built-in PR publishing separately during VM setup.
- The four- and six-worker benchmark runs each failed ten tests. Keep the default worker setting until the benchmark is clean. Four release-fixture failures in each run reflect the inherited worker environment.

The entries below are historical checkpoints. Use this resume section and the current roadmap when their status differs.

## Where the build stands

- **Milestones.** M0, M1, M1.5, M2, M4 and M6 are complete. M3 and M5 have real-use acceptance open. Two managers on distinct registered projects worked concurrently and each delegated one read-only charter task with 120,000 tokens and three active minutes. The first exercise confirmed overlapping manager turns. One delegated task could not use Git under the read-only grants. The repeat used the Read tool and overlapped both manager turns and both task runs. Each task returned all six headings from its charter and finished without publication. The harness manager is inactive.
- **Live harness.** `0.21.0+release-c945db2` is installed and healthy. It carries the public improvement guard and scoring status. The prior `f1c8724` rollout verified the M6 benchmark and proactive triggers, and `a0766b2` shipped guarded self-improvement. The prior `64a902a` release verified the protected workflow. The prior weekly report release `0.21.0+release-b1a95c4` (#35) also passed its live checks. A due weekly job in an isolated cockpit booted from that installed entry posted one HTML report with artifact security headers and a measured metrics sidecar. #34 shipped policy settings in `0.21.0+release-51419e6`. The live health and configuration reads passed. An isolated cockpit started from that installed entry saved and cleared both workspace and project improvement settings, preserved the judge and unrelated keys, and saved distinct overrides through the browser forms. Installed release #28 verified alternate replay. An authenticated installed-entry fixture replayed a pinned Codex task against the previous installed release. It kept the original project commit and model, read the original marker, and returned its usage measurements. An isolated cockpit booted from installed #27 ran `cez replay --model … --times 3`. Compare showed all four scores on each variant, repeat averages and no adoption action. Replay scores stayed out of both cause queues.
- **Delegated routing.** The merge-writer applied `highReasoning`, `switchAbove: 0.8` and the ordered fallback list. Two installed `operate` fixtures verified the configured primary over the VPN and the first hosted fallback with an unreachable probe. The second recorded its effective runner, model and fallback note. The real probe was restored. M2 also verified run identity, historical metrics, budget alerts, the workflow PR gate, niceness 5 and the workspace cap of 2.
- **Scoring.** #20–24 released the catalog, stateless judge, storage, `cez score`, cause routing and UI. Installed fixtures verified pending and recorded events, score summaries and reconstruction of both cause queues. The outage fixture recovered all four scores after 304 seconds. The configured judge needed 65 seconds and 82.2 seconds to record all four scores on two installed fixtures. The overseer subsequently cleared the M5 gate on adjudicated labels. A fresh blind result and the one-minute acceptance are open. The installed M6 release prioritizes first-minute Outcome and Efficiency jobs with one serial worker. In the installed paired fixtures, both verdicts matched expectations. Outcome took 29.66 and 67.02 seconds. Efficiency took 21.70 and 13.77 seconds.
- **Release controls.** #25–26 are live. Isolated fixtures from the installed entries verified draining before admission, expiry, resuming queued work, exact rollback selection, and all five benchmark cases. A failed restart or post-switch check rolled back in fixtures. A benchmark drop stopped before activation. Reporting and the exact-release revert PR passed with test sinks.
- **Protected release workflow.** #29 merged after independent review as `64a902a`. The committed workflow ran on the live harness. Five staging cases passed at 100%, the real authenticated replay passed, the hold reached idle before the switch, post-switch smoke and health passed, and the release report was delivered. The live catalog lists `harness-release` from the registered clean factory checkout.
- **M5 released.** Protected #33 merged with #36 as `2b6c817` after independent review. #37 merged the hourly source, commands, outcome comparisons and manager approval controls. The combined rebase passed 1,415 focused and 18,675 full-suite tests, unit, build and package checks. The live cockpit released `a0766b2` through the named workflow after all five smoke cases and authenticated replay passed. Three registered projects expose enabled hourly automations. An isolated cockpit booted from that installed entry auto-claimed five causes, checked the patch, recorded one simulated PR and refused another start. At 23:22 UTC the genuine hourly harness check admitted one improvement run and claimed 17 causes. The first patch passed factory validation and the repair corrected a typecheck failure. Independent review then found private run references in an unpublished commit. The overseer cancelled the run before publication. No remote branch or PR existed, and all 17 causes returned to the queue. The harness improvement automation was paused during the guard rollout. #40 merged after independent review as `c945db2`. The exact branch passed typecheck, 1,206 focused tests, 18,688 full-suite tests, unit, build and package checks. Both compiled guard fixtures passed. The named release passed staging, admission hold and post-switch smoke. Installed fixtures stopped the private history, returned its five synthetic causes and allowed one clean simulated PR. The harness hourly source is enabled and its next check is due 2026-11-27 01:30 UTC. Real merged improvements and before/after windows remain pending genuine use.
- **M6 released.** #38 shipped saved benchmark suites, the Factory view, candidate model gates and proactive automation in `f1c8724`. The final full suite passed 18,684 tests, with unit, build and package checks. The installed cockpit recorded three passing Outcome scores on each configured route and an artifact. The browser rendered both comparison rows and loaded the artifact. Installed fixtures verified credential access failure and main CI deduplication. Tool-using OpenCode replays and other CI providers remain backlog items.
- **Score-status follow-up.** #39 merged after independent review as `8180201`. The regression failed before the fix, and the exact head passed typecheck, 545 focused tests, 18,685 full-suite tests, unit, build and package checks. The compiled candidate displayed both counts through the real Factory API in a browser. The installed `c945db2` build confirmed both counts in its browser.
- **Remaining acceptance.** M3 needs fresh blind agreement on representative real runs and consistently timely core scores. The paired installed check exceeded the one-minute target once. M5 needs genuine project and harness improvement PRs merged autonomously and enough following scored use to compare their failure rates over the specified windows. The deployment and owner-to-manager bug trials remain open under the owner’s production scope and the harness manager pause. Keep B25–B28 in the backlog. B29’s worktree setup passed on the real harness.

## Standing instructions for when the harness manager resumes

These instructions apply when the owner restarts the harness manager. It remains inactive.

- **Every task:** `--skill factory-work`, targets `factory`, follows the spec's reuse map.
- **Reviews:** only runtime PRs (`packages/`, `scripts/`, build and test config) get a Codex review. Docs, skills, specs and `.ai/factory-overseer/` merge after the manager's own diff check.
- **Review rounds:** after two rounds the manager decides by the M1 merge rule (correctness, data loss, value leaks and security block; edge cases become follow-ups) and reports the decision.
- **Spec ambiguities:** the manager decides, records them under "Spec decisions" in the PR and as a line in the observation log; the overseer reviews afterwards.
- **Releases:** the manager releases merged runtime PRs itself, batched, with `harness-release.mjs` detached through `systemd-run --user` (a restart kills the cockpit's own process tree), starts nothing while it runs, and checks the journal and release log after waking. A rollback means fix forward or revert.
- **Before merging:** the PR head must include current `factory`. Commits that only touch documentation or agent guidance (`.ai/specs/`, `.ai/skills/`, `.ai/factory-overseer/`, `*.md` outside `packages/`) don't force a rebase or revalidation.
- **Pushes:** a task's force-with-lease push to its own `cez/*` branch is fine. Never `factory` or `main`.
- **Test resources (M1-8):** never override Vitest's worker cap, at most one full `npm test` per task at a time, rerun timing failures alone before reporting them.

## Machine state the overseer depends on

- **Services** (user systemd): `cezar` (runs `~/.cezar/bin/cezar`, the released harness), `factory-poller`, `model-relay`.
- **Config:** `~/.config/factory-overseer.json` (local, never committed).
- **Workspace `maxParallel` is 2** (back from 4 after the host overloaded). Raise it only once B22 limits a task's CPU.
- **WSL is capped at 8 cores and 24 GB** (`.wslconfig`, applies after `wsl --shutdown`; backup `.wslconfig.bak-before-cap`).
- **Tooling and restore steps:** `.ai/factory-overseer/README.md`.
- **The judge prototype needs the VPN:** the judge endpoint only resolves on the internal network.

## Open overseer items

- **Owner decision (2026-11-27 05:10 UTC): remove the owner-protected merge gate.** The manager merges every PR under the D11 rules, including scorers, the judge settings, `improve-factory` and `harness-release`. The spec's "always the owner" list and the "nobody grades their own grader" principle are revised to match (v5.36). The overseer's post-merge audit of any change to those paths stays as the check against the loop loosening its own grading.

- **Owner decision (2026-11-27 05:00 UTC): the overseer has full authority, and the owner approves nothing by hand.** The overseer reviews and merges every PR itself, including owner-protected paths, which the #32 gate holds for the owner. It decides the owner decisions it recommended:
  - approved: read-only `git show` in `plan`, `az repos pr show` for Azure reviews, post-release verification in `harness-release`, and the procedure-rubric clarification;
  - declined: checks inside read-only reviews.

  The harness manager does the implementation through tasks; the overseer audits and merges protected changes after review. Still excluded: production deploys of other projects, force-pushing `factory` or `main`, history rewrites, and printing secret values. System settings are the overseer's when they serve the factory, such as `gh` on the cockpit service's PATH.

- **Harness manager reactivated (2026-11-27 04:05 UTC, overseer, under the owner's "continue and finish on its own"):** the pause existed only to avoid colliding with the outside implementer, which has finished. Its first work is the harness bug-to-production test (definition of done item 5, harness variant): one owner-style message reporting B30 (improvement PR squash merges titled "cezar autosave (turn end)"). It's carried to a merged fix, a release through `harness-release`, and verification. D11 rules and D7's owner-only list apply. Production deploys of other projects remain off-limits.

- **Where the program stands (2026-11-27 03:50 UTC):** M0, M1, M1.5, M2, M3, M4 and M6 are done; M5 is released and waiting on real use. Definition of done:
  1. Every milestone's acceptance holds: yes, except M5's real-use items.
  2. The deployment project's one-message bug-to-production run: not run. Production deploys of other projects aren't delegated.
  3. Improvement PRs merged with measured drops: one harness improvement (#41) merged and released. Its before/after numbers come after 10 scored runs on `51781d3`. No project improvement yet.
  4. The harness ships its own releases with a demonstrated automatic rollback: shipped through the protected workflow; rollback proven in fixtures, not live.
  5. Calibration of at least 80% pass/fail: yes, adjudicated (C-5).

  **Owner decisions pending**, with the overseer's recommendations:
  - read-only `git show` in `plan`: yes;
  - `gh` on the service PATH: yes; checks inside read-only reviews: no;
  - `az repos pr show` in the Azure review grant: yes;
  - a post-release verification step in `harness-release`: yes;
  - the procedure rubric on harness-blocked steps (C-3): clarify it;
  - the history cleanup;
  - `wsl --shutdown`.

- **Blind calibration batch 2 (C-1 to C-5):** 26 of 35 blind (74%), 31 of 35 adjudicated (89%). The judge caught two real failures the overseer missed: the charter checks blocked by a missing Bash grant, the same `plan` permission gap escalated in A-5. The judge is reliable on pass/fail. Owner decision C-3: whether the procedure rubric should stop failing agents for steps the harness refused. M3 still has the one-minute latency open (B25).

- **Owner decisions escalated by the second harness improvement run (A-5):**
  1. allow read-only `git show <ref>:<path>` in the built-in `plan` workflow;
  2. let read-only review steps run typecheck and tests, or reach `gh` by absolute path;
  3. add `az repos pr show` to the Azure review grant;
  4. add a post-release verification step to the protected `harness-release` workflow.

  Also infra: `gh` lives in a user-local directory that isn't on the cockpit service's PATH.

  PR #41 (the read-broker mechanism fix) passed the overseer's audit and review. The overseer merged it under the owner's delegation, since the harness manager is inactive, and released it as `0.21.0+release-51781d3` (A-7). Its before/after numbers come after 10 scored runs on that release.

- **Overseer audit of the first improvement run (A-1 to A-3):** the run's typecheck failure was in a file the draft didn't touch. The likely cause is the task worktree resolving the main checkout's dependencies, not the draft. B29 reuses the existing local After worktree creation hook to run `npm ci` from the worktree lock and typecheck the untouched factory base before task startup. The disposable installed fixture verified fresh dependencies in the worktree and blocked a failing baseline before any task step. The revision-checked local project settings now carry the hook. The named release completed that setup in a real harness worktree. Its installed dependency matched the worktree lockfile, and the unchanged factory baseline passed before the workflow ran.

- **Owner decision (2026-11-26 20:50 UTC): the implementer finishes the roadmap on its own.** It may merge and release everything itself, including the owner-protected parts:
  - #29 and the first live `harness-release` run;
  - #33 and #36, the `improve-factory` skill and workflow;
  - the M5 trigger rollout and M6.

  Before each protected merge it still does its independent review and records the decision in the PR. It rebases #33 and #36 onto current `factory` first (#33 conflicts after #34 and #35), keeping the skill text unless the review finds a defect.

  For the two-manager test (M1.5) it uses the projects already registered, giving managers only bounded, non-deploying work.

  Still not delegated:
  - production deploys of other projects;
  - force-pushing `factory` or `main`, or rewriting history (the history purge stays the owner's);
  - changing system settings;
  - printing secret values.

- **Protected M5 review:** #36 merged into #33. #33 merged the protected skill and guarded workflow after the owner-delegated review. PR #37 followed with the trigger and commands. Their review decisions are in their PRs.
- **M5 acceptance in use:** the source, CLI, comparison, digest and approval branches shipped together in #37. The first genuine harness batch verified hourly admission and cancellation recovery. Its locally committed private references stopped publication. The installed check now refuses this case before the forge, and hourly admission is enabled. Follow genuine project and harness candidates through review, merge and matched post-release samples.
- **M6 review:** #38 is merged and installed. The tested automatic gate yields its parent slot, runs the exact candidate model and cancels leftover variants if it cannot finish. Installed scoring timing: Outcome took 29.66 and 67.02 seconds in the paired fixtures. Efficiency took 21.70 and 13.77 seconds. Both Outcome verdicts matched the expected pass/fail. The failing fixture exceeded the one-minute limit.

- **Calibration gate (overseer decision, 2026-11-26 10:40 UTC):** pass/fail agreement is 37 of 39 (95%, target 80%). The six main-target disagreements were adjudicated against D5/D6 target definitions (observation M3-10): the judge was clearly right on four, two were ambiguous, and the blind label was clearly right on none. So the gap was the blind labels' convention, not the judge. The main-target gate counts as met on adjudicated labels (spec v5.29 now defines the targets). This was post-hoc, not blind. **M5 may start.** Run a fresh blind batch with the clarified definitions after M5's first improvement runs to confirm it. The one-minute latency check (B25) stays open as M3 acceptance and does not gate M5. The adjudication file is in the local calibration folder.

- **Owner decision on commit identity (resolves the M3-6 merge blocker):** the owner chose `Michael Lei <michael.qi.lei05@gmail.com>` as this fork's commit identity on 2026-11-25 (set in this repository's `.git/config`). That address is the owner's own and is approved for authorship on this public fork, including GitHub's default squash-merge author. It is not an internal detail under the public-fork rule. Resume runtime merges and releases: merge #21 with GitHub's default author (or `--author-email michael.qi.lei05@gmail.com`), and use that identity for commits. The noreply address isn't required. Keep the history purge of older internal author lines as the owner's call.

- **Judge selected (2026-11-26 05:45 UTC, overseer applying spec D5):** `factory.judge` is set on this machine to the self-hosted model through OpenCode, the same route as `lowReasoning`, per D5's "a self-hosted model is the intended choice" and the M0 judge prototype the calibration so far used. Written through the config merge-writer; the other `factory` settings are unchanged. Live scoring and calibration can proceed.

- **Paused (2026-11-25 23:37 UTC, owner):** the `cezar` project's manager is deactivated while a separate implementer builds from the handoff. Reactivate the manager with `PATCH /api/v1/workspace/managers/<id> {"active": true}` only if the owner asks.

- **Handoff (roadmap v3.1):** the manager finishes M1 and stops. M1.5 (spec D11, D12) and M2–M6 go to an implementer agent started from `2026-11-25-self-improving-factory-handoff.md`.


- **M1 acceptance:** completed. New task and the configured low-reasoning alias were verified on the live cockpit.
- Calibration before this batch: 4 runs, 16 scorer comparisons. Pass/fail agreement is 14/16. The two disagreements: the overseer under-called efficiency once, and the judge can't see spec drift (backlog B19).
- **Public repository hygiene:** the fork holds nothing internal. No provider ids, hosts, paths, usernames, project names, job names or run data. Project-specific notes belong in that project's own repository; machine settings stay in `~/.config/factory-overseer.json`.
- **Git metadata:** the owner-approved identity matched the earlier squash author and the new #21 squash. Verified branch heads use public noreply or the approved author. Earlier internal author or committer lines remain part of the owner's pending history cleanup, including pushed intermediate heads that may still be reachable by commit id.
- **History purge, pending (owner decision, not for the implementer):** commits pushed before 2026-11-25 21:45 UTC on `factory`, `feat/manager-autonomy` and the PR branches still contain internal names in older spec text. Rewrite them once M1's PRs are merged and nothing is open: run `git filter-repo --replace-text` over all fork branches, force-push, then delete the stale branches.
