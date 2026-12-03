"""Opt-in Linux probe: python3 packages/cezar/test/native/claude-terminal.py --run

Runs the installed Claude TUI in a private tmux server, trusted disposable Git
root and fresh Claude home. Only the Messages API is simulated, on loopback.
Tests whether native hook wakes preserve a draft and how they are attributed.
"""
import json
import os
import re
import shlex
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from uuid import uuid4


def inbox(command, ticket, owner):
    # Drain is replayable. Acknowledgement covers only the item named by this ticket.
    with sqlite3.connect("guard.db") as db:
        db.execute("BEGIN IMMEDIATE")
        row = db.execute("""SELECT items.id, items.body, tickets.presented FROM tickets
            JOIN owners ON owners.session = tickets.session AND owners.generation = tickets.generation
            JOIN items ON items.id = tickets.item WHERE tickets.token = ? AND owners.generation = ?
            AND items.acknowledged = 0""", (ticket, owner)).fetchone()
        if not row:
            return 1
        if command == "drain":
            db.execute("UPDATE tickets SET presented = 1 WHERE token = ?", (ticket,))
            print("DRAINED " + row[1])
        elif command == "ack":
            if not row[2]:
                return 1
            db.execute("UPDATE items SET acknowledged = 1 WHERE id = ?", (row[0],))
            print("ACKNOWLEDGED")
        return 0


def hook(mode):
    event = json.load(sys.stdin)
    session = event["session_id"]
    selected = {key: event.get(key) for key in (
        "session_id", "transcript_path", "source", "hook_event_name", "prompt",
    )}
    log = Path("events.jsonl")
    with log.open("a") as out:
        out.write(json.dumps(dict(selected, mode=mode)) + "\n")
    if mode == "record" and event["hook_event_name"] == "SessionStart":
        context = f"Fixture charter {event['source']} {Path('marker').read_text()}"
        with sqlite3.connect("guard.db") as db:
            generation = uuid4().hex
            db.execute("REPLACE INTO owners VALUES (1, ?, ?)", (session, generation))
        context += " FixtureOwner=" + generation
        print(json.dumps({"hookSpecificOutput": {
            "hookEventName": "SessionStart", "additionalContext": context,
        }}))
    if mode == "guarded-wake":
        generation = None
        for _ in range(1500):
            with sqlite3.connect("guard.db") as db:
                db.execute("BEGIN IMMEDIATE")
                owner = db.execute("SELECT session, generation FROM owners").fetchone()
                if generation is None and owner and owner[0] == session:
                    generation = owner[1]
                    Path(f"armed-{generation}-{os.getpid()}").touch()
                if generation:
                    ticket = db.execute("""SELECT token FROM tickets
                        WHERE session = ? AND generation = ? AND ready = 1 AND announced = 0""",
                        (session, generation)).fetchone()
                    if ticket:
                        if owner != (session, generation):
                            Path("rejected-" + ticket[0]).touch()
                            return 0
                        db.execute("UPDATE tickets SET announced = 1 WHERE token = ?", ticket)
                        print("FixtureTicket=" + ticket[0], file=sys.stderr)
                        return 2
            time.sleep(0.1)
    if mode == "wake":
        door = Path("inbox-" + session)
        for _ in range(1500):
            try:
                claimed = door.rename(f"{door}.{os.getpid()}")
            except FileNotFoundError:
                time.sleep(0.1)
                continue
            print(claimed.read_text(), file=sys.stderr)
            return 2
    return 0


