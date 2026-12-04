"""Measure time to an editable Codex composer on Linux with a local provider and disposable profile.

Build the server and web app, then run: python3 packages/cezar/test/native/codex-startup.py --run
An optional positive pair count defaults to six. Both launches share the daemon, trust state and model.
Reports first visible keystroke and time until the project thread is also registered.
Add --cold-daemon to stop and verify the disposable native daemon before each measured launch.
Add --discover to let the interactive shell find the running cockpit from its registered instance.
Add --first-turn to submit a first keyboard request in a fresh manager after timing finishes.
Add --observer-first to connect a read-only Cezar observer to a fresh daemon before the first test message.
Add --clear to test the first cockpit request and a private keyboard draft after native /clear.
Add --idle to count responses while the draft is untouched. --entry accepts another built Cezar CLI.
"""
import argparse
import json
import os
import shlex
import shutil
import socket
import statistics
import subprocess
import sys
import tempfile
import threading
import time
import tomllib
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

CHECKOUT = Path(__file__).resolve().parents[4]


class Provider(BaseHTTPRequestHandler):
    def do_POST(self):
        self.server.model_calls += 1
        if not self.server.prompt:
            self.send_error(503, 'Startup must not call the model')
            return
        request = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        items = request.get('input', [])
        if self.server.private_draft and self.server.private_draft in json.dumps(request):
            self.server.draft_leaked = True
        received = any(item.get('role') == 'user' and
                       any(part.get('text') == self.server.prompt for part in item.get('content', [])) for item in items)
        if received:
            if self.server.cleared_prompt:
                assert not any(item.get('role') == 'user' and any(part.get('text') == self.server.cleared_prompt
                               for part in item.get('content', [])) for item in items), 'The cleared user turn reached the new conversation'
            context = json.dumps([request.get('instructions'), items])
            self.server.contexts.append('Harbor Steward' in context and 'The user is your client.' in context
                                        and 'resolve worker blockers yourself' in context)
        reply = {'type': 'message', 'id': 'msg_trial', 'role': 'assistant', 'status': 'completed',
                 'content': [{'type': 'output_text', 'text': self.server.reply}]}
        events = [
            {'type': 'response.created', 'response': {'id': 'resp_trial', 'status': 'in_progress'}},
            {'type': 'response.output_item.done', 'output_index': 0, 'item': reply},
            {'type': 'response.completed', 'response': {'id': 'resp_trial', 'status': 'completed', 'output': [reply],
                                                      'usage': {'input_tokens': 10, 'output_tokens': 5, 'total_tokens': 15}}},
        ]
        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream')
        self.end_headers()
        self.wfile.write(''.join('data: ' + json.dumps(event) + '\n\n' for event in events).encode())

    def log_message(self, *args):
        pass


