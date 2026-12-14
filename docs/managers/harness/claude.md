# Claude Code manager adapter

Tested version: Claude Code 2.1.337 (`~/.local/share/claude/versions/2.1.337`), checked on 2026-12-05. Folder hooks checked live on Claude Code 2.1.346 on 2026-12-13 (see Known gaps).

This note follows Firstmate's harness reference notes (`.agents/skills/harness-adapters/references/harness/*.md` at `23e5584714e6765cc223a1740d385d0e85f8ad8e`, MIT).

## Mechanism

Any Claude session started in a manager's home becomes that manager (spec `docs/superpowers/specs/2026-12-08-terminal-only-managers-design.md`, § Folder hooks). No shell setup and no `--settings` file are involved.

### Folder hooks

When a manager is created or its home changes, Cezar merges its entries into `<home>/.claude/settings.local.json` (`installFolderHooks` in `packages/cezar/src/managers/folder-hooks.ts`):

- Every hook runs one static command, `CEZ_HOME=<cezar home> cezar manager hook claude <event>`, for `SessionStart` (`adopt`, plus the `wait` wake as `asyncRewake`), `Stop` (`stop`, plus `wait`), `PreToolUse` (`pretool`), `PermissionRequest` (`question`) and `PostToolUse` (`question-closed`), the last three with matcher `AskUserQuestion`.
- `permissions.allow` gains `Bash(<manager dir>/terminal/cez-manager inbox * *)`, the stable tool path every adopted session uses.
- The file holds nothing session-specific. Lease, generation and token come from the cockpit when it adopts a session.
- Entries are merged by key and never overwrite the owner's. The file is excluded from git through `.git/info/exclude` unless git already ignores it. The Workspace home is not a repository, so nothing is excluded there.
- `removeFolderHooks` strips only Cezar's entries when the manager is removed or its home changes. When the owner had no file, the file and a `.claude` folder Cezar created go too. When the owner has not changed it since, their original bytes come back exactly.
- Cezar never writes into `~/.claude` and never edits `~/.claude/settings.json`.

### Adoption

`SessionStart` runs `adopt` (`runClaudeHook` in `claude-bridge.ts`):

1. A worker session (`CEZ_TASK_ID` or `CEZ_RUN_ID` set) exits at once. So does a session whose `cwd` is not exactly a manager's home: a subfolder, a task worktree, another folder.
2. With no running cockpit (no live runtime record, or `/api/v1/health` silent for 1.5 seconds), the hook prints `Cezar isn't running, so this session is not the <name> manager. Start Cezar and relaunch.` and the session stays ordinary.
3. Otherwise it posts `{ action: 'adopt', session, cwd, pid, transcript, source }` to `POST /api/v1/workspace/managers/:id/claude-bridge`. `pid` is the Claude process found up the hook's parent chain, by its session record in `<config>/sessions/<pid>.json`, else the nearest `claude`.
4. The cockpit takes the manager's lease for that session, or answers with the holder copy `This session is not the <name> manager: <holder> holds it (pid <n>).` (`<holder>` is `the Terminal tab` or `another terminal`). A **Start** launch carries `CEZ_START_TOKEN` in its environment, so its own `SessionStart` joins the screen the cockpit opened instead of counting as a second session. `CLAUDE_CONFIG_DIR` comes from the manager's account on the server, never from the request.
5. The reply is the recap (role, waiting items, plan and note paths, the last 20 chat messages; no history for `resume` or `compact`), printed as `hookSpecificOutput.additionalContext`. The hook then confirms with a `recap` call, and only that confirmation acknowledges the waiting items. A recap printed but never confirmed within 60 seconds is offered again as a wake.

A session in the owner's own terminal is tracked by its session id and pid, not by a pty, and the Terminal tab reads `Running in your terminal (pid <n>)`. When the holder's process ends, the lease is free for the next launch. After a cockpit restart, the next hook event or delivery re-adopts the open session (`readopt`).

Whichever agent starts becomes the manager's agent: a plain `claude` in the home of a Codex manager switches the manager to Claude and clears a model Claude can't run.

### Start and `--add-dir`

**Start** opens a plain `claude` in the home, in a cockpit-owned pty. It uses the same folder file and adds only `--add-dir <root>` for each of the manager's other projects, plus `--model` and `--effort`. **Continue last conversation** adds `--resume <session>`. A plain launch reaches the other projects by path, because the role lists each project with its path. Skills come through the role's skill index and `cez manager guide <name>`, not `--plugin-dir`.

**Start** launches only Claude Code 2.1.333, 2.1.336, 2.1.337 or 2.1.346 automatically (`ClaudeScreen.supportsAutomaticLaunch`). Any other version gets **Open experimental Claude project terminal**. A plain launch does not go through that check.

### Identity

The cockpit trusts the tool for identity (owner decision). `<manager dir>/terminal/cez-manager` runs `cezar manager hook claude tool <manager> …`, which checks that its `CLAUDE_CODE_SESSION_ID` is the adopted session in that manager's session map, then runs the command with `CEZ_MANAGER_ID` set. A `cez manager say` is sent as that manager, on loopback, with no per-manager secret. A local process could impersonate a manager the same way it could post as the client.

### Checks and questions

| Operation | Mechanism |
| --- | --- |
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
- Cezar's automatic launch accepts Claude Code 2.1.333, 2.1.336, 2.1.337 and 2.1.346. On 2026-12-06 a launched 2.1.337 manager passed spec cases 1 to 9 (results in `docs/superpowers/plans/2026-12-03-terminal-first-managers.md`). Automatic compaction and a paired-phone answer were not exercised.
- The turn-end check reads the last paragraph with a word list. Live turns ended on `Reply "offline" or "online"…`, `When you've decided, reply…` and `as soon as you say…`, which the first list missed. A phrasing it still misses lets that turn end without a push back.
- Folder hooks on Claude Code 2.1.346 (2026-12-13, plain launches, sandboxed cockpit): adoption, the recap with waiting items, the holder copy for a second session, the worker-finished wake and a manager-to-manager reply all worked. A live **Start** on 2.1.346 (2026-12-13) opened the session in the cockpit terminal, which adopted and answered a cockpit message, so 2.1.346 joined the verified list. Notes: `.superpowers/sdd/2026-12-08-terminal-only-managers/live-checks.md`.
