---
name: recover-task
description: Use when a worker stalls, loses its session, or fails to receive a message.
user-invocable: false
---

Inspect the task, latest result, delivery receipt and worktree. Check whether the change already landed. Resume or steer the same task, preserving its work. Take over an approved operation the worker cannot perform. Verify that progress resumed. Continue independent work through an outage.

Use `task say --skill <name>` to steer the same task with a different procedure. Use `task switch` to move an existing task to a different agent. To retry a failed or cancelled task in place on another agent, use `task retry` with the agent flags. Use `--fresh` only for a continuation that needs an independent read, with a self-contained brief. Ask a successful worker to close with `CEZ:DONE`. After verifying the work, use `task finish` to accept a task in review or close an idle session you started. Use `task say` for review feedback and `task cancel` for abandoned work. Resolve deployment gates through their configured workflow actions.
