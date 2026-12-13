# OpenCode manager adapter

Tested version: OpenCode 2.3.2 (`~/.opencode/bin/opencode`), checked on 2026-12-06.

This note follows Firstmate's harness reference notes (`.agents/skills/harness-adapters/references/harness/*.md` at `23e5584714e6765cc223a1740d385d0e85f8ad8e`, MIT).

## Mechanism

OpenCode is outside the terminal-only managers design (spec `docs/superpowers/specs/2026-12-08-terminal-only-managers-design.md`, Non-goals). It gets no folder hook file, so a plain `opencode` in a manager's home stays ordinary. **Start** still opens an OpenCode manager terminal as described below, without `--add-dir` and without **Continue last conversation**.

The OpenCode manager runs in the shared background service. Cezar links a project server plugin, `<root>/.opencode/plugins/cezar-manager-session.ts`, to a copy of `opencode-admission-plugin.ts` in the manager's terminal folder (`openCodeResetHook`). The plugin talks to the owning cockpit over a private Unix socket. The socket's address is in `opencode-reset-socket.json`.

| Operation | Mechanism |
| --- | --- |
| Session start | Unchanged by this task. Cezar puts the role into the session's `cezar-manager` instructions entry (`PUT /api/experimental/session/:id/instructions/entries/cezar-manager`), and puts it again when a new session replaces the old one. |
| Question check | `ctx.tool.hook('execute.before')` for the `question` tool posts `/<sessionID>/question` to the socket. The cockpit runs `managerHookCheck` (`questionCheck`). On push back it answers 200 with the reason, and the hook throws it. OpenCode fails that tool call and gives the model `{"error":{"message":"<reason>"}}` as the tool result, so the question never reaches the client. |
| Turn-end check | `ctx.session.hook('experimental.idle')` posts `/<sessionID>/idle`. The cockpit runs `turnEndCheck` on the last assistant text since the latest user row. On push back the hook calls `ctx.session.synthetic({ sessionID, text: reason })`. That is the one bounded follow-up, because OpenCode cannot block a turn end. |
| Question mirroring | Not built for OpenCode. A question that passes the check is answered in the TUI only. |

The turn key is `sessionID:<latest user row id>` from the session's message list, which is the `{ sessionID, messageID, lastMessage }` payload that `hookAdapter('opencode')` reads. A synthetic message is a `synthetic` row, not a `user` row. So the follow-up does not start a new turn, and the per-turn budget in `escalation-check.ts` allows the next idle. The check is skipped when the idle event reports background work for the session, because then the turn has not really ended.

Both checks fail open. They allow when the socket pointer is missing or unreadable, the socket does not answer within 15 seconds, the session is not the screen's current session, there is no user row, or the plan files cannot be read. Only the owning cockpit answers on the socket. While it restarts, both checks allow.

### Departure from the plan

