# Codex manager adapter

Tested version: Codex CLI 0.172.0 (`~/.codex/packages/standalone/releases/0.172.0-x86_64-unknown-linux-musl/bin/codex`), checked on 2026-12-05.

This note follows Firstmate's harness reference notes (`.agents/skills/harness-adapters/references/harness/*.md` at `23e5584714e6765cc223a1740d385d0e85f8ad8e`, MIT).

## Mechanism

| Operation | Mechanism |
| --- | --- |
| Session start | A `SessionStart` hook in the manager's home, `<home>/.codex/hooks.json`, runs `manager terminal context`. Cezar installs it when the manager is created or its home changes. Codex runs hooks inside its shared app-server daemon, at the start of a thread's first turn, not at TUI startup. The hook asks the cockpit (`POST /api/v1/workspace/managers/:id/codex-adopt`) to adopt the thread, then prints the recap as `hookSpecificOutput.additionalContext`. A Cezar launch already owns its thread. A plain `codex` is checked through the daemon (`thread/read`: cwd, `codex-tui`, user thread), and its TUI is the one `codex` process working in the home that started before the thread, with no other home conversation opened since. With several, or none proven, the session stays ordinary. A plain `codex` in the home of a manager running Claude becomes its agent when nothing else holds the manager: the runner switches to Codex in the adoption, a model Codex cannot run is cleared, and the chat says `Switched to Codex because a Codex session started in <home>.` The cockpit records that TUI's pid as the owner and the daemon socket as the delivery path. |
| Question check | A project `PreToolUse` hook with matcher `request_user_input` runs `manager terminal pretool`. A push back exits 2 with the reason on stderr. |
| Turn-end check | A project `Stop` hook runs `manager terminal stop`. A push back exits 2 with the reason on stderr. `stop_hook_active` limits it to one push back per turn. |
| Question mirroring | Cezar's terminal proxy (`openCodexTerminalConnection`) sees the daemon's `item/tool/requestUserInput` request for the foreground thread. It opens a cockpit card through `POST /api/v1/workspace/managers/:id/terminal-questions` and long-polls for the answer. A cockpit answer goes to the daemon as `{ id, result: { answers } }`. If the TUI answers first, or the daemon sends `serverRequest/resolved`, the proxy closes the card. The proxy forwards every frame unchanged. |

All three hooks fail open. They allow when the input is unreadable, the project is not enrolled, the session is not the live terminal owner, or the plan files cannot be read.

### Folder hooks and adoption

Cezar writes `<home>/.codex/hooks.json` itself (`installFolderHooks(home, 'codex', …)` in `packages/cezar/src/managers/folder-hooks.ts`) when a manager is created or its home changes, and in the Workspace folder when it is created. The groups are the ones enrollment always wrote (`SessionStart` → `manager terminal context`, `PreToolUse` → `pretool`, `Stop` → `stop`), so a hook the owner already trusted stays trusted. Entries are merged by key, the file is excluded from git through `.git/info/exclude` (not in the Workspace folder, which is not a repository), and only Cezar's entries are removed with the manager, together with `.codex/rules/cezar.rules`. Cezar never writes `~/.codex`. Codex still asks the owner to review the hooks once per folder and keeps that trust in `~/.codex/config.toml`; until then the hooks do not run and the session stays ordinary.

Adoption happens at the thread's first turn, because that is when the daemon runs `SessionStart`. A message sent before the owner's first prompt therefore arrives in the recap, not live. The rules a plain `codex` follows:

- `cwd` must be exactly the home; a worker session (`CEZ_TASK_ID`) is never adopted.
- With the cockpit down, the hook prints `Cezar isn't running, so this session is not the <name> manager. Start Cezar and relaunch.`
- When another session holds the manager, it prints `This session is not the <name> manager: <holder> holds it (pid <n>).`
- With more than one `codex` in the home and no proof of which one owns the thread, it prints `Cezar can't tell which codex here is the <name> manager. Close the other codex sessions in this folder and start again.`
- After a cockpit restart, a sweep re-adopts the open thread (`readopt`).

### `--add-dir`

Codex 0.172.0 refuses `--add-dir` together with `--remote` ("--add-dir is not supported with --remote. Configure additional workspace roots on the server."), and **Start** launches Codex with `--remote unix://<proxy>`. So no Codex session gets `--add-dir`: it reaches the manager's other projects by path, because the role lists each project with its path. **Start** runs with `--sandbox danger-full-access` by default, which already allows writes there. A client who keeps Codex sandboxed reaches the other projects read-only.

### Identity

The cockpit trusts the tool for identity (owner decision). Each generation's `cez-manager` wrapper carries its manager id and posts on loopback, with no per-manager secret. A `cez manager say` is sent as that manager, and a worker's session cannot send one.

## Evidence

No Codex model turns were run, because the account's usage limit is exhausted until 2026-12-11. The checks below used three sources:

