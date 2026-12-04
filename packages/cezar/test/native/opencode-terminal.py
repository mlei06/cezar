"""Opt-in OpenCode 2.3.2 probe. Run python3 packages/cezar/test/native/opencode-terminal.py --run.

Linux with unprivileged user/network namespaces, ip, tmux, Git and OpenCode.
The real TUI and its background service use a fresh home and a network namespace
with loopback only. A local model fixture reports markers received in the request.
For pause, restart and replay, use --run --rollback PATH_TO_PREVIOUS_DIST_INDEX_JS.
"""
import base64
import json
import os
import re
import runpy
import shlex
import select
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


def wait_for(label, check):
    deadline = time.monotonic() + 15
    while time.monotonic() < deadline:
        value = check()
        if value:
            return value
        time.sleep(0.05)
    raise RuntimeError("Timed out waiting for " + label)


class Model(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        request = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        content = json.dumps(request['messages'])
        self.server.requests.append(content)
        # OpenCode also asks the provider to title new sessions. Only the agent turn offers tools.
        if hasattr(self.server, 'primary_requests') and request.get('tools'):
            self.server.primary_requests.append(content)
            if request['messages'][-1].get('content') == getattr(self.server, 'hold_prompt', None) and hasattr(self.server, 'finish_turn'):
                self.server.finish_turn.wait(40)
        reply = 'Fixture reply'
        if 'ORIOLE' in content:
            reply += ' with role'
        if 'TANAGER' in content:
            reply += ' and skill'
        if 'You MUST summarize the conversation' in content:
            reply = ('## Objective\n- Check compaction.\n## Requirements\n- (none)\n'
                     '## Decisions\n- (none)\n## Work State\n### Completed\n- Checked prompt.\n'
                     '### Active\n- (none)\n### Blocked\n- (none)\n## Next Move\n1. Check the role.\n'
                     '## Relevant Files\n- (none)\n## Important Context\n- (none)')
        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream')
        self.end_headers()
        chunks = [({'role': 'assistant', 'content': reply}, None), ({}, 'stop')]
        if request['messages'][-1].get('content') == 'Use the scoped Cezar command now':
            paths = re.findall(r"'([^']+?/[0-9a-f-]+-cez-manager)'", content)
            tools = [t['function'] for t in request.get('tools', [])]
            shell = next(t for t in tools if t['name'] in ('bash', 'shell'))
            command = shlex.quote(paths[-1]) + ' records --project sales --brief >/dev/null && echo NATIVE_CEZAR_TOOL_OK'
            arguments = {'command': command, 'description': 'Read the scoped sales brief'}
            chunks = [({'role': 'assistant', 'tool_calls': [{'index': 0, 'id': 'call_verify', 'type': 'function',
                        'function': {'name': shell['name'], 'arguments': json.dumps(arguments)}}]}, None), ({}, 'tool_calls')]
        elif request['messages'][-1].get('role') == 'tool' and 'NATIVE_CEZAR_TOOL_OK' in str(request['messages'][-1]):
            chunks[0] = ({'role': 'assistant', 'content': 'Scoped command ran successfully'}, None)
        for delta, reason in chunks:
            chunk = {'id': 'chatcmpl-fixture', 'object': 'chat.completion.chunk',
                     'created': 1, 'model': 'fixture',
                     'choices': [{'index': 0, 'delta': delta, 'finish_reason': reason}]}
            self.wfile.write(('data: ' + json.dumps(chunk) + '\n\n').encode())
        self.wfile.write(b'data: [DONE]\n\n')


def probe(root, model, mode=None, previous=None):
    project = root / 'project'
    project.mkdir()
    env = {'PATH': os.environ['PATH'], 'TERM': 'xterm-256color', 'SHELL': '/bin/sh',
           'HOME': str(root / 'home'), 'CEZ_OPENCODE_PROBE': str(root), 'LANG': 'C.UTF-8',
           'TMPDIR': str(root / 'run'), 'OPENCODE_DISABLE_AUTOUPDATE': '1'}
    for key in ('CONFIG_HOME', 'DATA_HOME', 'STATE_HOME', 'CACHE_HOME', 'RUNTIME_DIR'):
        env['XDG_' + key] = str(root / key.lower())
    for key in ('HOME', 'TMPDIR', 'XDG_RUNTIME_DIR'):
        Path(env[key]).mkdir(mode=0o700)

    def run(*args):
        return subprocess.check_output(args, env=env, cwd=project, text=True, timeout=15).strip()

    def tmux(*args):
        return run('tmux', '-S', str(root / 'socket'), *args)

    def api(operation, session=None, body=None, **params):
        args = ['opencode', 'api', operation]
        if session:
            params['sessionID'] = session
        for name, value in params.items():
            args += ['--param', name + '=' + value]
        if body is not None:
            args += ['--data', json.dumps(body)]
        response = run(*args)
        return json.loads(response)['data'] if response else None

    def screen(pane):
        return tmux('capture-pane', '-pt', 'probe:' + pane)

    def visible(pane, text):
        return wait_for(text, lambda: text in screen(pane))

    def type_text(pane, text):
        tmux('send-keys', '-t', 'probe:' + pane, '-l', text)

    def enter(pane):
        tmux('send-keys', '-t', 'probe:' + pane, 'Enter')

    def bindings():
        path = root / 'bound.jsonl'
        if not path.exists():
            return []
        return [json.loads(line)['sessionID'] for line in path.read_text().splitlines()]

    def sessions():
        return api('session.list', directory=str(project))

    def messages(sid):
        return api('session.message.list', sid)

    config = Path(env['XDG_CONFIG_HOME']) / 'opencode'
    config.mkdir(parents=True)
    # A release-notes dialog can otherwise open after the editor is already visible.
    (config / 'cli.json').write_text(json.dumps({'highlights': False}))
    provider = {'name': 'Local fixture', 'package': '@ai-sdk/openai-compatible',
                'settings': {'baseURL': f'http://127.0.0.1:{model.server_port}/v1', 'apiKey': 'fixture'},
                'models': {'fixture': {'name': 'Fixture', 'limit': {'context': 32000, 'output': 1000}}}}
    (config / 'opencode.json').write_text(json.dumps({
        'model': 'fixture/fixture', 'update': 'disable', 'providers': {'fixture': provider}}))
    run('git', 'init', '-q')
    skill = project / '.agents/skills/fixture-lookup'
    skill.mkdir(parents=True)
    (skill / 'SKILL.md').write_text('---\nname: fixture-lookup\ndescription: Look up the fixture.\n'
                                    '---\nThe skill body contains TANAGER.\n')

    print(run('opencode', '--version'), flush=True)
    try:
        if mode in ('--cockpit', '--built-cockpit', '--rollback'):
            sessions()  # Start the native service before Cezar installs its project hook.
            cockpit_probe = runpy.run_path(str(Path(__file__).with_name('opencode-cockpit.py')))['cockpit_probe']
            cockpit_probe(root, project, env, model, built=mode == '--built-cockpit', previous=previous)
            return
        if mode == '--reset':
            reset_probe = runpy.run_path(str(Path(__file__).with_name('opencode-reset.py')))['reset_probe']
            reset_probe(root, project, model, tmux, visible, type_text, enter, sessions, wait_for, api, screen)
            return
        tmux('new-session', '-d', '-s', 'probe', '-n', 'bare', '-x', '130', '-y', '40', 'opencode')
        visible('bare', 'Ask anything')
        assert not sessions() and not api('session.active')
        print('Plain bare launch has no addressable initial session.', flush=True)

        tmux('kill-session', '-t', 'probe')
        plugin = project / '.opencode/plugins/cezar-terminal-probe'
        plugin.mkdir(parents=True)
        shutil.copyfile(Path(__file__).with_name('opencode-probe-tui.mjs'), plugin / 'tui.js')
        tmux('new-session', '-d', '-s', 'probe', '-n', 'bare', '-x', '130', '-y', '40', 'opencode')
        visible('bare', 'Bound fixture')
        sid = wait_for('TUI owner registration', bindings)[0]
        assert len(sessions()) == 1 and not messages(sid)
        assert api('experimental.session.instructions.entry.list', sid)[0]['value'] == 'Role marker ORIOLE'

        tmux('new-window', '-d', '-n', 'sibling', 'opencode')
        visible('sibling', 'Ask anything')
        assert len(bindings()) == 1
        type_text('sibling', '/skills')
        visible('sibling', '/skills       Skills')
        enter('sibling')
        visible('sibling', 'fixture-lookup')
        tmux('send-keys', '-t', 'probe:sibling', 'Escape')
        print('Project TUI plugin bound one session. The sibling also sees the project skill.', flush=True)

        # The server authenticates /api/event. Keep its disposable password in this process.
        service = json.loads((Path(env['XDG_STATE_HOME']) / 'opencode/service.json').read_text())
        auth = base64.b64encode(('opencode:' + service['password']).encode()).decode()
        stream = urllib.request.urlopen(urllib.request.Request(service['url'] + '/api/event',
                                        headers={'Authorization': 'Basic ' + auth}), timeout=20)
        received = []

        def listen():
            try:
                for line in stream:
                    if line.startswith(b'data: '):
                        received.append(json.loads(line[6:]))
            finally:
                stream.close()

        threading.Thread(target=listen, daemon=True).start()
        type_text('bare', 'unsent local fixture draft')
        visible('bare', 'unsent local fixture draft')
        operation = {'id': 'msg_cezar_probe', 'text': 'What is the current role?'}
        receipt = api('session.prompt', sid, operation)
        assert (receipt['id'], receipt['sessionID']) == (operation['id'], sid)
        visible('bare', 'Fixture reply with role')
        assert 'unsent local fixture draft' in screen('bare')
        wait_for('session-scoped text delta', lambda: any(
            e['type'] == 'session.text.delta' and e['data'].get('sessionID') == sid for e in received))
        wait_for('turn completion', lambda: any(
            e['type'] == 'session.execution.succeeded' and e['data'].get('sessionID') == sid for e in received))
        api('session.prompt', sid, operation)
        assert sum(m['id'] == operation['id'] for m in messages(sid)) == 1
        print('Structured receipt, text event, reply, intact draft and replayed input ID verified.', flush=True)

        tmux('send-keys', '-t', 'probe:bare', 'C-u')
        type_text('bare', '/new')
        visible('bare', '/new          New session')
        enter('bare')
        wait_for('fresh bound session', lambda: len(bindings()) == 2)
        fresh = bindings()[1]
        assert fresh != sid and not messages(fresh)
        type_text('bare', '/skills')
        visible('bare', '/skills       Skills')
        enter('bare')
        visible('bare', 'fixture-lookup')
        type_text('bare', 'fixture-lookup')
        wait_for('filtered skill picker', lambda: 'OpenCode itself' not in screen('bare'))
        enter('bare')
        visible('bare', '@fixture-lookup')
        enter('bare')
        visible('bare', 'Fixture reply with role and skill')
        print('First native skill after /new reached the provider with the replacement role.', flush=True)

        gate = root / 'hold-navigation'
        gate.touch()
        type_text('bare', '/new')
        visible('bare', '/new          New session')
        enter('bare')
        visible('bare', 'Ask anything')
        type_text('bare', 'draft during reset')
        visible('bare', 'draft during reset')
        gate.unlink()
        wait_for('racing navigation', lambda: len(bindings()) == 3)
        api('session.prompt', bindings()[2], {'text': 'Confirm the new foreground route'})
        visible('bare', 'Confirm the new foreground route')
        visible('bare', 'Fixture reply with role')
        draft_survived = 'draft during reset' in screen('bare')
        print('Draft typed before reset rebind:', 'preserved' if draft_survived else 'LOST (rollout blocker)', flush=True)

        assert not draft_survived, 'Unsafe navigation control no longer reproduced'
        tmux('new-window', '-d', '-n', 'observer', 'env', 'CEZ_OPENCODE_OBSERVE=1', 'opencode')
        visible('observer', 'Ask anything')

        def foreground():
            path = root / 'foreground.jsonl'
            if path.exists():
                lines = path.read_bytes().split(b'\n')[:-1]
                if lines:
                    return json.loads(lines[-1])

        def created(session):
            return any(e['type'] == 'session.created' and e['data']['sessionID'] == session
                       for e in received)

        def observe_native_input(text, previous):
            wait_for('home route', lambda: foreground() == {'type': 'home'})
            before = {s['id'] for s in sessions()}
            type_text('observer', text)
            visible('observer', text)
            assert {s['id'] for s in sessions()} == before
            enter('observer')
            def current():
                route = foreground()
                if route and route['type'] == 'session':
                    return route.get('sessionID')
            session = wait_for('own foreground session', current)
            assert session not in before and session != previous
            wait_for('native session.created', lambda: created(session))
            # Hold role installation until the first provider request to force the ordering race.
            request = wait_for('first provider input', lambda: next(
                (r for r in model.requests if text in r), None))
            assert 'ORIOLE' not in request
            wait_for('verbatim first native input', lambda: any(m.get('text') == text for m in messages(session)))
            api('experimental.session.instructions.entry.put', session, {'value': 'Role marker ORIOLE'},
                key='fixture-role')
            visible('observer', 'Fixture reply')
            return session

        observed = observe_native_input('first native composer text', None)
        type_text('observer', '/new')
        visible('observer', '/new          New session')
        enter('observer')
        visible('observer', 'Ask anything')
        replacement = observe_native_input('draft during native reset', observed)
        api('session.prompt', replacement, {'text': 'Follow up on the observed native route'})
        visible('observer', 'Fixture reply with role')
        print('Observed native startup and /new: exact first drafts reached the provider. '
              'A delayed session.created role missed both first inputs and reached the follow-up.', flush=True)

        driver = Path(__file__).resolve().with_name('opencode-managed.ts')
        tsx = driver.parents[4] / 'node_modules/tsx/dist/loader.mjs'
        manager = subprocess.Popen(['node', '--import', str(tsx), str(driver)], cwd=project, env=env,
                                   stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)

        def read_result():
            assert select.select([manager.stdout], [], [], 20)[0], 'Timed out waiting for the managed adapter'
            return json.loads(manager.stdout.readline())

        def managed_action(action):
            manager.stdin.write(json.dumps(action) + '\n')
            manager.stdin.flush()
            return read_result()

        managed = read_result()
        mid = managed['sessionId']
        wait_for('managed session.created', lambda: created(mid))
        assert not managed_action('messages')['value']
        command = managed['program']
        tmux('new-window', '-d', '-n', 'managed', 'env',
             *[f'{key}={value}' for key, value in managed['env'].items()], command['file'], *command['args'])
        visible('managed', 'Managed fixture')
        type_text('managed', 'managed private draft')
        visible('managed', 'managed private draft')
        prompt = {'id': 'cockpit-message-1', 'text': 'First managed input'}
        admitted = managed_action(prompt)
        assert 'value' in admitted, admitted
        assert managed_action(prompt) == admitted
        visible('managed', 'Fixture reply with role')
        assert 'managed private draft' in screen('managed')
        native_rows = managed_action('messages')['value']
        assert sum(r['id'] == admitted['value'] and r['text'] == prompt['text'] for r in native_rows) == 1
        assert any(r['kind'] == 'assistant' and r['text'] == 'Fixture reply with role' for r in native_rows)
        managed_requests = [r for r in model.requests if 'First managed input' in r]
        assert managed_requests and 'ORIOLE' in managed_requests[0]
        assert all('managed private draft' not in r for r in model.requests)
        print('Managed --session first input reached its own TUI and preserved the draft.', flush=True)
        tmux('send-keys', '-t', 'probe:managed', 'C-u')
        type_text('managed', '/compact')
        visible('managed', '/compact      Compact session')
        enter('managed')
        wait_for('native compaction', lambda: any(m['type'] == 'compaction' and m['status'] == 'completed'
                                                   for m in messages(mid)))
        api('session.prompt', mid, {'text': 'Follow up after compaction'})
        visible('managed', 'Follow up after compaction')
        def compacted_reply():
            rows = messages(mid)
            followup = next((i for i, m in enumerate(rows) if m.get('text') == 'Follow up after compaction'), 0)
            return any(m['type'] == 'assistant' and any(part.get('text') == 'Fixture reply with role'
                       for part in m['content']) for m in rows[:followup])
        wait_for('role supplied after compaction', compacted_reply)
        print('Native compaction completed on the same session with the role intact.', flush=True)

        type_text('managed', '/new')
        visible('managed', '/new          New session')
        enter('managed')
        visible('managed', 'Ask anything')
        refused = {'id': 'must-stay-queued', 'text': 'Never send this after reset'}
        assert 'foreground' in managed_action(refused)['error']
        tmux('kill-window', '-t', 'probe:managed')
        assert 'error' in managed_action(refused)
        assert all(refused['text'] not in r for r in model.requests)
        manager.stdin.close()
        assert manager.wait(timeout=10) == 0
        print('Managed adapter reconciled one input ID and reply, then refused delivery after /new and exit.', flush=True)
        offline = api('session.prompt', mid, {'id': 'msg_fixture_offline', 'text': 'Accepted while closed',
                                              'resume': False})
        assert offline['id'] == 'msg_fixture_offline'
        print('A closed TUI still returns an API admission receipt from the background service.', flush=True)
        runpy.run_path(str(Path(__file__).with_name('opencode-cockpit.py')))['cockpit_probe'](root, project, env, model)
    finally:
        subprocess.run(['tmux', '-S', str(root / 'socket'), 'kill-server'], cwd=project, env=env,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=10)
        subprocess.run(['opencode', 'service', 'stop'], cwd=project, env=env,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=10)


if __name__ == '__main__':
    options = sys.argv[2:]
    mode = options[0] if options else None
    previous = None
    if mode == '--rollback' and len(options) == 2 and Path(options[1]).is_file():
        previous = Path(options[1]).resolve()
    elif options not in ([], ['--reset'], ['--cockpit'], ['--built-cockpit']):
        sys.exit(__doc__)
    if sys.argv[1:2] == ['--run']:
        os.execvp('unshare', ['unshare', '-Urn', sys.executable, str(Path(__file__).resolve()), '--isolated', *options])
    if sys.argv[1:2] != ['--isolated'] or [name for _, name in socket.if_nameindex()] != ['lo']:
        sys.exit(__doc__)
    subprocess.run(['ip', 'link', 'set', 'lo', 'up'], check=True)
    with tempfile.TemporaryDirectory(prefix='cezar-opencode-') as tmp, ThreadingHTTPServer(('127.0.0.1', 0), Model) as model:
        threading.Thread(target=model.serve_forever, daemon=True).start()
        model.requests = []
        probe(Path(tmp), model, mode, previous)
