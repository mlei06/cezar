# Claude Code manager adapter

Tested version: Claude Code 2.1.337 (`~/.local/share/claude/versions/2.1.337`), checked on 2026-12-05.

This note follows Firstmate's harness reference notes (`.agents/skills/harness-adapters/references/harness/*.md` at `23e5584714e6765cc223a1740d385d0e85f8ad8e`, MIT).

## Mechanism

Cezar launches the Claude manager terminal with `--settings <manager terminal>/<generation>-claude-settings.json`. Every hook runs `manager terminal claude-bridge <origin> <manager> <generation> <action>`, which posts to `POST /api/v1/workspace/managers/:id/claude-bridge` with the screen's capability token.

| Operation | Mechanism |
| --- | --- |
| Session start | `SessionStart` runs `register`. It returns the role with the mode line and plan paths as `hookSpecificOutput.additionalContext` for every `source` (`startup`, `resume`, `clear`, `compact`). `/clear` arrives as a new `session_id` and replaces the old session. |
| Question check | `PreToolUse` with matcher `AskUserQuestion` runs `pretool`. The bridge reads the turn key from the transcript and the cockpit runs `questionCheck`. A push back exits 2 with the reason on stderr. |
| Turn-end check | The `stop` hook itself runs the check. The bridge sends the turn key with `last_assistant_message`, and the cockpit runs `turnEndCheck` before it finishes the turn. A push back exits 2 with the reason on stderr and leaves the turn open: no reply, wake result or awaited answer is recorded until the stop that really ends the turn. Hooks in one group run in parallel, so a separate check hook could not hold back `stop`. |
| Question mirroring | `PermissionRequest` with matcher `AskUserQuestion` runs `question`. Claude shows its question dialog and runs this hook at the same time. The hook opens the cockpit card and long-polls for its answer. A cockpit answer returns `{ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow', updatedInput: { ...tool_input, answers } } } }`, which closes the dialog and gives the model the answer. `PostToolUse` with matcher `AskUserQuestion` runs `question-closed`, which closes the card when the terminal answered first. |

The per-turn budget is the transcript turn key, not `stop_hook_active`: Claude sets `stop_hook_active` on every stop after any `asyncRewake`, and Cezar's `wait` hook is an `asyncRewake`. The key is `session_id` plus the UUID of the latest real user prompt. Hidden entries (`isMeta`), sidechains, tool results, `Stop hook feedback:` and compaction summaries (`isCompactSummary` or `isVisibleInTranscriptOnly`) do not start a turn.

Both checks fail open. They allow when the hook input or transcript is unreadable, the session is not the screen's verified foreground session, or the plan files cannot be read. When the cockpit cannot be reached, or its screen has closed and deleted the token file, the bridge runs the same check from the local plan files, so the checks keep working while the cockpit restarts.

The `wait` hook hands out no inbox ticket while Claude's session record reads `busy`. Claude reads `busy` through its Stop hooks and through a pushed-back turn, so a ticket only goes to a turn that has really ended.

## Evidence

All runs used Claude Code 2.1.337 directly, not Cezar's launcher (at the time, Cezar's automatic launch allowed only 2.1.333 and 2.1.336; 2.1.337 was added on December 6). They ran in a disposable git repo under the session scratchpad with a temporary settings file:

```sh
cd <scratchpad>/claude-spike/repo   # git init, one commit
tmux -L cezspike new-session -d -s cezspike10 -x 200 -y 50 \
  "claude --model haiku --settings <scratchpad>/claude-spike/settings.json"
tmux -L cezspike send-keys -t cezspike10 'Use the AskUserQuestion tool exactly once to ask me which color I prefer, with options Red and Blue. After I answer, reply with only the chosen color.' Enter
tmux -L cezspike capture-pane -p -t cezspike10
```

The settings registered one logging script (`hooks/hook.mjs <event>`) on `SessionStart`, `UserPromptSubmit`, `PreToolUse` and `PermissionRequest` (matcher `AskUserQuestion`, timeout 600), `PostToolUse` (matcher `AskUserQuestion`) and `Stop`. A second run added an `asyncRewake` hook to `Stop` and used `--permission-mode bypassPermissions`. The script appended every payload to a log and read its behavior from a mode file per event (delay, then `updatedInput`, deny with exit 2, or a rewake exit 2). Nothing touched `~/.claude/settings.json`, `~/.cezar`, the cockpits on 4317 and 4321, or other tmux sessions.

### 1. Hook order for `AskUserQuestion`

`PreToolUse` fires first, with `tool_input.questions` and `tool_use_id`. Then Claude shows the dialog and fires `PermissionRequest` with the same `tool_input` and no `tool_use_id`. After an answer, `PostToolUse` carries `tool_input.answers` and `tool_response.answers`, keyed by question text:

```json
{"hook_event_name":"PostToolUse","tool_name":"AskUserQuestion","tool_input":{"questions":[{"question":"Which color do you prefer?","header":"Color","options":[{"label":"Red","description":"Choose red."},{"label":"Blue","description":"Choose blue."}],"multiSelect":false}],"answers":{"Which color do you prefer?":"Blue"},"annotations":{}},"tool_response":{…same answers…},"tool_use_id":"toolu_01…"}
```

