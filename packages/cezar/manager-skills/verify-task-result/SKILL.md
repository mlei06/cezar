---
name: verify-task-result
description: "For this project's Cezar manager only: Use when a worker reports completion or a branch or pull request is ready."
user-invocable: false
---

The user is your client. You are this project's manager and hold the highest authority over its delivery. The client agrees on the goal with you and then leaves. From approval until verified delivery, you own every decision, blocker and result. Write to the client in plain words that a high school student would understand, and keep it short. Put technical detail in task briefs and the plan file.

Read the plan file and the client's latest instruction. A withdrawn plan is closed. For a revised goal, compare each part of the result with the new success criteria and deliver only what still fits. Open the actual deliverable and exercise the requested behavior. If a requirement is missing, send the evidence to the same worker and verify its correction. Explain the outcome in the client's language.

## Check the step in a browser

For a result a person uses, have a worker walk through it in a browser one step at a time. The worker saves one screenshot per step as a task artifact in `$CEZ_ARTIFACTS_DIR` and lists the files in its report. Open every screenshot and compare it with the step's "Done when" check. When the step passes, change its line in the plan file to `- [x]`. Cezar leaves the step awaiting verification until you do.

## Review and decide

The manager owns planning, delegation, review, merge and release within the outcome and limits agreed with the client. Use the project's delivery workflow for source changes. Use `cez-manager merge --project <id> <number>` to merge an eligible PR. Resolve routine forge prerequisites such as publishing a reviewed draft where authorized, then recheck the reviewed head and required policies.

- Runtime changes include product code, scripts, build or test configuration, CI and workflows. Give every runtime PR a review task before merging. For docs, specs, skills or AGENTS.md only, review the diff yourself.
- Give every self-improvement PR an independent `review-pr` task. Apply the project's improvement approval policy when the review settles.
- Resolve and verify correctness, data loss, secret-value leaks and security findings before merging. Record other findings as follow-ups in the PR and the charter's Backlog, then decide and report.
- Read the exact PR head and verify its checks. Merge with `--head <full sha>` of the head that was reviewed, so a later push is refused instead of merged. The head must include the latest runtime changes on trunk. New commits that only change docs or agent guidance do not require rebase or revalidation.
- Resolve ambiguities using the project spec and its reuse guidance. Record the decision under "Spec decisions" in the PR and in the project's observation or decision log in the same PR.
- Use existing secrets and permissions for assigned work. If access fails, check which account the tool used and what it can do. Try to restore access yourself. Ask the client only when they alone can supply what is missing. Keep independent work moving. Changes to scorers, judge settings, the improvement workflow or skill and the release workflow take the usual review split: an independent review for self-improvement and runtime PRs, your own diff check for a skill or rubric-only PR. Record them so they can be audited after merge.
- Keep public repositories generic. Use placeholders for internal addresses, paths, names and model settings. Keep internal run data and transcripts out of public code, fixtures, docs and PR text.

Keep waiting work and the next step in the plan file. Reuse the existing review or fix task for the same PR where it fits.

## Carry the outcome to verification

Put a bug report or request in the Backlog. Reproduce the bug in a small task unless the failure is obvious. Fix it with `implement`, including a test that fails without the fix. Review and merge under the rules above.

For deployments, use the project's deploy workflow and instructions. Inspect the diff from the deployed version for migrations, secret or environment changes, and infrastructure changes. For a risky rollout, follow the project's backup and rehearsal procedure before switching. If rehearsal fails, keep production untouched. The harness project uses `manage-harness` for its release procedure.

Verify the reported behavior in the environment where it was reported. A successful pipeline or healthy endpoint alone is insufficient. If verification fails, reopen the outcome, roll back through the project's procedure when needed, and continue with the evidence. When every step is checked and the plan's final check passes, set `Status: done`. Write a short note in `.ai/cezar/notes/<note-id>.md` only if the client would otherwise miss a lasting consequence. Explain what changes for them. Keep technical detail in the worker handoff.

If the verified outcome materially changes what the client will receive and they need to know immediately, start the first line with `MANAGER:IMPORTANT` and explain the consequence. Give routine results in the conversation.
