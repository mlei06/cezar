# Cezar manager execution plan

Cezar managers should carry an approved outcome from planning through verified completion while the owner is away. This release gives managers three durable capabilities. They can answer eligible task questions, manage a plan that survives session resets, and leave notes the owner can review on return. The default prompt and project skills tie those capabilities together.

## Progress and handoff

- [x] Establish the acceptance scenario and capture current behavior.
- [x] Deliver manager-attributed answers for live and recovered task questions.
- [x] Cover the crash window between answer acceptance and provider delivery.
- [x] Deliver project plans and persistent manager context.
- [x] Deliver project notes and return cards.
- [x] Update shared prompts and skill selection on dispatch and continuation on the feature branch.
- [x] Integrate the compact manager prompt, recovery summary, and watch payload on Node3.
- [x] Rehearse the managed release and rollback against the same records and artifact fixture.
- [x] Run the Open WebUI source-build rehearsal and document the results.
- [ ] Implement terminal-first manager attach and native question handling, and pass the follow-on acceptance checks.
- [ ] Add the manager skill trigger index and verify project skill authoring and reuse.
- [ ] Have the migrated Open WebUI manager bring production to the latest stable upstream release and verify the deployment and browser evidence.

Start from the branch that contains this plan. Read the repository’s `AGENTS.md` before editing. Treat checked items as completed integration history. Start new Cezar work in the [terminal-first follow-on](#follow-on--terminal-first-managers) and use the [skill authoring guidance](#skill-authoring-reminder) for the remaining skill work. The [Open WebUI pilot](#milestone-5--open-webui-pilot) tracks the separate production verification still pending at the last recorded checkpoint. Check the current deployment before acting. During implementation, update this checklist and add the current branch, exact commits, task IDs, test results, open decisions and next action. Each milestone can land independently if its acceptance checks pass. Milestones 1 and 2 can run in parallel if they coordinate the manager API and avoid overlapping edits. Milestone 3 can start against the agreed project-state interfaces. Shared prompt integration follows all three. Pilot skill authoring can run alongside the product work.

### Cross-review against the integration tip

| Area | Verified in source and existing tests | Remaining change |
| --- | --- | --- |
| Manager engine and handoff | The engine serializes managed chat, follow-ups, watches and jobs. Native handoff takes the same lease, uses the manager work directory and marks the saved chat for recovery on handback. | Add a terminal client to the existing message API and event stream. Preserve the separate native handoff and exercise the working directory and lease from a live cockpit. |
| Worker questions | Task routing checks project access, supervision and server-authored eligibility. The durable delivery receipt, attribution, and linked-card closure already exist. Workflow gates retain their own authority. Codex and OpenCode runners already translate native worker questions. | Bridge those live provider requests to the existing manager question cards. Expire a card if its provider request ends and keep permissions on their existing path. |
| Plans and recovery | The project records store already owns checklists and explicit completion. The engine emits bounded pointers on recovery and uses record and guidance digests on resumed turns. Native worker progress belongs to the task. | Verify recovery through the managed terminal and native handback. A terminal plan store or checklist synchronization would duplicate existing state. |
| Skills and blocker recovery | Quick Task, skill attachment on creation and continuation, project and shared skill discovery, operational self-service and scoped credential lookup are already present. | Put a short index at the start of the bundled playbook and verify steering in the fixture. Reuse current scopes, tool grants and recovery guidance. |

Implement managed attach first, native manager question delivery second, then run the shared terminal acceptance scenario across both providers. Check the production deployment record only after the Cezar acceptance passes. The earlier checklist records historical integration and rehearsal evidence. Current acceptance results belong below.

### Execution log

- Pushed checkpoints `b06a3b3`, `70e6531`, `59004a6`, `60c4266` and `427849d` to [cez/manager-execution](https://github.com/mlei06/cezar/tree/cez/manager-execution). The upstream GitHub repository refused writes. The fork accepted the feature branch.
- In the isolated cockpit, one live worker and one worker recovered after restart each recorded one manager-attributed answer. Replaying the closed request after another restart returned the original closure. The initial rehearsal identified the crash window before provider delivery. The integration checkpoint below added and retested a durable delivery receipt.
- The OpenCode worker using `davy/mistral-large-4` asked which viewport to start with. It resumed after the attributed answer, then accepted the browser skill on a fresh continuation and again on a live session. Its native external-directory permission request stayed owner-only and the simulated owner rejected it. Worker `ca35eb9f-618f-4fe6-a798-e58219863a90`.
- The fake deployment workflow blocked manager steering at its owner gate. It ran after the fixture owner approved, and the plan recovered the same task links and fake release receipt after restart. Explicit completion preserved plan `8fe113d4-6190-4147-9253-f3cacc59fa58` and created return note `414949dd-8a2b-4dca-94f3-46671fe866ad`. Fake deployment task `171dfc4e-2f70-4012-85fd-e1c9d28eaae7`.
- Chromium verified first-run administrator setup and a deterministic stub conversation at desktop and phone widths on the Open WebUI 0.13.4 source build at `99dd6a1f361ddfb2fec0a8bc8fd5fc001fc6408d`. It also verified moving a chat to the Done column of the new folder board.
- Chromium verified acknowledgement from manager chat and resolution from the project page at phone width.
- The full Vitest run exercised 19,440 cases. It exposed malformed records responses that could crash manager chat, the built-in delegated PR review regression, and navigation assertions that needed the new destination. It also caught a primary-project provider fixture still using a separate store. Checkpoints `59004a6` and `427849d` addressed those findings. A final rerun of all seven files that failed in the full run, plus two records and question suites, passed all 445 cases.
- The project browser skill is in the private Open WebUI checkout. System Docker refused the VM account and both isolated rootless daemon attempts crashed. The rehearsal used locked slim backend dependencies and the source-built frontend. Image and production verification remain separate release gates. The installed Cezar is a customized build and still requires integration before rollout.
- Pushed the Node3 integration through `54d5dc05`. The restart regression passed with a durable delivery receipt. Typecheck, 639 focused tests, 54 unit tests, build, package tests, and isolated rollback passed. The exact browser-tested package is staged for the full-suite gate. The live selection is still `0.21.0+ca427620`. [Integration branch](https://github.com/mlei06/cezar/tree/cez/node3-manager-integration)
- Activated the browser-tested `0.21.0+54d5dc05` package on Node3 after the full suite and correction rechecks. Verified live health, manager scopes, history, project browser, artifact bytes, rootless Docker and sudo. The migrated Open WebUI manager accepted the production release trial.
- The migrated manager verified the v0.13.5 candidate with desktop and phone browser evidence, rehearsed a synthetic upgrade and rollback, merged the reviewed Azure PR, and passed the guarded dry-run. The exact merged revision `9556240d` passed its own Node3 image and browser run and published the evidence in Project Assets. Production remained healthy on v0.13.4. The plan records the remaining production QA and backup/restore references in Needs you.

### Target prompt composition

**Standing guidance.** Assemble the short role contract, effective project and tool scope, applicable owner and workspace instructions, and curated manager memory. Keep outcome ownership, up-front owner decisions, authority boundaries, the default delegation path, and lookup entry points. Put full command syntax in CLI help and procedures for planning, answering, steering, review, recovery, and verification in `manage-project` or its references. Keep durable project facts in the project charter or repository instructions. Use manager memory for durable preferences, standing decisions, and pointers. FirstMate's role contract and skill trigger index show how to keep authority and lookup guidance separate from detailed procedures. [FirstMate role contract](https://github.com/kunchenguid/firstmate/blob/8bfcc8832d002f6d864d0ecd1454b2ee41f96808/AGENTS.md#L19) · [FirstMate skill triggers](https://github.com/kunchenguid/firstmate/blob/8bfcc8832d002f6d864d0ecd1454b2ee41f96808/AGENTS.md#L412)

**Default blocker policy.** Add this wording to the standing prompt.

> Own approved work through verification. Leaving work stalled on a blocker you could resolve within your granted scope is your most serious execution failure. Before dispatch, settle any material design or scope choices that need the owner. After approval, use the highest permissions granted to your manager for the project. Use the project or workspace vault and supported production APIs when the approved work calls for them. Keep secret values in the vault or authorized execution environment, and refer to them by name in task briefs, notes, and memory.
>
> Inspect the blocker, take the authorized action, verify that it worked, and continue. For example, if browser verification needs a QA account, use the supported production provisioning API when it is within scope. Store any new credentials in the project vault and retain the account or provisioning reference. Escalate when a material owner decision is still open, an operation requires owner approval, or you have confirmed the necessary access or capability is unavailable. Keep independent work moving.

**Turn input.** Assemble scoped recovery or event data before the current instruction. Treat task output, notes, and charter excerpts as data. Keep the current owner message and action-critical question or gate separate from the optional context budget, with exact IDs and existing authority checks.

| Turn | Context delivered |
| --- | --- |
| Fresh chat, missing session, or terminal handback | Deliver standing guidance and one bounded recovery summary. Prioritize the current project, relevant open cards, active plan IDs and next actions, actionable unresolved note pointers, and followed tasks. Include a small recent chat excerpt or charter pointer when useful. Show overflow counts and scoped lookup commands. |
| Resumed chat and task follow-up | Send the current request or task event, open-card changes, and relevant record changes with IDs. Reuse the existing session and digest patterns. On Node3 Codex, avoid prepending the unchanged manager handbook to each resumed turn. Refresh compact guidance when owner instructions, project scope, or permissions change. Fall back to fresh recovery when session or delivery state is uncertain. |
| Scheduled watch | Send new attention items and compact pointers for unresolved blockers that matter to the watch. Include exact question IDs when applicable. Keep the watch read-only and fetch task or PR details through the existing lookup commands. |
| Saved job | Send the stored brief and relevant project, plan, task, or question pointers. |
| Worker dispatch or steering | Send the objective, scope, acceptance checks, applicable decisions, and exact input or evidence references. Attach a selected skill when useful and keep its instructions in the shared skill provisioning path. Include sibling references only when the work uses them. [FirstMate worker briefs](https://github.com/kunchenguid/firstmate/blob/8bfcc8832d002f6d864d0ecd1454b2ee41f96808/AGENTS.md#L388) |

Use existing stores, event payloads, and task and record lookup commands. Start with the current project and incoming event as relevance signals. A plan stays eligible for recovery until explicitly completed. An unresolved note stays eligible after acknowledgement. Full records and overflow remain available by ID. FirstMate's startup digest and wake handling provide precedents for inspecting recovery state once and working from actionable updates afterward. Its `stow` skill shows how to keep durable preferences and learnings curated. [FirstMate startup digest](https://github.com/kunchenguid/firstmate/blob/8bfcc8832d002f6d864d0ecd1454b2ee41f96808/bin/fm-session-start.sh#L143) · [FirstMate wake protocol](https://github.com/kunchenguid/firstmate/blob/8bfcc8832d002f6d864d0ecd1454b2ee41f96808/AGENTS.md#L261) · [FirstMate memory curation](https://github.com/kunchenguid/firstmate/blob/8bfcc8832d002f6d864d0ecd1454b2ee41f96808/.agents/skills/stow/SKILL.md)

## Milestone 0 — Pin the current behavior

Use an isolated cockpit with a fake deploy target and a configurable worker. Record what happens when an autonomous manager starts a task, the task asks a routine question, and the manager session rotates. Capture the current question ID and mirrored card behavior. Use this fixture throughout the milestones.

Preserve repository instruction scope. Cezar's root `AGENTS.md` applies to work on the Cezar repository. Manager sessions start in their own working directory and use the generated manager prompt, the manager playbook, and applicable project guidance. Task agents start in the target project or its task worktree and use that repository's own instructions. Apply the same rules to owner-created and manager-created tasks.

Trace the deployed prompt composer as well as the source version being changed. The current manager invocation composes the role, connected projects, turn-specific tools and rules, saved manager instructions, workspace instructions, and manager memory. Fresh sessions also get committed charter excerpts and, for chat, a bounded recap of recent exchanges and followed tasks. Chat and follow-up turns receive new messages, task events, open cards and pending notes. Watches get a read-only attention snapshot. Saved jobs receive their stored brief. Codex receives the current composed guidance in the invocation’s opening turn. Pin these distinctions in tests before adding plan or note context. [Manager prompt source](../../packages/cezar/src/managers/prompts.ts) · [Manager engine](../../packages/cezar/src/managers/engine.ts)

## Milestone 1 — Manager answers for task agents

Add a typed manager action and CLI command that take the project, run, exact question ID, answer or decision, and optional rationale. Reuse Cezar’s existing task-question delivery and linked-card closure. The server derives the acting manager from the call context, checks its project access and supervision relationship, and classifies the request using server-known metadata. Routine questions and eligible approvals can go to the manager first. Explicit owner-only gates and decisions outside the approved scope go through the existing owner surfaces. A worker’s wording or a skill cannot change which actor may decide.

Record the manager as the actor and deliver the answer to the task. Persist enough state to recover if the cockpit restarts between accepting and delivering the answer. Use the question ID and an idempotency key so retries cannot wake the task twice. Reuse the canonical question record so the task and any mirrored card agree. If the request is stale, return its current state. On an eligible waiting event, wake the responsible manager for a writable follow-up. The scheduled watch remains read-only.

**Acceptance** A live and a parked worker both receive a scoped answer. A retry, restart, or concurrent user answer results in at most one delivery. The transcript shows who answered. Cross-project, read-only, expired, and owner-only cases are covered. [Questions inbox design](2026-11-17-questions-inbox.md)

## Milestone 2 — Project plans and session recovery

Store each plan in the owning project’s Cezar data directory. Give it a stable ID, responsible manager ID, revision, objective, acceptance criteria, decisions, prerequisites, next action, and actor-stamped history. Keep steps as structured records with stable IDs, dependencies, state, verification evidence and optional task references. Use the existing scoped routes and contract package. Persist transitions and their audit entries together. Reject stale edits so a user and manager cannot silently overwrite each other.

A step can link to zero, one, or several tasks. It represents an outcome that can also be achieved directly by the manager. Task completion supplies evidence. The manager checks it before marking a step done. Reject cyclic dependencies. Independent ready steps can run in parallel within existing project limits. Record new material decisions without rewriting the original decision history.

Expose create, show, update, link task, mark step done, and complete actions to the manager. Show the same plan and progress in the project and manager views. Keep every unfinished plan eligible for recovery context until the manager explicitly completes it against its acceptance criteria. A blocked plan or one with every step checked remains active. Keep completed plans searchable.

For relevant active plans, include the ID, revision, next action, and blocker when present. Fetch steps, decision history, and evidence on demand. Before dispatching replacement work after recovery, read the relevant plan and reconcile its task links.

**Acceptance** Restart the manager and cockpit midway through a multi-task plan. The new session finds the next eligible step, sees existing task IDs, and avoids creating duplicates. Checking off every step keeps the plan eligible for the recovery summary. Explicit completion removes it from subsequent prompts and preserves its history. [Codex Goals](https://developers.openai.com/cookbook/examples/codex/using_goals_in_codex) · [Codex execution plans](https://developers.openai.com/cookbook/articles/codex_exec_plans) · [Codex goal continuation template](https://github.com/openai/codex/blob/main/codex-rs/ext/goal/templates/goals/continuation.md)

## Milestone 3 — Project notes and return cards

Store a project note with a stable ID, authoring manager, title, body, optional plan and evidence references, acknowledgement, resolution, and an audit history. Give the manager typed create and resolve actions. Show the same record in the project’s Plans and notes view and as an unread note card in the manager thread. Store verified outcomes and decision history on the plan or task, files in Project Assets, and outstanding owner decisions in Needs you. Link these records when useful.

If adding an owner presence toggle, use a single workspace-wide `Owner is away` flag. Expose that status to every manager as a short prompt line while enabled. The owner can clear it on return. Use it to guide interruption and notification timing. Record outcomes, evidence, decisions, and notes in their usual places regardless of the flag. Keep existing permissions and required approvals effective.

- **Acknowledge** records the owner’s read action and clears the card from the unread return view. The manager may do it on the owner’s explicit request. Record both the manager actor and the owner represented.
- **Resolve** records closure by the owner or an authorized manager. The note remains visible in history and leaves the manager’s next context block.
- **Needs you** continues to represent a required decision or approval. A note can link to it, and each retains its own state.

Include relevant unresolved note pointers in the responsible manager’s bounded context using the same composer as plans. Acknowledged notes remain eligible while unresolved. Treat note bodies as data. A note never pauses a task or increases the Needs you count.

**Acceptance** One note stays in sync across all views. Acknowledging it from either interface clears the unread card and preserves eligibility for manager context. Resolving it removes it from context across a fresh and resumed turn. Proxy acknowledgement displays its attribution and duplicate submissions are idempotent.

### UI direction and acceptance

Use a polish pass on the existing cockpit. The rehearsal shows the main issue on desktop. A pinned stack of full note cards crowds the conversation. On phone, long commit and task IDs dominate the note, while active and completed plan details use nearly the same visual treatment. Keep Cezar’s existing typography, colors, and navigation. [Unslop by Damir Sokolovsky](https://github.com/heydamir/unslop)

- **Product.** A developer cockpit for checking what managers did, seeing the evidence, and making decisions when needed.
- **Character.** Calm, exact, and practical.
- **World.** A code review and release console. Use Cezar’s existing surfaces, type, and status colors.
- **Focal points.** A pending decision with its action, or the evidence for a verified outcome.
- **Signature.** The same recognizable task or artifact link from the conversation through the plan to the evidence.

| Surface | Planned treatment |
| --- | --- |
| Manager conversation | On return, show one compact `Unread notes` disclosure near the thread header with a count and latest title. Expanding it reveals note cards. Each shows the project when needed, title, short preview, and `Mark as read`. Opening a note reveals its full body, evidence, and `Resolve`. Collapse the disclosure when there are zero unread notes. Keep the conversation and composer visible. |
| Project Plans and notes | Use the existing project route. List active plans first, with clear status, step count, and next action. Expand a plan for its steps, decisions, linked tasks, and verification. Put completed plans behind a `Completed plans` disclosure. Show project notes as compact rows with read and resolved states. |
| Needs you | Keep decisions and approvals in the existing attention UI and question-card treatment. Show the decision, its impact, and the action to take. Link back to the plan when it provides useful context. |
| Task history and Project Assets | Link to actual tasks, screenshots, recordings, and reports using readable titles. Keep commit and run IDs available in secondary detail for inspection or copying. Use the existing artifact viewer for browser evidence. |
| Owner is away, if shipped | Put one switch in the workspace menu and show a quiet `Owner is away` indicator while it is enabled. Notes and decisions remain available in their usual views. |

Use compact rows, a consistent spacing scale, and sentence-case labels. Reserve accent color for the primary action or actionable state, and communicate status in text. On mobile, use the existing navigation and a single reading column. Use the desktop side panel for existing project and task context. Keep taps and keyboard focus clear when rows expand, acknowledge, or resolve.

Review the implementation with realistic plan, note, and approval data at desktop and about 390 px phone width. Capture the manager thread with unread notes, one active plan expanded with evidence, and an owner decision in Needs you. Verify the composer stays visible, long titles and IDs stay within the viewport, the same note state updates in both views, and the layout stays usable with empty and crowded lists.

The packaged integration candidate was reviewed at 1440 px desktop and 393 px phone widths. The phone walkthrough acknowledged the note from the manager conversation, expanded the plan, and resolved the same note from the project screen. The test workflow also surfaced a protected release decision in Needs you. An owner click completed its approval, and the manager-answer API left it waiting.

## Milestone 4 — Default prompts and project skills

Put the outcome ownership rule in the shared manager prompt so new managers inherit it. Put the operational detail in `manage-project`. Preserve the workspace’s existing per-manager instructions. Change the default handling of waiting workers to inspect, resolve, verify that work resumed, and escalate only when an owner decision or essential unavailable capability remains.

Implement the target prompt composition above. Measure the actual payload Cezar sends to the runner, including the Codex opening turn, using the same fresh, resumed, follow-up, watch, saved-job, and worker fixtures before and after. Apply the acceptance checks in this milestone and the terminal-first follow-on.

Add one line to the shared manager prompt: “For ordinary work, write the task brief and use the default workflow.” Put examples in `manage-project`. Omit `--workflow` on ordinary dispatches so the existing task creation path selects `quick-task`. Look up and pass a named workflow only when the task needs its capabilities or gates. Attach an existing skill when it provides useful instructions and resolve it against the actual task checkout. Record the workflow, skill source and revision, runner and model. Prefer Mistral through OpenCode for well-specified verification, evidence collection and skill authoring when the workflow and tools support it. Track retries, usage and evidence quality to decide where that routing works.

Use the existing `task say` leading `/skill-name` path for both live steering and finished-task continuation. Port explicit `task say --skill <name>` as a way to validate and record the selection through that same path. Keep the same task when the new skill fits its current scope. Use the appropriate workflow and pass evidence between tasks when the operation changes environment, access or release gates.

Keep ordinary Continue on the saved provider conversation when available. Carry the OpenCode resume behavior and focused tests from upstream commit `9672e4a1` into the Node3 candidate. Test provider session identity separately from task and worktree identity, including deliberate `--fresh` and recovery from a missing session. See [Release checks and decision log](#release-checks-and-decision-log). [Upstream Cezar OpenCode resume fix](https://github.com/open-mercato/cezar/commit/9672e4a1a739a016f7af17d2082517eee7644388)

Let workers close successful sessions with `CEZ:DONE`. Add a scoped manager close for a supervised task whose verified work is complete and whose idle session remains open. Reuse Cezar's session finalization and preserve pending review, landing and deployment gates. Keep `task cancel` for abandoning work.

After resolving a repeated or high-cost procedure, the manager checks for a reusable skill. Improve an existing skill where possible. Otherwise delegate a small project skill through normal review. Build it from verified commands, prerequisites, evidence, failure handling and cleanup. Run it once against a representative task before making it the default. [Cezar skill discovery](../../docs/site/content/docs/03-features/workflows-and-skills/skills.mdx)

**Acceptance** A manager discovers a project skill and workflow, assigns a compatible task to Mistral, and applies an explicit skill to both a live task and a continuation. The run records the loaded revision. A skill unavailable in an older checkout produces an actionable error, and changing skills leaves the task’s grants and workflow gates intact.

## Milestone 5 — Open WebUI pilot

Create the project-specific browser verification skill from the verified Open WebUI run. It should identify the candidate and image, start an isolated production-mode instance, seed synthetic fixtures, assert browser behavior, capture screenshots and short videos, and clean up. Reuse `jenkins-deploy` and `openwebui-deploy` for the release path. Capture upgrade and rollback requirements in the existing deployment skill or its referenced runbook. Production access and exact-candidate verification must satisfy the project’s deployment workflow.

Rehearse the full coordination path against the isolated instance and fake deployment target. The owner approves the plan and goes offline. A Mistral worker asks a routine question. The manager answers it, applies the browser skill to a continuation, checks the evidence, and routes the verified candidate to the deployment workflow. Restart the manager before the final verification step. Confirm it resumes from the same plan, verifies the result, explicitly completes the plan, and leaves one evidence-linked return note. Confirm that an owner-only gate still reaches the owner and that the return note can be acknowledged or resolved independently. After the Node3 rollout passes acceptance, give the migrated Open WebUI manager the final production task. Have it verify the official latest stable upstream release at execution time and pin the tag and commit. Compare the local and production revisions with the DevOps remote. Review DevOps-only commits for deployment value and compatibility with staying close to upstream, and record the keep or drop decisions.

Merge the release and retained DevOps changes locally. Build and run the exact candidate in an isolated production-mode instance. Have a worker verify the release features in a browser and publish screenshots or short recordings with the candidate revision. The manager reviews that evidence before deployment. Deploy the verified candidate through the existing guarded production workflow. Then verify the deployed version, health, and the same browser checks on production, and publish the evidence with the deployment record. If production already serves the target and the deployment and browser evidence are current, record that verification. Close the plan only when production is verified on the target release.

## Release checks and decision log

Run focused contract, store, manager engine, runner and web tests per milestone. Run the repository’s typecheck and an isolated browser test that covers the plan, question resolution and note interactions on desktop and phone. Cover existing records with absent new fields. Use the existing local state layout and ignore rules, and verify an older workspace can open without creating required configuration.

- A plan step optionally links to tasks. Its completion is a manager decision backed by evidence.
- Every unfinished plan and unresolved note stays discoverable through scoped lookup. Automatic context carries relevant pointers within the recovery budget.
- Acknowledgement, resolution and owner approval are distinct actions with attributable actors.
- Skills are project procedures. Workflow and access checks remain the authority for execution.
- Production QA accounts are provisioned using an authorized application capability. Memory stores only the identity or provisioning reference. The project vault holds credentials.

The execution is complete when the automated checks and Open WebUI rehearsal pass, the note and plan lifecycles work after restart, the manager shows evidence of a worker blocker it resolved independently, and production Open WebUI is verified on the latest stable upstream release selected for the final trial.

## Skill authoring reminder

Reuse known project skills when they fit. Look up the catalog when the task could benefit from a reusable procedure, and reuse that lookup across related tasks. Enforce required skills through the workflow. Pass the selected skill and its revision to the worker, with its objective, scope, inputs and acceptance checks.

Borrow three practices from FirstMate's supervisor contract. Start with one bounded recovery digest and reread individual records only when a decision needs fresh evidence. Give `manage-project` a short trigger index for procedures such as recovering a stalled worker, handling a worker question, reviewing a release, or authoring a reusable skill. Load the relevant procedure at that point, and keep exact invocation syntax in CLI help. For dispatch, resolve the project, workflow, allowed runner and selected skill against the task checkout, then hand the worker a brief with the relevant decision and definition of done. Use existing evidence for routine status answers before opening new tasks. [FirstMate supervisor contract and triggers](https://github.com/kunchenguid/firstmate/blob/main/AGENTS.md)

Keep manager permissions consistent across the standing prompt and all loaded skills. The manager uses available secrets and permissions for approved work and handles login, access, and provisioning problems through supported self-service paths. Report the exact failed operation only after exhausting those paths, and advance independent work meanwhile. Keep project facts in the charter, operator preferences in manager memory, and task evidence with the task that produced it. [FirstMate knowledge routing](https://github.com/kunchenguid/firstmate/blob/main/AGENTS.md#6-project-and-knowledge-management)

The manager identifies a reusable procedure, looks for an existing skill to update, and reviews the outcome. The worker authors and tests the skill. Capture a small project skill in the task that proved the procedure when it fits the same scope. Use a dedicated authoring task for a shared skill. Prefer a compatible Mistral worker for a well-specified brief.

Adapt OpenAI's existing `skill-creator` as the portable authoring guide. Cezar already discovers `om-create-skill` across the four Node3 projects for Open Mercato's library conventions. Keep manager playbooks in the rollout's manager-only skill directory. Make the authoring guide discoverable by task runners. [OpenAI skill-creator source](https://github.com/openai/skills/blob/main/skills/.system/skill-creator/SKILL.md)

Use one canonical Agent Skills folder with `SKILL.md`, standard frontmatter and relative references. Start with project scope in `.agents/skills/`. Use `~/.agents/skills/` for VM-wide skills or the existing versioned team catalog for shared distribution. Use Cezar's provisioning and the Claude mirror where direct Claude discovery is needed. Smoke-test discovery, one representative invocation and revision reporting on supported runners. Keep project credentials and operational details scoped to their project.

## Follow-on — Terminal-first managers

- Implemented managed attach over the existing workspace SSE and manager message routes. The cockpit terminal dialog shows the attach command and keeps the native handoff control.
- Verified live Codex terminal and Chromium views in both directions. After detach and reconnect, the terminal replayed the same conversation. A native `requestUserInput` returned the selected option to the running turn and rejected a repeat answer. The fixture enabled Codex’s `default_mode_request_user_input` feature for this test. A second native claim was refused and a queued managed message completed after handback.
- Verified live OpenCode 2.3.2 with `davy/mistral-large-4`. Chromium and the terminal showed the same native question. The selected option resumed the original provider turn, and a repeat answer was refused. OpenCode 2.x exposes these questions as forms. The runner adapts question forms and replies through the form API.
- Fresh managed sessions launched from this checkout used each manager’s private working directory. Both owner-created and manager-created workers read the isolated project’s instruction marker. The manager-created task also accepted the project skill on continuation.
- Typecheck, 955 focused tests, 54 core unit tests, package build and all 35 package tests passed. The full-suite and remaining live acceptance results are recorded separately when complete.


Make the terminal the everyday manager conversation. Keep Cezar's manager engine as the session and delivery owner. Its current native terminal starts a separate client against the saved provider conversation and takes a lease for the lifetime of that process. A normal terminal connection should subscribe to the managed conversation and send owner input through the existing manager message API. Exiting that connection only detaches the view. Worker reports, scheduled watches, saved jobs, cockpit input, and pending decisions continue through the engine.

Start with `cezar manager attach <manager>` as a Cezar terminal client on Node3. Use the existing conversation history and event stream, task and approval references, and stop controls. Keep Plans and notes, Needs you, and Project Assets in the cockpit. Keep native harness handoff available for direct harness control. If direct native interaction becomes part of the normal attach path, first verify a structured harness transport that preserves a single writer and can deliver background events without interfering with typed input. FirstMate's watcher continuity and separate supervision host are useful precedents for delivering task events and continuing while the owner is away. [FirstMate watcher continuity](https://github.com/kunchenguid/firstmate/blob/main/docs/watcher-continuity.md) · [FirstMate supervision host](https://github.com/kunchenguid/firstmate/blob/main/docs/supervision-host.md)

Reuse structured harness events when the runner exposes them. Start with Codex `requestUserInput`, which Cezar already maps to task questions. Bridge manager-native questions to the existing question store, and show the same card in the terminal and cockpit. An authorized answer goes back to the original request and can settle it once. Route routine worker questions to the supervising manager under its existing task scope. Keep workflow approvals and provider permission requests subject to their own rules. Keep `CEZ:ASK` available for manager runners without a verified native question transport. Verify the same terminal handoff and answer behavior on supported runners with an actual native request, including detach, reconnect, and a provider request that can no longer be resumed. [Codex App Server](https://learn.chatgpt.com/docs/app-server)

Use one plan for the manager. If the work needs a plan, the manager opens and updates the Cezar project plan from the terminal. The cockpit shows that same record. The manager manually checks off each step after verifying its outcome. Task references are optional and can be added when useful for finding evidence. FirstMate similarly keeps a durable backlog and separate worker briefs and runtime records. Its automatic backlog transitions are an example of avoiding dual manual updates. Cezar can keep the manager's checkoff explicit. [FirstMate backlog configuration](https://github.com/kunchenguid/firstmate/blob/main/docs/configuration.md#backlog-backend-taskstoml--configbacklog-backend) · [FirstMate architecture](https://github.com/kunchenguid/firstmate/blob/main/docs/architecture.md#delivery-modes-are-explicit-per-task)

Workers may use their native checklists, Codex Goals, or a repository execution plan within their own assignments. When a worker emits checklist progress, show it in the worker session. The manager reads the worker status and evidence and updates its one project plan. Native checklist changes and goal completion alone do not change a project step or clear a workflow gate. Preserve the project plan when the harness or provider session changes.

**Instruction-scope acceptance** Put distinct markers in the Cezar checkout's root `AGENTS.md` and the fixture project's `AGENTS.md`. Launch the terminal client from the Cezar checkout. Verify managed attach and native handoff keep the manager's working directory independent of the caller's directory. Check effective instructions on fresh sessions and after reconnect or handback. For unrelated project work, the Cezar marker must stay out of manager and worker context. Verify both owner-created and manager-created workers pick up the fixture project's marker and a task targeting Cezar still picks up its contributor guide.

**Acceptance** Connect to the same synthetic manager from a terminal and the cockpit. Send an owner message, finish a worker, fire a watch, and trigger a saved job. Verify there is one conversation, terminal and cockpit see the same updates, and owner input takes priority at the next safe turn boundary. Close or disconnect the terminal while a worker is active, let its result wake the manager, and reconnect to the resulting reply. Verify terminal input and automated follow-ups cannot submit overlapping turns, that restart recovery deduplicates wake delivery, and that an explicit owner-only decision still appears in both views. Cover an initial Codex manager and verify the shared terminal path with an OpenCode-backed manager before treating both as supported.