class Messages(BaseHTTPRequestHandler):
    """Emit a fixed, recognizable reply containing only observed marker labels."""

    def log_message(self, *_):
        pass

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))) or b"{}")
        if "/messages" not in self.path or "count_tokens" in self.path:
            data, content_type = b'{"input_tokens":100}', "application/json"
        else:
            text = json.dumps(body.get("messages", []))
            labels = [label for label, marker in self.server.markers.items() if marker in text]
            self.server.observed.append(labels)
            reply = "fixture-reply " + " ".join(labels)
            message = {
                "id": "msg_" + uuid4().hex, "role": "assistant", "type": "message",
                "model": body["model"], "content": [], "stop_reason": None, "stop_sequence": None,
                "usage": {"input_tokens": 64, "output_tokens": 8},
            }
            last = json.dumps(body["messages"][-1]["content"])
            owners = re.findall(r"FixtureOwner=([0-9a-f]{32})", text)
            tickets = re.findall(r"FixtureTicket=([0-9a-f]{32})", text)
            tool = None
            if owners and tickets and ("FixtureTicket=" in last or "DRAINED " in last):
                action = "ack" if "DRAINED " in last else "drain"
                tool = {"id": "toolu_" + uuid4().hex, "type": "tool_use", "name": "Bash",
                        "input": {"command": f"python3 fixture.py {action} {tickets[-1]} {owners[-1]}"}}
            if hasattr(self.server, "cockpit_response"):
                reply, tool = self.server.cockpit_response(body)
                if tool:
                    tool = {"id": "toolu_" + uuid4().hex, "type": "tool_use", "name": "Bash", "input": {"command": tool}}
            if body.get("stream"):
                events = [
                    ("message_start", {"message": message}),
                    ("content_block_start", {"index": 0, "content_block": {"type": "text", "text": ""}}),
                    ("content_block_delta", {"index": 0, "delta": {"type": "text_delta", "text": reply}}),
                    ("content_block_stop", {"index": 0}),
                    ("message_delta", {"delta": {"stop_reason": "end_turn"}, "usage": {"output_tokens": 8}}),
                    ("message_stop", {}),
                ]
                if tool:
                    events[1] = ("content_block_start", {"index": 0, "content_block": dict(tool, input={})})
                    events[2] = ("content_block_delta", {"index": 0, "delta": {"type": "input_json_delta",
                                 "partial_json": json.dumps(tool["input"])}})
                    events[4][1]["delta"]["stop_reason"] = "tool_use"
                data = "".join(
                    f"event: {name}\ndata: {json.dumps(dict(payload, type=name))}\n\n"
                    for name, payload in events
                ).encode()
                content_type = "text/event-stream"
            else:
                message.update(content=[{"type": "text", "text": reply}], stop_reason="end_turn")
                data, content_type = json.dumps(message).encode(), "application/json"
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


def until(description, read):
    deadline = time.monotonic() + 25
    while time.monotonic() < deadline:
        value = read()
        if value:
            return value
        time.sleep(0.1)
    raise RuntimeError("Timed out waiting for " + description)


def rows(path):
    if not path.exists():
        return []
    # The TUI may be in the middle of appending a record.
    return [json.loads(line) for line in path.read_bytes().split(b"\n")[:-1] if line]


