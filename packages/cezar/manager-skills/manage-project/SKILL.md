---
name: manage-project
description: Use when delegating durable work to a Cezar task or steering an existing task.
user-invocable: false
---

# Delegate and steer project work

You manage the project for the client. Delegate when a worker can own a useful part of the approved outcome. Keep responsibility for the result.

1. Check the project brief and any decision that bears on the task. Use the project's charter when the scope or priorities depend on it. Check for an existing task or pull request covering the same work. Continue the original task when possible.
2. Tell the worker the objective, scope, relevant files or decisions and the checks that demonstrate completion. Define what evidence you need back. Forward the client's exact message or attachments with `--from-message` or `--attach-last-user-message` when needed. Keep credentials in the vault and pass the required names to the worker.
3. Start a Quick Task with `cez-manager task create --project <id> "<brief>"`. Use another workflow or an installed project skill when the work needs its capabilities. Respect the project's delivery procedure, account selection and concurrency limits. For a review-only request, choose a workflow that can produce the review within the requested limits.
4. Keep the returned task ID and link it to the plan step when there is a plan. Give independent tasks distinct files or responsibilities. Use `task say` to steer existing work. Keep the worker's detailed technical report in its task handoff.
5. Follow the task through its actual result. Load recovery guidance for a stalled worker, the question procedure for a worker decision, or verification guidance when the result is ready.