def trial(root, model, count, entry, idle, first_turn, discover, clear, cold_daemon, observer_first):
    project_names = ['setup'] + [f'{mode}-{index}' for index in range(count) for mode in ('plain', 'managed')]
    if first_turn:
        project_names.append('first-key')
    home, cockpit_home, profile, runtime = (root / part for part in ('home', 'cezar', 'codex', 'runtime'))
    for directory in (home, cockpit_home, profile, runtime):
        directory.mkdir(mode=0o700)
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        port = sock.getsockname()[1]
    origin = f'http://127.0.0.1:{port}'
    codex = shutil.which('codex')
    cli = [shutil.which('node'), str(entry)]
    env = dict(PATH=os.environ['PATH'], HOME=str(home), SHELL='/bin/bash', LANG='C.UTF-8', TERM='xterm-256color',
               XDG_RUNTIME_DIR=str(runtime), CODEX_HOME=str(profile), CEZ_HOME=str(cockpit_home), CEZ_API_URL=origin,
               CEZ_CODEX_BIN=codex, CEZ_SECRETS_KEYRING='0', CEZ_AUTO_PROJECT_MANAGERS='0',
               CEZ_SKILLS_AUTO_UPDATE='0', CEZ_TELEMETRY='0', CEZ_NO_BANNER='1', CEZ_SCORING='0',
               CEZ_SELF_IMPROVEMENT='0', CEZ_DRY_RUN='1', CEZ_AGENT_VERSION_CHECK='0', CEZ_AUTOMATIONS='0')
    mux = ['tmux', '-S', str(root / 'tmux')]
    reads = root / 'viewer-reads'
    observer = root / 'observe-reads.mjs'
    if idle:
        reads.touch()
        observer.write_text(r"""
import { appendFileSync } from 'node:fs';
if (process.argv.slice(2, 5).join(' ') === 'manager terminal auto') {
  const request = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    const response = await request(url, options);
    if (new URL(url).pathname.endsWith('/output')) appendFileSync(process.env.CEZ_FIXTURE_READS, Date.now() + '\n');
    return response;
  };
}
""")


    def run(args, cwd=root, check=True):
        return subprocess.run(args, cwd=cwd, env=env, capture_output=True, text=True, timeout=45, check=check).stdout

    def api(path, body=None):
        request = urllib.request.Request(origin + '/api/v1' + path, data=json.dumps(body).encode() if body else None,
                                         headers={'Content-Type': 'application/json'})
        with urllib.request.urlopen(request, timeout=5) as response:
            return json.load(response)

    for name in project_names:
        run(['git', 'init', '-q', root / name])
    (cockpit_home / 'config.json').write_text(json.dumps({'projects': [
        {'id': name, 'name': name, 'root': str(root / name)} for name in project_names]}))
    config = profile / 'config.toml'
    config.write_text('model_provider="fixture"\nmodel="gpt-6.2-sol"\ncheck_for_update_on_startup=false\n'
                      '[features]\nhooks=true\n[analytics]\nenabled=false\n[tui]\nscreen_reader_detection_done=true\n'
                      '[tui.model_availability_nux]\n"gpt-6.1-sol"=2\n[model_providers.fixture]\nname="Local"\n'
                      f'base_url="http://127.0.0.1:{model.server_port}/v1"\nwire_api="responses"\nrequires_openai_auth=false\n'
                      + ''.join(f'[projects.{json.dumps(str(root / n))}]\ntrust_level="trusted"\n' for n in project_names))
    manager_ids = {}

    def thread_id(name):
        directory = cockpit_home / 'managers' / manager_ids[name] / 'terminal'
        try:
            generation = json.loads((directory / 'current.json').read_text())
            owner = json.loads((directory / (generation + '.json')).read_text())
        except FileNotFoundError:
            return None
        if owner.get('projectId') == name and not owner.get('endedAt'):
            return owner.get('threadId')

    def verify_fixture_hook(name):
        hooks = json.loads((root / name / '.codex/hooks.json').read_text())['hooks']
        assert set(hooks) == {'SessionStart'}
        group, = hooks['SessionStart']
        hook, = group['hooks']
        expected = [*cli, 'manager', 'terminal', 'context']
        assert shlex.split(hook['command']) in (expected, ['CEZ_HOME=' + str(cockpit_home), *expected])

    def verify_first_turn(token, registered_at_typing):
        assert not model.model_calls
        model.prompt = token
        run([*mux, 'send-keys', '-t', 'editor', 'Enter'])
        route = '/workspace/managers/' + manager_ids['first-key']
        def verify_exchange():
            for _ in range(200):
                pane = run([*mux, 'capture-pane', '-p', '-t', 'editor'])
                if model.reply in pane:
                    rows = api(route + '/messages')['messages']
                    users = sum(row['kind'] == 'user' and row.get('text') == model.prompt for row in rows)
                    replies = sum(row['kind'] == 'assistant' and row.get('text') == model.reply for row in rows)
                    assert users <= 1 and replies <= 1
                    if users == replies == 1:
                        return rows
                time.sleep(.1)
            raise RuntimeError('Turn did not reach both the terminal and cockpit: ' + model.prompt)

        verify_exchange()
        assert model.contexts == [True], 'First keyboard turn must carry the manager instructions once'
        print(json.dumps({'registeredAtTyping': registered_at_typing, 'firstTurnWithRole': True,
                          'userMessages': 1, 'assistantReplies': 1}), flush=True)
        if not clear:
            return
        previous = thread_id('first-key')
        pointer = cockpit_home / 'managers' / manager_ids['first-key'] / 'terminal/current.json'
        generation = json.loads(pointer.read_text())
        session = api(route + '/native-terminal')['projectSessionId']
        assert previous and session
        run([*mux, 'send-keys', '-t', 'editor', '-l', '/clear'])
        time.sleep(.2)
        run([*mux, 'send-keys', '-t', 'editor', 'Enter'])
        for _ in range(200):
            current = thread_id('first-key')
            if current and current != previous:
                break
            time.sleep(.1)
        else:
            raise RuntimeError('/clear did not select a new project conversation')
        assert json.loads(pointer.read_text()) == generation
        assert api(route + '/native-terminal')['projectSessionId'] == session
        draft = 'PrivateCedarDraft' + str(time.monotonic_ns())
        run([*mux, 'send-keys', '-t', 'editor', '-l', draft])
        for _ in range(100):
            if draft in run([*mux, 'capture-pane', '-p', '-t', 'editor']):
                break
            time.sleep(.1)
        else:
            raise RuntimeError('The new conversation did not accept a draft')
        model.private_draft = draft
        model.cleared_prompt = token
        model.prompt, model.reply = 'Check the new ledger', 'New conversation received.'
        api(route + '/messages', {'text': model.prompt})
        rows = verify_exchange()
        assert not any(row.get('text') == draft for row in rows)
        assert draft in run([*mux, 'capture-pane', '-p', '-t', 'editor'])
        assert not model.draft_leaked, 'Cockpit request included the unsent terminal draft'
        model.private_draft = None
        model.prompt, model.reply = draft, 'Private draft received.'
        run([*mux, 'send-keys', '-t', 'editor', 'Enter'])
        rows = verify_exchange()
        assert sum(row['kind'] == 'user' and row.get('text') == token for row in rows) == 1
        assert model.contexts == [True, True, True]
        print(json.dumps({'clearSelectedNewThread': True, 'sameTerminal': True, 'firstCockpitTurnWithRole': True,
                          'draftPrivateUntilSubmitted': True}), flush=True)

    def measure(name, managed, warm=False):
        options = ['--sandbox', 'read-only', '--ask-for-approval', 'never']
        command = [*cli, 'manager', 'terminal', 'auto'] if managed else [codex]
        if idle and managed and not warm:
            command = ['env', 'NODE_OPTIONS=--import=' + str(observer), 'CEZ_FIXTURE_READS=' + str(reads), *command]
        if discover:
            command = ['env', '-u', 'CEZ_API_URL', *command]
        prime_observer = observer_first and name == 'first-key'
        if (cold_daemon and not warm) or prime_observer:
            run([codex, 'app-server', 'daemon', 'stop'], check=False)
            probe = subprocess.run([codex, 'app-server', 'daemon', 'version'], env=env, capture_output=True, timeout=10)
            assert probe.returncode != 0, 'The disposable Codex daemon was still running'
        if prime_observer:
            run([codex, 'app-server', 'daemon', 'start'])
            module = (entry.parent / 'managers/codex-terminal.js').as_uri()
            run([cli[0], '--input-type=module', '-e',
                 'const {withCodexTerminal} = await import(' + json.dumps(module) + '); await withCodexTerminal(async () => {});'])
        token = 'CedarDraft' + str(time.monotonic_ns())
        started = time.monotonic()
        run([*mux, 'new-session', '-d', '-s', 'editor', '-x', '120', '-y', '34', '-c', root / name, shlex.join(command + options)])
        typed = False
        first_key_ms = None
        hook_reviewed = False
        registered_at_typing = None
        try:
            while time.monotonic() - started < 45:
                pane = run([*mux, 'capture-pane', '-p', '-t', 'editor'])
                if typed and token in pane:
                    elapsed = round((time.monotonic() - started) * 1000)
                    if first_key_ms is None:
                        first_key_ms = elapsed
                    if name == 'first-key':
                        verify_first_turn(token, registered_at_typing)
                        return
                    if managed and not thread_id(name):
                        time.sleep(.035)
                        continue
                    if idle and managed and not warm:
                        time.sleep(1)
                        begin = time.time_ns() // 1_000_000
                        time.sleep(12)
                        end = time.time_ns() // 1_000_000
                        responses = sum(begin <= int(at) < end for at in reads.read_text().splitlines())
                        run([*mux, 'send-keys', '-t', 'editor', '-l', 'StillEditable'])
                        for _ in range(40):
                            if token + 'StillEditable' in run([*mux, 'capture-pane', '-p', '-t', 'editor']):
                                break
                            time.sleep(.05)
                        else:
                            raise RuntimeError('The original draft did not accept input after the idle window')
                        print(json.dumps({'idleMillis': end - begin, 'outputResponses': responses, 'stillEditable': True}), flush=True)
                    return first_key_ms, elapsed
                if 't trust all' in pane and 'esc close' in pane:
                    if not warm:
                        raise RuntimeError('Unexpected native hook review in a measured launch')
                    verify_fixture_hook(name)
                    # Codex keeps the review open after approving the only pending hook.
                    if not hook_reviewed:
                        run([*mux, 'send-keys', '-t', 'editor', 't'])
                        hook_reviewed = True
                    else:
                        run([*mux, 'send-keys', '-t', 'editor', 'Escape'])
                    time.sleep(.35)
                    continue
                if warm and 'enter details · esc close' in pane and 'Lifecycle hooks from config' in pane:
                    # Native review can return to the hook list after the fixture hook is active.
                    verify_fixture_hook(name)
                    run([*mux, 'send-keys', '-t', 'editor', 'Escape'])
                    time.sleep(.35)
                    continue
                review = any(text in pane for text in ('Hooks need review', 'Trust all and continue', 'Try new model'))
                trust = any(text in pane for text in ('Trust this folder?', 'Press enter to continue'))
                if review or trust:
                    if not warm:
                        raise RuntimeError('Unexpected native setup prompt in a measured launch')
                    if review:
                        if 'Trust all and continue' in pane:
                            verify_fixture_hook(name)
                        run([*mux, 'send-keys', '-t', 'editor', '2'])
                        time.sleep(.2)
                    run([*mux, 'send-keys', '-t', 'editor', 'Enter'])
                    time.sleep(.5)
                    continue
                editable = any(line.strip().startswith('› ') for line in pane.splitlines()) and ('shortcuts' in pane or 'for agents' in pane)
                if editable and not typed:
                    if name == 'first-key':
                        registered_at_typing = bool(thread_id(name))
                    run([*mux, 'send-keys', '-t', 'editor', '-l', token])
                    typed = True
                time.sleep(.035)
            if managed:
                terminal = api('/workspace/managers/' + manager_ids[name] + '/native-terminal')
                directory = cockpit_home / 'managers' / manager_ids[name] / 'terminal'
                snapshots = [json.loads(path.read_text()) for path in directory.glob('*.json') if path.stem != 'current']
                print(json.dumps({'project': name, 'typed': typed, 'visible': token in pane,
                                  'nativeSession': terminal.get('projectSessionId'),
                                  'owners': [{key: row.get(key) for key in ('projectId', 'threadId', 'endedAt', 'pid')}
                                             for row in snapshots if isinstance(row, dict) and 'generation' in row]}), flush=True)
            raise RuntimeError('Timed out waiting for an editable, registered terminal in ' + name + '\n' + pane[-1800:])
        finally:
            if typed:
                run([*mux, 'send-keys', '-t', 'editor', 'C-u'])
                run([*mux, 'send-keys', '-t', 'editor', '-l', '/exit'])
                time.sleep(.25)
                run([*mux, 'send-keys', '-t', 'editor', 'Enter'])
                for _ in range(60):
                    if 'editor' not in run([*mux, 'list-sessions', '-F', '#{session_name}'], check=False).splitlines():
                        break
                    time.sleep(.05)
            run([*mux, 'kill-session', '-t', 'editor'], check=False)

    run([codex, 'app-server', 'daemon', 'start'])
    try:
        with (root / 'cockpit.log').open('w') as log:
            server = subprocess.Popen([*cli, '--repo', str(root / 'setup'), '--port', str(port), '--no-open'],
                                      env=env, cwd=CHECKOUT, stdout=log, stderr=log)
            try:
                # Keep this fixture's tmux server alive between alternating editors.
                run([*mux, 'new-session', '-d', '-s', 'fixture'])
                for _ in range(150):
                    try:
                        api('/workspace/managers')
                        break
                    except (urllib.error.URLError, ConnectionError):
                        if server.poll() is not None:
                            raise RuntimeError('Cockpit exited during startup')
                        time.sleep(.2)
                else:
                    raise RuntimeError('Cockpit did not start')
                for name in project_names:
                    if name.startswith('plain-'):
                        continue
                    manager_ids[name] = api('/workspace/managers', {'name': name, 'instructions': 'Your project is Harbor Steward.' if name == 'first-key' else 'Manage this project.',
                        'projects': [name], 'runner': 'codex', 'autonomous': True, 'cronMinutes': 0})['id']
                    run([*cli, 'manager', 'terminal', 'install'], cwd=root / name)
                # Review the fixture hook once. Copy only this exact command's native trust hash to the measured roots.
                measure('setup', False, warm=True)
                measure('setup', True, warm=True)
                hook_state = tomllib.loads(config.read_text()).get('hooks', {}).get('state', {})
                for key, value in hook_state.items():
                    if str(root / 'setup') in key and 'trusted_hash' in value:
                        with config.open('a') as output:
                            for name in project_names:
                                if name.startswith('managed-') or name == 'first-key':
                                    equivalent = key.replace(str(root / 'setup'), str(root / name))
                                    output.write(f'\n[hooks.state.{json.dumps(equivalent)}]\ntrusted_hash={json.dumps(value["trusted_hash"])}\n')
                pairs = []
                for index in range(count):
                    order = ('plain', 'managed') if index % 2 == 0 else ('managed', 'plain')
                    pair = {mode: measure(f'{mode}-{index}', mode == 'managed') for mode in order}
                    pairs.append(pair)
                    print(json.dumps({'pair': index + 1, 'firstKeyMs': {k: v[0] for k, v in pair.items()},
                                      'milliseconds': {k: v[1] for k, v in pair.items()}}), flush=True)
                assert model.model_calls == 0, f'Startup made {model.model_calls} provider requests'
                print(json.dumps({'version': run([codex, '--version']).strip(), 'pairs': count, 'coldDaemon': cold_daemon, 'modelRequests': model.model_calls,
                      'medianFirstKeyAddedMs': statistics.median(row['managed'][0] - row['plain'][0] for row in pairs),
                      'medianAddedMs': statistics.median(row['managed'][1] - row['plain'][1] for row in pairs)}))
                if first_turn:
                    measure('first-key', True)
            finally:
                run([*mux, 'kill-server'], check=False)
                server.terminate()
                try:
                    server.wait(timeout=15)
                except subprocess.TimeoutExpired:
                    server.kill()
                    server.wait()
    finally:
        run([codex, 'app-server', 'daemon', 'stop'], check=False)


