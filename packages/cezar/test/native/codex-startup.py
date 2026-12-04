"""Measure time to an editable Codex composer on Linux with a local provider and disposable profile.

Build the server and web app, then run: python3 packages/cezar/test/native/codex-startup.py --run
An optional positive pair count defaults to six. Both launches share the daemon, trust state and model.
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
        self.send_error(503, 'Startup must not call the model')

    def log_message(self, *args):
        pass


def trial(root, model, count, entry, idle):
    project_names = ['setup'] + [f'{mode}-{index}' for index in range(count) for mode in ('plain', 'managed')]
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

    def measure(name, managed, warm=False):
        options = ['--sandbox', 'read-only', '--ask-for-approval', 'never']
        command = [*cli, 'manager', 'terminal', 'auto'] if managed else [codex]
        if idle and managed and not warm:
            command = ['env', 'NODE_OPTIONS=--import=' + str(observer), 'CEZ_FIXTURE_READS=' + str(reads), *command]
        token = 'CedarDraft' + str(time.monotonic_ns())
        started = time.monotonic()
        run([*mux, 'new-session', '-d', '-s', 'editor', '-x', '120', '-y', '34', '-c', root / name, shlex.join(command + options)])
        typed = False
        try:
            while time.monotonic() - started < 45:
                pane = run([*mux, 'capture-pane', '-p', '-t', 'editor'])
                if typed and token in pane:
                    elapsed = round((time.monotonic() - started) * 1000)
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
                    return elapsed
                review = any(text in pane for text in ('Hooks need review', 'Trust all and continue', 'Try new model'))
                trust = any(text in pane for text in ('Trust this folder?', 'Press enter to continue'))
                if review or trust:
                    if not warm:
                        raise RuntimeError('Unexpected native setup prompt in a measured launch')
                    if review:
                        run([*mux, 'send-keys', '-t', 'editor', '2'])
                        time.sleep(.2)
                    run([*mux, 'send-keys', '-t', 'editor', 'Enter'])
                    time.sleep(.5)
                    continue
                editable = any(line.strip().startswith('› ') for line in pane.splitlines()) and ('shortcuts' in pane or 'for agents' in pane)
                if editable and not typed:
                    if managed:
                        directory = cockpit_home / 'managers' / manager_ids[name] / 'terminal'
                        try:
                            generation = json.loads((directory / 'current.json').read_text())
                            owner = json.loads((directory / (generation + '.json')).read_text())
                        except FileNotFoundError:
                            time.sleep(.035)
                            continue
                        if owner.get('projectId') != name or not owner.get('threadId'):
                            time.sleep(.035)
                            continue
                    run([*mux, 'send-keys', '-t', 'editor', '-l', token])
                    typed = True
                time.sleep(.035)
            raise RuntimeError('Timed out waiting for the editable composer in ' + name)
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
                    manager_ids[name] = api('/workspace/managers', {'name': name, 'instructions': 'Manage this project.',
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
                                if name.startswith('managed-'):
                                    equivalent = key.replace(str(root / 'setup'), str(root / name))
                                    output.write(f'\n[hooks.state.{json.dumps(equivalent)}]\ntrusted_hash={json.dumps(value["trusted_hash"])}\n')
                pairs = []
                for index in range(count):
                    order = ('plain', 'managed') if index % 2 == 0 else ('managed', 'plain')
                    pair = {mode: measure(f'{mode}-{index}', mode == 'managed') for mode in order}
                    pairs.append(pair)
                    print(json.dumps({'pair': index + 1, 'milliseconds': pair}), flush=True)
                assert model.model_calls == 0, f'Startup made {model.model_calls} provider requests'
                print(json.dumps({'version': run([codex, '--version']).strip(), 'pairs': count, 'modelRequests': model.model_calls,
                      'medianAddedMs': statistics.median(row['managed'] - row['plain'] for row in pairs)}))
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
    parser.add_argument('--idle', action='store_true')
    parser.add_argument('--entry', type=Path, default=CHECKOUT / 'packages/cezar/dist/index.js')
    options = parser.parse_args(sys.argv[2:])
    if options.pairs < 1:
        sys.exit('Supply a positive pair count')
    subprocess.run(['ip', 'link', 'set', 'lo', 'up'], check=True)
    with tempfile.TemporaryDirectory(prefix='cez-codex-startup-') as directory, ThreadingHTTPServer(('127.0.0.1', 0), Provider) as model:
        model.model_calls = 0
        threading.Thread(target=model.serve_forever, daemon=True).start()
        trial(Path(directory), model, options.pairs, options.entry.resolve(strict=True), options.idle)