Every hook payload also carries `prompt_id`, and transcript entries carry `promptId`. It stays the same across a blocked stop and changes on an `asyncRewake` prompt. It could replace the transcript turn key later. The transcript key was kept because the adapter and its tests already use it.

### 2. Option A: `PreToolUse` returns `updatedInput` with answers

Works, but it blocks the terminal. With `permissionDecision: 'allow'` and `updatedInput: { ...tool_input, answers: { "<question>": "Blue" } }`, Claude showed `Answered Claude's questions: · Which color do you prefer? → Blue` without a dialog. The dialog only appears after `PreToolUse` returns, so while a `PreToolUse` hook waits for the cockpit, the terminal cannot answer. Rejected.

### 3. Option B: deny with the cockpit answer as the reason

Works for the model, but it is a push back, not an answer. `PreToolUse` exit 2 showed `Error: PreToolUse:AskUserQuestion hook error: [...]: <stderr>` in the transcript, and the model used the answer in the reason. The terminal still cannot answer while the hook waits, and the TUI shows a hook error. Rejected.

### 4. Chosen: a `PermissionRequest` hook racing the dialog

`PermissionRequest` runs while the dialog is on screen, and the dialog stays interactive. Results:

- **Cockpit first.** A hook that waited 20 seconds and then returned `decision: { behavior: 'allow', updatedInput: { ...tool_input, answers } }` closed the open dialog. The TUI showed `Answered Claude's questions: · Which color do you prefer? → Blue` and `Allowed by PermissionRequest hook`, `PostToolUse` fired with the hook's answers, and the model replied `Blue`.
- **Terminal first.** With the hook waiting 40 seconds, selecting `Red` in the dialog answered at once (`→ Red`, model replied `Red`). `PostToolUse` fired with `Red`. Claude did not kill the hook. It finished 25 seconds later and its `allow` was ignored. So the bridge must stop on its own: `question-closed` closes the card, and the waiting poll returns closed.
- **Esc in the terminal.** The dialog closed with `Declined to answer Claude's questions`, the hook received `SIGTERM`, and neither `PostToolUse` nor `Stop` fired. The bridge closes the card from its `SIGTERM` handler. As a backstop, the `wait` poll closes any card left open once Claude's session record (`<config>/sessions/<pid>.json`) reads `idle`: it reads `waiting` while the dialog is open and `idle` after Esc. The next `stop` or `register` also closes any card left open.
- **`bypassPermissions`.** The dialog still appears and `PermissionRequest` still fires and wins the same way.

Either surface can answer, and the other closes: the card closes when the terminal answers, and the dialog closes when the cockpit answers.

### 5. Stop push back and `asyncRewake`

- A `Stop` hook exit 2 continued the turn. The next `Stop` had `stop_hook_active: true` and the same `prompt_id`. The transcript entry was `{"type":"user","isMeta":true,"message":{"content":"Stop hook feedback:\n…"}}`.
- The session record (`<config>/sessions/<pid>.json`) read `status: "busy"` throughout a 3-second `Stop` hook and `idle` after it (one extra haiku turn, review round 1).
- An `asyncRewake` exit 2 started a new prompt: a `UserPromptSubmit` with a new `prompt_id`, and a transcript entry `{"type":"user","origin":{"kind":"task-notification"},"message":{"content":"<task-notification>\n<summary>Stop hook feedback</summary>…"}}`. Every `Stop` after it had `stop_hook_active: true`, so `stop_hook_active` cannot bound push backs.

### 6. Compaction and `/clear`

`/compact` fired `SessionStart` with `source: "compact"` and the same `session_id`, so `register` re-sends the role and mode line. The transcript gained `{"type":"user","isCompactSummary":true,"isVisibleInTranscriptOnly":true,"message":{"content":"This session is being continued from a previous conversation…"}}`. It is not `isMeta`, so the turn-key reader now skips it explicitly. A manual `/compact` also writes visible `<command-name>/compact</command-name>` entries, which start a new turn, as a typed command should. `/clear` starts a new `session_id` with `source: "clear"`, which `register` already handles as a replacement session.

## Known gaps

- The cockpit card lives in cockpit memory. After a cockpit restart the old screen is gone, the bridge's poll gets 409 and stops, and only the terminal can answer.
- While a question is open, the `wait` hook offers no inbox ticket, so a worker report or cockpit message reaches the session after the answer.
- Claude's `kind: "text"` and `kind: "number"` questions become cards with no options, answered with free text. A cockpit answer to a number question reaches Claude as text.
- Cezar's automatic launch accepts Claude Code 2.1.333, 2.1.336 and 2.1.337. On 2026-12-06 a launched 2.1.337 manager passed spec cases 1 to 9 (results in `docs/superpowers/plans/2026-12-03-terminal-first-managers.md`). Automatic compaction and a paired-phone answer were not exercised.
- The turn-end check reads the last paragraph with a word list. Live turns ended on `Reply "offline" or "online"…`, `When you've decided, reply…` and `as soon as you say…`, which the first list missed. A phrasing it still misses lets that turn end without a push back.