if __name__ == '__main__':
    if sys.argv[1:2] == ['--run']:
        os.execvp('unshare', ['unshare', '-Urn', sys.executable, str(Path(__file__).resolve()), '--isolated', *sys.argv[2:]])
    if sys.argv[1:2] != ['--isolated'] or [n for _, n in socket.if_nameindex()] != ['lo']:
        sys.exit(__doc__)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('pairs', nargs='?', type=int, default=6)
    parser.add_argument('--discover', action='store_true')
    parser.add_argument('--first-turn', action='store_true')
    parser.add_argument('--clear', action='store_true')
    parser.add_argument('--idle', action='store_true')
    parser.add_argument('--cold-daemon', action='store_true')
    parser.add_argument('--observer-first', action='store_true')
    parser.add_argument('--entry', type=Path, default=CHECKOUT / 'packages/cezar/dist/index.js')
    options = parser.parse_args(sys.argv[2:])
    if options.pairs < 1:
        sys.exit('Supply a positive pair count')
    subprocess.run(['ip', 'link', 'set', 'lo', 'up'], check=True)
    with tempfile.TemporaryDirectory(prefix='cez-codex-startup-') as directory, ThreadingHTTPServer(('127.0.0.1', 0), Provider) as model:
        model.model_calls = 0
        model.prompt = None
        model.reply = 'Keyboard trial received.'
        model.cleared_prompt = None
        model.private_draft = None
        model.draft_leaked = False
        model.contexts = []
        threading.Thread(target=model.serve_forever, daemon=True).start()
        trial(Path(directory), model, options.pairs, options.entry.resolve(strict=True), options.idle, options.first_turn or options.clear or options.observer_first, options.discover, options.clear, options.cold_daemon, options.observer_first)