- The hook input schemas embedded in the binary: `strings -n 6 codex | grep -n '"title": ".*command.input"'`.
- The app-server protocol schema: `codex app-server generate-json-schema --experimental --out <dir>`.
- A local stand-in for the Responses API. It used a disposable `CODEX_HOME` and a disposable trusted project under the session scratchpad. `codex app-server` (stdio) was configured with `model_provider = "mock"` and `base_url = "http://127.0.0.1:47811/v1"`. The mock answered the first request with a `request_user_input` function call and later requests with the assistant text "Could you confirm the deploy target?". A logging hook script recorded every hook payload, and exited 2 on the first `PreToolUse` and on every `Stop` with `stop_hook_active: false`. This exercised Codex's real hook engine with no OpenAI call. It did not touch `~/.codex`, `~/.cezar`, the running cockpits or the shared daemon.

### 1. Does `PreToolUse` fire for `request_user_input`, and does it carry `turn_id`?

Yes. The payload was:

```json
{"session_id":"…","turn_id":"…","hook_event_name":"PreToolUse","tool_name":"request_user_input","tool_input":{"questions":[…]},"tool_use_id":"call_1","cwd":"…","model":"mock-model","permission_mode":"bypassPermissions","transcript_path":"…"}
```

The `pre-tool-use.command.input` schema lists `turn_id` as required ("Codex extension: expose the active turn id to internal turn-scoped hooks"). After an exit 2, the model received the function output `Tool call blocked by PreToolUse hook: <stderr>. Tool: request_user_input`, and the daemon sent no `item/tool/requestUserInput`. When the hook allowed, the daemon sent the request and, after the client answered, `serverRequest/resolved {threadId, requestId}`.

The hook fires before Codex checks the collaboration mode. `request_user_input` itself reaches the client only in Plan mode. In Default mode the tool returns "request_user_input is unavailable in Default mode" after the hook has run, so a delivering manager in Default mode is pushed back even though its question would never have reached the client. The push back is still the right message.

The proxy-deny fallback is therefore not built. `pretool` is registered.

### 2. Does `Stop` carry `turn_id`, `last_assistant_message` and `stop_hook_active`?

Yes, all three are in the `stop.command.input` schema and in the recorded payloads. After an exit 2, the stderr text reached the model as `<hook_prompt …>reason</hook_prompt>`. The next `Stop` in the same turn carried the same `turn_id` with `stop_hook_active: true`. `last_assistant_message` is nullable in the schema.

### 3. Does `SessionStart` fire after `/clear` and after compaction?

Yes, with a caveat about timing. The schema's `source` enum is `startup | resume | clear | compact | fork`, and the stand-in recorded these payloads:

- `source: "startup"` on the first turn of a new thread.
- `source: "compact"` on the first turn after `thread/compact/start`. It fired when that next turn started, not during the compaction turn.
- `source: "clear"` on the first turn of a thread started with `sessionStartSource: "clear"`, which is what the TUI's `/clear` sends (`ThreadStartParams.sessionStartSource` is `startup | clear`).

`SessionStart` runs at the start of a turn, not at TUI startup or `thread/start`. A TUI that opens and takes no turn gets no context until its first message. That is enough, because the context is only needed by a turn.

Auto compaction in the middle of a turn was not checked, because the stand-in could not trigger it. Pending live verification after 2026-12-11: in a manager terminal with an approved plan, run a long turn until Codex compacts automatically, then check the rollout transcript (or a logging hook added next to Cezar's) for a `SessionStart` with `source: "compact"` before the model's next request in that turn.

### 4. Does a proxy-sent response close the TUI's question dialog?

Not verified without the TUI. The daemon accepted a response from the client connection and emitted `serverRequest/resolved`, and the turn continued with the answer. Whether the TUI's `request_user_input` overlay closes on `serverRequest/resolved` needs a running TUI.

Pending live verification after 2026-12-11: open the Codex manager terminal through Cezar, switch it to Plan mode (`/plan` or Shift+Tab), ask it to call `request_user_input`, answer the card in the cockpit, and check that the TUI's question dialog closes and the turn continues. If the dialog stays open, a late TUI answer is still forwarded. The daemon has already resolved that request, so it should ignore the late answer. Check that too.

### 5. Does adding hook groups trigger Codex's hook-review prompt?

Yes. Codex keys trust per hook as `<hooks.json path>:<event>:<group index>:<hook index>` and stores `hooks.state."<key>".trusted_hash` in `config.toml`. With the existing `SessionStart` hook trusted, adding the `PreToolUse` and `Stop` groups produced this `hooks/list` output:

```
pre_tool_use:0:0 request_user_input untrusted
session_start:0:0 None trusted
stop:0:0 None untrusted
```

The TUI shows "N hooks need review before they can run" (`tui/src/startup_hooks_review.rs`) at the next launch. Until the client approves them, the two new hooks do not run, so both checks allow. Task 12's docs must tell the client to approve the new hooks once. A change to any hook command, such as a moved Cezar install, also makes that hook `modified` and asks again.

## Known gaps

- Auto compaction in the middle of a turn is unverified (question 3). The turn-end reason carries the mode line either way.
- Whether the TUI closes its dialog after a proxy answer is unverified (question 4).
- Mirroring is in memory in the cockpit. After a cockpit restart, the open card expires and the TUI dialog is the only way to answer.
- A secret question (`isSecret`) is never mirrored, so it cannot reach a phone; the proxy logs one warning line naming why. Long headers, single options and free-form questions are mirrored (`codexTerminalQuestionsOf`); background runs keep their stricter task-card mapping.
- With no local cockpit origin, the proxy mirrors nothing and the question is answered in the TUI only.