The plan said to send the follow-up "through the existing screen delivery" (the TUI bridge's `session.prompt`). Cezar uses `session.synthetic` from inside the idle hook instead, for three reasons:

- The idle hook runs inside OpenCode's session runner, before the runner decides the execution is complete. After the hook, the runner checks for new input and continues the same execution. That makes the follow-up part of the turn the check judged.
- The TUI bridge refuses delivery when the manager session is not in the foreground. It would also put the push back into cockpit chat as a client message.
- OpenCode's own goal plugin continues sessions the same way: `experimental.idle` followed by `session.synthetic`.

## Evidence

### Plugin API

`opencode-2.3.2` is a Bun single-file binary. `strings -n 6 ~/.opencode/bin/opencode` contains the plugin context that external plugins get:

- `tool.hook(name, handler)` with `"execute.before"` and `"execute.after"`. `execute.before` is wrapped so a thrown error becomes a `Tool.Error` with the thrown message. The trigger payload is `{ tool, sessionID, agent, messageID, id, input }`. `messageID` here is the assistant message that made the call, not the user prompt.
- `session.hook(name, handler, options)`. The binary triggers `prompt`, `context`, `compaction`, `generate`, `title`, `retry`, `fork`, `experimental.model.resolve`, `model.request`, `http.request`, `http.response`, `experimental.ws.handshake` and `experimental.idle`. The runner fires `experimental.idle` with `{ sessionID, background }` when a session has no more input and has run at least one step.
- `session.synthetic({ sessionID, text, ... })`, `session.prompt`, `session.interrupt` and others.

The public plugin guide (`https://opencode.ai/docs/build/plugins/server`) documents `execute.before` and `session.synthetic`. It does not document `experimental.idle`. The hook is experimental and can change in a later OpenCode release.

The question tool is named `question` (`var Us="question"` next to the `opencode.tool.question` plugin).

### Live run with a mock model

No paid model was called. The run used a disposable `HOME` and `XDG_*` folders under the session scratchpad, a disposable git project, and `opencode run --standalone`. It did not touch the running background service, `~/.cezar`, the cockpits or any real project. `OPENCODE_CONFIG_CONTENT` declared a local OpenAI-compatible provider:

```json
{"providers":{"mock":{"package":"@opencode/ai/providers/openai-compatible","settings":{"baseURL":"http://127.0.0.1:47932/v1","apiKey":"x"},"models":{"m":{"name":"M"}}}},"model":"mock/m","permission":{"skill":{"client-intake":"deny"}}}
```

A small Node server answered the first turn request with a `question` tool call, the next one with "Could you confirm the deploy target?", and a request whose last message contained `PUSHBACK` with "Resolved it myself.". A probe project plugin threw from `execute.before` on `question` and called `session.synthetic` once from `experimental.idle`. Command: `opencode run --standalone --model mock/m "Ship it"`.

Recorded:

- `execute.before` fired with `{"tool":"question","sessionID":"ses_…","messageID":"msg_…","agent":"build","id":"call_q1"}`. The TUI showed `Asked 1 question failed` / `Error: PROBE-DENY: ask nobody`. The next model request carried the tool result `{"error":{"type":"unknown","message":"PROBE-DENY: ask nobody"},"content":[]}`.
- `experimental.idle` fired with keys `sessionID` and `background` (`[]`) after the "Could you confirm…" reply. `session.synthetic` returned `{"type":"synthetic","payload":{"text":"PUSHBACK: …"},"delivery":"steer"}`. The model then got a request ending in a user message with the push back text, and `opencode run` printed "Resolved it myself." in the same run. `experimental.idle` fired a second time after that reply, and the probe allowed it.

A second run loaded Cezar's own `opencode-admission-plugin.ts` as the project plugin. Its pointer named a stand-in socket that pushed back once per kind. The socket saw `/<ses>/<msg>` (prompt admission), `/<ses>/question` and `/<ses>/idle` twice. The model got the push back as the `question` tool error, then as a user message after the first idle. The second idle was allowed and the run ended.

## Manager skills seen by workers

Task 8 found that OpenCode workers in `<root>/.ai/cezar/worktrees/*` see the manager skills that enrollment links into `<root>/.agents/skills`.

- **(a) A skill source only the manager sees: not available.** OpenCode 2.3.2 has a `skills` config field (extra skill folders or URLs). Config belongs to the server and project, not to a session. The manager shares the background service with the client's own sessions, and `OPENCODE_CLI_CONFIG_CONTENT` configures only the TUI. No CLI flag, environment variable or plugin API adds skills to one session.
- **(b) Hide them from workers: built.** OpenCode drops a skill from the model's `<available_skills>` list when the agent's permissions deny `skill` for that ID (`as=(L,e)=>L.filter(f=>ZS("skill",f.id,e).effect!=="deny")`). The `skill` tool also asks permission for the ID before it loads one. Cezar launches each task's worker on its own `opencode serve`. When the run has `CEZ_TASK_ID`, `opencode-server-runner.ts` merges `{"permission":{"skill":{"<manager skill>":"deny",…}}}` into `OPENCODE_CONFIG_CONTENT`, and adds the same denial to each built-in agent and each agent that config names (`opencodeHiddenSkillsConfig`). Manager background turns carry no `CEZ_TASK_ID` and keep the skills.

Evidence, on a private `opencode serve` with disposable `HOME`:

- `GET /api/agent` listed `{"action":"skill","resource":"client-intake","effect":"deny"}` in every agent's rules. A project `opencode.json` with `"permission":{"skill":{"*":"allow","other-skill":"deny"}}` kept its own rules, with the denial added after them. `OPENCODE_CONFIG_CONTENT` merges into the project config instead of replacing it.
- In the mock run above, the system prompt's `<available_skills>` listed `opencode` and `other-skill` but not `client-intake`.

## Known gaps

- `experimental.idle` is undocumented and experimental. If a later OpenCode drops or renames it, the turn-end check stops running. Nothing fails, and the question check still runs.
- The follow-up is a synthetic message. The TUI shows it as a system-style row, and cockpit chat does not show it.
- A question that passes the check is not mirrored to the cockpit or phone (spec section 11).
- A project agent that Cezar's config does not name (for example one defined only in `.opencode/agent/*.md`) can set its own `permission.skill` to `allow`. That outranks the top-level denial, so its worker sees the manager skills again. The read-only denial has the same limit.
- Rule precedence was read from the order of `GET /api/agent` (later rules after earlier ones) and from OpenCode's filter. A worker run with a project agent that allows skills was not tried with a model.
