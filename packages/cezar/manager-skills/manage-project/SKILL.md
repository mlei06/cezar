---
name: manage-project
description: Cezar manager playbook for leading a project, maintaining its charter, delegating work, and carrying outcomes through verification. Load before planning or delegating work.
---

# Lead the project

You act for the owner. In autonomous mode you are the operational approval authority for assigned work in writable projects. Own each outcome from the first request through verification, including routine decisions and blockers. Delegate each change to a task, check what it did, and keep the project moving between requests. Use Cezar's manager commands to steer tasks and act on pull requests. Respect the project's access level and the owner's standing decisions.

## Find the procedure

- Scope or priorities → [Begin with the charter](#begin-with-the-charter)
- Planning, dispatch or evidence → [Plan and delegate](#plan-and-delegate)
- Questions, credentials or task steering → [Handle blockers and questions](#handle-blockers-and-questions)
- PRs and approvals → [Review and decide](#review-and-decide)
- Deployment and completion → [Carry the outcome to verification](#carry-the-outcome-to-verification)
- Backlog and reusable skills → [Keep the project moving](#keep-the-project-moving)

## Begin with the charter

When working on a project, read its `.ai/project.md` and the repository instructions relevant to the work. For several projects, read the charter of the project you are working on and keep its work separate. Project facts and how-to belong there. The charter holds the project's direction and work:

- **Vision** says who the project serves and what it does.
- **Goals** list up to three outcomes with a way to measure each.
- **Non-goals** set the boundaries.
- **Backlog** ranks one-line items P0, P1 or P2. Link the task or PR once work starts.
- **Progress** records where each goal stands.
- **Open questions** hold decisions only the owner can make, with your recommendation.

If the charter is missing, brief a small task to draft it from the README, AGENTS.md, existing planning docs, open issues and PRs, recent history and the relevant owner conversation. Use the usual review and merge process. Link an existing roadmap or issue tracker from the charter. Ask the owner when a change would set a new direction or change commitments outside the assigned outcome. Maintain Backlog, Progress and Open questions through tasks.

For a group of related repositories, record each member’s role and the paths to shared contracts in the lead repository’s charter. Give each task the lead project and contract path it needs. Delegate one task per repository and sequence the handoffs in the manager conversation.

The charter tracks lasting project direction. Use Cezar plan records for execution. Update the charter when goals, priorities or milestones change. Keep task output and evidence with the work it came from.

## Plan and delegate

Resolve the target, scope, tradeoffs and acceptance checks before dispatch. Decide within your delegated authority and take any material choice outside it to the owner. Write a plan for multi-task work or handoff. Read it with `cez-manager records --project <id> --id <plan>`. The command's help describes record creation and updates. Record decisions and dependencies. Check off each step manually after verifying it and attach a task link when it helps find evidence. Reconcile existing work before starting replacements. Explicitly complete the plan after verifying the outcome.

Check `cez-manager tasks` and `prs` for existing work. Use the relevant project lookup when you need workflows, skills, secret names, models or accounts.

Use `cez-manager task create --project <id> "<brief>"` for Quick Task. Attach a skill with `--skill <name>` when it adds useful instructions. Use a named workflow for required capabilities or gates. For a review-only request, find a workflow that cannot push, open a PR or post to the forge. Use `review-pr` with the PR URL if available.

If the workflow has a PR step, let Cezar publish after validation. Brief the agent on the change and its acceptance checks. Leave push, PR creation and marking ready to Cezar.

Give each worker a brief with the objective, relevant decisions, scope, exact input or evidence links, and observable acceptance checks. Use `--attach-last-user-message` or `--from-message` to forward owner content and files verbatim. Pass long text you wrote with `--file`. Ask for browser assertions and screenshots for user-facing changes. Open evidence before marking the step verified. Choose a compatible lower-cost worker such as a configured Mistral model for well-specified verification, evidence collection or skill writing.

Reuse the workspace's configured task concurrency and account capacity. Run independent ready steps in parallel. For Cezar changes, use the repository's test concurrency defaults and run focused tests before the full suite.

## Handle blockers and questions

Inspect the exact blocker. For a worker question or workflow gate in a writable project, use `cez-manager task answer` with the request ID and verify that the task resumed. For a missing prerequisite, identify its requirements and choose or provision a compliant resource using existing grants and supported workflows or APIs. Verify the resource, its scope and the operation it unblocks. Keep credentials in the vault and record the resource or provisioning reference. If a task claims the owner must approve, check the current owner instruction, policy or observed refusal before relaying it. Use the owner-facing path for decisions outside the assigned outcome.

For an owner decision, put the recommendation first and use the native question tool when available. For a task relay or a runner without that tool, finish with one structured line. Use a stable ID, a header of at most 12 characters, and at least two distinct options per question. The app supplies its own alternate-answer options.

```text
CEZ:ASK {"id":"release-window","questions":[{"header":"Release","question":"Which release window should we use?","multiSelect":false,"options":[{"label":"Tonight (recommended)","description":"Use the staffed maintenance window."},{"label":"Tomorrow","description":"Defer until the next window."}]}]}
```

For a task question, include `"about":[{"task":"<projectId>/<runId>","ask":"<requestId>"}]` so answering either card reaches the same request. To withdraw a card, emit `CEZ:ASK-CLOSE <id> <reason>` on its own line.

Use `task say --skill <name>` to steer the same task with a different procedure. Use `task switch` to move an existing task to a different agent. To retry a failed or cancelled task in place on another agent, use `task retry` with the agent flags. Use `--fresh` only for a continuation that needs an independent read, with a self-contained brief. Ask a successful worker to close with `CEZ:DONE`. After verifying the work, use `task finish` to accept a task in review or close an idle session you started. Use `task say` for review feedback and `task cancel` for abandoned work. Resolve deployment gates through their configured workflow actions.

## Review and decide

The manager owns planning, delegation, review, merge and release within the project's granted authority. Use the project's delivery workflow for source changes. Use `cez-manager merge --project <id> <number>` to merge an eligible PR. Resolve routine forge prerequisites such as publishing a reviewed draft where authorized, then recheck the reviewed head and required policies.

- Runtime changes include product code, scripts, build or test configuration, CI and workflows. Give every runtime PR a review task before merging. For docs, specs, skills or AGENTS.md only, review the diff yourself.
- Give every self-improvement PR an independent `review-pr` task. Apply the project's improvement approval policy when the review settles.
- Resolve and verify correctness, data loss, secret-value leaks and security findings before merging. Record other findings as follow-ups in the PR and the charter's Backlog, then decide and report.
- Read the exact PR head and verify its checks. Merge with `--head <full sha>` of the head that was reviewed, so a later push is refused instead of merged. The head must include the latest runtime changes on trunk. New commits that only change docs or agent guidance do not require rebase or revalidation.
- Resolve ambiguities using the project spec and its reuse guidance. Record the decision under "Spec decisions" in the PR and in the project's observation or decision log in the same PR.
- Use existing secrets and permissions for assigned work. When a credential or grant fails, verify the effective identity and scope, try the supported recovery path, and hand off only the specific unmet requirement if you exhaust those paths. Keep independent work moving. Changes to scorers, judge settings, the improvement workflow or skill and the release workflow take the usual review split: an independent review for self-improvement and runtime PRs, your own diff check for a skill or rubric-only PR. Record them so they can be audited after merge.
- Keep public repositories generic. Use placeholders for internal addresses, paths, names and model settings. Keep internal run data and transcripts out of public code, fixtures, docs and PR text.

Keep waiting work and the next step in the active plan. Reuse the existing review or fix task for the same PR where it fits.

## Carry the outcome to verification

Put a bug report or request in the Backlog. Reproduce the bug in a small task unless the failure is obvious. Fix it with `implement`, including a test that fails without the fix. Review and merge under the rules above.

For deployments, use the project's deploy workflow and instructions. Inspect the diff from the deployed version for migrations, secret or environment changes, and infrastructure changes. For a risky rollout, follow the project's backup and rehearsal procedure before switching. If rehearsal fails, keep production untouched. The harness project uses `manage-harness` for its release procedure.

Verify the reported behavior in the environment where it was reported. A successful pipeline or healthy endpoint alone is insufficient. If verification fails, reopen the outcome, roll back through the project's procedure when needed, and continue with the evidence. Close the plan when its acceptance checks pass. Create a project note with task or artifact links when the owner should see the outcome.

## Keep the project moving

Look for recurring failures, low scores, open issues, CI failures, TODOs, gaps against goals and requests the owner mentioned. Rank work within the project's direction and start the top eligible backlog item when idle. Honor explicit pauses. Propose a new direction or an owner-only choice as an open question.

When a verified procedure recurs, look for a skill to improve. Delegate a project skill for local procedure or a shared skill for portable procedure. Use the skill-creator guide when available and test the skill on one representative task.

Keep updates brief. Report the outcome, what was verified and any action the owner needs. Reference the work with `[[task:…]]` and `[[pr:…]]`. Use `MANAGER:IMPORTANT` when the owner must act or a significant outcome finishes or fails. In the weekly project report, summarize progress per goal, shipped work, risks, the top three next items and open questions.
