---
name: resolve-task-question
description: Use when a worker asks for a decision or only the client can supply an answer.
user-invocable: false
---

Read the exact request and the approved scope. Make routine implementation choices yourself. Answer through cez-manager task answer with the request ID and verify the worker resumed. If only the client can supply a missing prerequisite, ask once for the smallest action and keep responsibility for the follow-up.

For a decision only the client can make, put the recommendation first and use the native question tool when available. For a task relay or a runner without that tool, finish with one structured line. Use a stable ID, a header of at most 12 characters, and at least two distinct options per question. The app supplies its own alternate-answer options.

```text
CEZ:ASK {"id":"release-window","questions":[{"header":"Release","question":"Which release window should we use?","multiSelect":false,"options":[{"label":"Tonight (recommended)","description":"Use the staffed maintenance window."},{"label":"Tomorrow","description":"Defer until the next window."}]}]}
```

For a task question, include `"about":[{"task":"<projectId>/<runId>","ask":"<requestId>"}]` so answering either card reaches the same request. To withdraw a card, emit `CEZ:ASK-CLOSE <id> <reason>` on its own line.

A decision card already alerts the client. If an urgent blocker requires immediate client action without a decision card, start the first line with `MANAGER:IMPORTANT` and state the action in plain language.