def probe(root, api):
    project = root / "project"
    project.mkdir()
    shutil.copyfile(__file__, project / "fixture.py")
    db = sqlite3.connect(project / "guard.db", isolation_level=None)
    db.executescript("""
        CREATE TABLE owners (slot INTEGER PRIMARY KEY, session TEXT, generation TEXT);
        CREATE TABLE items (id INTEGER PRIMARY KEY, body TEXT, acknowledged INTEGER DEFAULT 0);
        CREATE TABLE tickets (token TEXT PRIMARY KEY, session TEXT, generation TEXT,
                              item INTEGER, ready INTEGER DEFAULT 0, announced INTEGER DEFAULT 0,
                              presented INTEGER DEFAULT 0);
    """)
    subprocess.run(["git", "init", "-q", project], check=True)
    config = root / "config"
    config.mkdir()
    home = root / "home"
    home.mkdir()
    claude = shutil.which("claude")
    if not claude:
        raise RuntimeError("Install Claude Code to run this probe")
    marker = uuid4().hex
    draft = "draft-" + uuid4().hex
    (project / "marker").write_text(marker)
    api.markers = {s: f"Fixture charter {s} {marker}" for s in ["startup", "clear", "compact", "resume"]}
    api.markers.update(idle="wake-idle-" + marker, editing="wake-editing-" + marker,
                       retired="retired-" + marker, guarded="guarded-" + marker, skill="skill-" + marker, draft=draft)
    api.observed = []
    skill = project / ".claude/skills/fixture-native"
    skill.mkdir(parents=True)
    (skill / "SKILL.md").write_text(
        "---\nname: fixture-native\ndescription: Native qualification fixture\n---\n"
        + api.markers["skill"] + "\n"
    )
    command = shlex.join([sys.executable, str(Path(__file__).resolve()), "hook"])
    record = {"type": "command", "command": command + " record"}
    wake = {"type": "command", "command": command + " wake", "asyncRewake": True, "timeout": 180}
    guard = dict(wake, command=command + " guarded-wake")
    (project / ".claude/settings.json").write_text(json.dumps({
        "permissions": {"allow": ["Bash(python3 fixture.py *)"]},
        "hooks": {"SessionStart": [{"hooks": [record, wake, guard]}],
                  "Stop": [{"hooks": [wake, guard]}], "UserPromptSubmit": [{"hooks": [record]}]},
    }))
    key = "probe-local-only"
    (config / ".claude.json").write_text(json.dumps({
        "hasCompletedOnboarding": True, "theme": "dark", "lastOnboardingVersion": "2.1.333",
        "customApiKeyResponses": {"approved": [key]},
        "projects": {str(project): {"hasTrustDialogAccepted": True}},
    }))
    env = {
        "PATH": os.pathsep.join([str(Path(claude).parent), "/usr/local/bin", "/usr/bin", "/bin"]),
        "HOME": str(home), "CLAUDE_CONFIG_DIR": str(config), "TERM": "xterm-256color",
        "LC_ALL": "C.UTF-8", "ANTHROPIC_API_KEY": key, "ANTHROPIC_BASE_URL": f"http://127.0.0.1:{api.server_port}",
        "HTTP_PROXY": "http://127.0.0.1:1", "HTTPS_PROXY": "http://127.0.0.1:1", "NO_PROXY": "127.0.0.1,localhost",
        "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC": "1", "DISABLE_AUTOUPDATER": "1",
    }

    def run(*args):
        return subprocess.check_output(args, cwd=project, env=env, text=True)

    def mux(*args):
        return run("tmux", "-S", str(root / "mux"), "-f", "/dev/null", *args)

    def start(*args):
        mux("new-session", "-d", "-s", "probe", "-x", "160", "-y", "42", "-c", str(project),
            shlex.join(["claude", *args]))

    def screen():
        return mux("capture-pane", "-p", "-t", "probe")

    def type_line(line):
        mux("send-keys", "-t", "probe", "-l", line)
        until("native composer " + line, lambda: line in screen())
        mux("send-keys", "-t", "probe", "Enter")

    def registration(source):
        return until(source + " registration", lambda: next(
            (e for e in rows(project / "events.jsonl") if e.get("source") == source and e["mode"] == "record"), None
        ))

    def endpoint(sid):
        return until("editable terminal identity", lambda: next(
            (a for a in json.loads(run("claude", "agents", "--json"))
             if a["sessionId"] == sid and a["kind"] == "interactive" and a["cwd"] == str(project)), None
        ))

    def check_reply(event, label):
        path = Path(event["transcript_path"])
        assert path.is_relative_to(config) and path.stem == event["session_id"]
        def reply_visible():
            for row in reversed(rows(path)):
                if row.get("type") == "assistant" and row.get("sessionId") == event["session_id"]:
                    for block in row["message"]["content"]:
                        response = block.get("text", "")
                        if label in response.split() and response in screen():
                            return row
        return until(label + " in transcript and TUI", reply_visible)

    def ring(event, label, addressed_session=None):
        sid = addressed_session or event["session_id"]
        (project / ("inbox-" + sid)).write_text(api.markers[label])
        reply = check_reply(event, label)
        transcript = rows(Path(event["transcript_path"]))
        notes = [r for r in transcript if r.get("type") == "user"
                 and api.markers[label] in str(r["message"]["content"])]
        assert len(notes) == 1 and "Stop hook feedback" in notes[0]["message"]["content"]
        assert "Stop hook feedback" in screen() and api.markers[label] not in screen()
        return {"notification": notes[0]["uuid"], "reply": reply["uuid"]}

    def issue(event):
        session = event["session_id"]
        generation, = db.execute("SELECT generation FROM owners WHERE session = ?", (session,)).fetchone()
        until("parked owner hook", lambda: list(project.glob("armed-" + generation + "-*")))
        token = uuid4().hex
        db.execute("INSERT INTO tickets (token,session,generation,item) VALUES (?,?,?,1)",
                   (token, session, generation))
        return token, generation

    try:
        version = run("claude", "--version").strip()
        start()
        initial = registration("startup")
        first = endpoint(initial["session_id"])
        idle = ring(initial, "idle")
        assert any({"startup", "idle"} <= set(labels) for labels in api.observed)
        mux("send-keys", "-t", "probe", "-l", draft)
        until("private draft", lambda: draft in screen())
        editing = ring(initial, "editing")
        assert draft in screen() and all("draft" not in labels for labels in api.observed)
        assert not any(draft in str(row) for row in rows(Path(initial["transcript_path"])))
        mux("send-keys", "-t", "probe", "C-u")
        until("discard fixture draft", lambda: draft not in screen())
        db.execute("INSERT INTO items (id,body) VALUES (1,?)", (api.markers["guarded"],))
        old_token, old_owner = issue(initial)
        type_line("/clear")
        cleared = registration("clear")
        second = endpoint(cleared["session_id"])
        assert initial["session_id"] != cleared["session_id"] and first["pid"] == second["pid"]
        type_line("/fixture-native")
        check_reply(cleared, "skill")
        assert any({"clear", "skill"} <= set(labels) for labels in api.observed)
        # Characterize 2.1.333: an old parked hook can wake the replacement
        # conversation. Never put a real inbox body in hook stderr.
        stale = ring(cleared, "retired", addressed_session=initial["session_id"])
        mux("send-keys", "-t", "probe", "-l", draft)
        until("replacement private draft", lambda: draft in screen())
        db.execute("UPDATE tickets SET ready = 1 WHERE token = ?", (old_token,))
        until("stale parked generation stood down", lambda: (project / ("rejected-" + old_token)).exists())
        current_token, current_owner = issue(cleared)
        for action, ticket, owner in [
            ("drain", old_token, old_owner), ("ack", old_token, old_owner),
            ("drain", old_token, current_owner), ("ack", old_token, current_owner),
            ("ack", current_token, current_owner),
        ]:
            denied = subprocess.run([sys.executable, "fixture.py", action, ticket, owner],
                                    cwd=project, capture_output=True)
            assert denied.returncode == 1 and not denied.stdout
        assert db.execute("SELECT acknowledged FROM items").fetchone() == (0,)
        assert all("guarded" not in labels for labels in api.observed)
        db.execute("UPDATE tickets SET ready = 1 WHERE token = ?", (current_token,))
        handled = check_reply(cleared, "guarded")
        assert db.execute("SELECT acknowledged FROM items").fetchone() == (1,)
        transcript = rows(Path(cleared["transcript_path"]))
        assert not any(old_token in str(row) or draft in str(row) for row in transcript)
        notices = [r for r in transcript if r.get("type") == "user" and
                   "Stop hook feedback" in str(r["message"]["content"]) and
                   "FixtureTicket=" + current_token in str(r["message"]["content"])]
        assert len(notices) == 1 and api.markers["guarded"] not in str(notices[0])
        assert draft in screen() and all("draft" not in labels for labels in api.observed)
        mux("send-keys", "-t", "probe", "C-u")
        until("discard replacement draft", lambda: draft not in screen())
        type_line("/compact")
        compact = registration("compact")
        assert compact["transcript_path"] == cleared["transcript_path"]
        type_line("Check charter")
        check_reply(compact, "compact")
        mux("respawn-pane", "-k", "-t", "probe", "-c", str(project),
            shlex.join(["claude", "--resume", cleared["session_id"]]))
        resumed = registration("resume")
        assert resumed["transcript_path"] == cleared["transcript_path"]
        assert endpoint(resumed["session_id"])["pid"] != second["pid"]
        type_line("Check resumed charter")
        check_reply(resumed, "resume")
        print(json.dumps({"version": version, "session": initial["session_id"], "afterClear": cleared["session_id"],
                          "idleWake": idle, "draftWake": editing, "nativeSkill": True,
                          "retiredWakeReachedReplacement": stale, "guardedWake": handled["uuid"],
                          "retiredDrainAndAckRefused": True, "currentAckWithDraft": True, "compact": True, "resume": True,
                          "provider": "loopback fixture"}, indent=2))
    finally:
        db.close()
        subprocess.run(["tmux", "-S", str(root / "mux"), "kill-server"],
                       env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


if __name__ == "__main__":
    if sys.argv[1:2] in (["drain"], ["ack"]):
        sys.exit(inbox(*sys.argv[1:]))
    if sys.argv[1:2] == ["hook"]:
        sys.exit(hook(sys.argv[2]))
    if sys.argv[1:] != ["--run"]:
        sys.exit(__doc__)
    with tempfile.TemporaryDirectory(prefix="cezar-claude-") as tmp:
        with ThreadingHTTPServer(("127.0.0.1", 0), Messages) as server:
            threading.Thread(target=server.serve_forever, daemon=True).start()
            try:
                probe(Path(tmp).resolve(), server)
            finally:
                server.shutdown()
