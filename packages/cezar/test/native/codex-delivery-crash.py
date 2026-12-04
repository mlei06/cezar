"""Linux T5. Run this file with --run using Node, tsx, ip, tmux and the local Codex CLI.
Add --opencode for the managed OpenCode PTY. Pass submitting to test loss of evidence before the native RPC.
Pass shell-options to launch Codex from an enrolled shell with native scrollback, model and effort arguments.
Pass settings-effort to save a Codex effort in Chromium and verify what the first native turn uses.
Pass simultaneous-open, simultaneous-chat or consecutive-chat for two cockpits opening or messaging one fresh manager.
Pass hosted-account or offline-account to open a named-account manager from a shell using a different account.
Pass --opencode model-reset to exercise model selection across a native /new.
Pass visibility to send a first cockpit message and measure subsequent terminal submissions in Chromium.
Pass service-outage for a temporary HTTP 503 during a worker follow-up with the cockpit restarted during backoff.
Pass quota for an installed Codex turn rejected by a loopback usage limit while processing a worker report.
Real cockpit, PTYs and local provider daemon. The isolated loopback Responses fixture starts a worker
through Codex's shell tool. Each invocation appends the actual attachment bytes once.
The queued Codex trial also replays 21 offline task completions and a followed CI check across restarts.
"""
from concurrent.futures import ThreadPoolExecutor
import base64
import hashlib
import http.client
import json
import os
import re
import shlex
import signal
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

sys.dont_write_bytecode = True
from worker_reports import finish_workers, verify_reports

HERE = Path(__file__).resolve().parent
CHECKOUT = HERE.parents[3]
CLI = ['node', '--import', str(CHECKOUT / 'node_modules/tsx/dist/loader.mjs'), str(CHECKOUT / 'packages/cezar/src/index.ts')]
ORDER = 'T5 fixture order'


def wait(label, read, timeout=45):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        value = read()
        if value:
            return value
        time.sleep(.15)
    raise RuntimeError('Timed out waiting for ' + label)


def order_command(model, text):
    interrupted = re.search(r'Client message ((?:client:)?[a-f0-9-]{36}) has unconfirmed delivery', text)
    if interrupted:
        return shlex.join([sys.executable, str(model.root / 'inspect_order.py'), interrupted[1], str(model.history),
                           str(model.root / 'project/effects.jsonl'), str(model.root / 'inspections.jsonl')])
    if ORDER in text:
        attachment = re.search(r'Attached files:\s*(/[^\n]+)', text)
        assert attachment, text
        return shlex.join([sys.executable, str(model.root / 'worker.py'), attachment[1].strip()])


class Responses(BaseHTTPRequestHandler):
    def log_message(self, *args): pass

    def do_POST(self):
        if not self.path.endswith('/responses'):
            self.send_error(404)
            return
        request = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        self.server.request_count += 1
        if request.get('text', {}).get('format', {}).get('type') != 'json_schema':
            self.server.turn_selections.add((request.get('model'), request.get('reasoning', {}).get('effort')))
        contents = request['input']
        last = max((i for i, item in enumerate(contents) if item.get('role') == 'user'), default=-1)
        user = '\n'.join(v.get('text', '') for v in contents[last].get('content', [])) if last >= 0 else ''
        if self.server.followup_failure and 'ORDER-CHECK-772' in user and request.get('text', {}).get('format', {}).get('type') != 'json_schema':
            self.server.worker_attempts.append(time.time())
            if self.server.followup_failure == 'service-outage' and len(self.server.worker_attempts) == 1:
                self.send_response(503)
                self.send_header('Content-Type', 'application/json')
                self.end_headers()
                self.wfile.write(b'{"error":{"type":"server_error","message":"Temporary outage"}}')
                return
            if self.server.followup_failure == 'quota' and (len(self.server.worker_attempts) == 1 or time.time() < self.server.reset_at):
                if not self.server.reset_at:
                    self.server.reset_at = int(time.time()) + 45
                self.send_response(429)
                self.send_header('Content-Type', 'application/json')
                self.end_headers()
                self.wfile.write(json.dumps({'error': {'type':'usage_limit_reached', 'message':'Fixture usage limit',
                                                       'resets_at':self.server.reset_at}}).encode())
                return
        output = any(item.get('type') == 'function_call_output' for item in contents[last+1:])
        n = uuid.uuid4().hex
        command = order_command(self.server, user) if not output else None
        if command:
            item = {'type': 'function_call', 'name': 'exec_command', 'arguments': json.dumps({'cmd': command, 'login': False}),
                    'call_id': 'call_' + n}
        else:
            item = {'type': 'message', 'id': 'msg_' + n, 'role': 'assistant', 'status': 'completed',
                    'content': [{'type': 'output_text', 'text': 'T5 fixture complete'}]}
        events = [
            {'type': 'response.created', 'response': {'id': 'resp_' + n, 'status': 'in_progress'}},
            {'type': 'response.output_item.done', 'output_index': 0, 'item': item},
            {'type': 'response.completed', 'response': {'id': 'resp_' + n, 'status': 'completed',
             'output': [item], 'usage': {'input_tokens': 10, 'output_tokens': 5, 'total_tokens': 15}}},
        ]
        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream')
        self.end_headers()
        self.wfile.write(''.join('data: ' + json.dumps(x) + '\n\n' for x in events).encode())


class OpenCodeChat(BaseHTTPRequestHandler):
    def log_message(self, *args): pass

    def do_POST(self):
        request = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        last = request['messages'][-1]
        if last.get('role') == 'user' and isinstance(last.get('content'), str):
            self.server.user_models.append((last['content'], request.get('model')))
        reply = 'T5 fixture complete'
        if self.server.ledger_trial:
            # OpenCode can put consecutive client inputs in one model turn. Name each request the provider actually saw.
            messages = request['messages']
            previous = max((i for i, row in enumerate(messages) if row['role'] == 'assistant'), default=-1)
            users = json.dumps([row['content'] for row in messages[previous+1:] if row['role'] == 'user'])
            received = [name for name in ('East', 'West', 'Central') if name + ' ledger status' in users]
            if received:
                reply = ' '.join('Checked ' + name + '.' for name in received)
        chunks = [({'role': 'assistant', 'content': reply}, None), ({}, 'stop')]
        command = order_command(self.server, last['content']) if last['role'] == 'user' and isinstance(last['content'], str) else None
        if command:
            shell = next(t['function']['name'] for t in request['tools'] if t['function']['name'] in ('shell', 'bash'))
            call = {'index': 0, 'id': 'call_' + uuid.uuid4().hex, 'type': 'function',
                    'function': {'name': shell, 'arguments': json.dumps({'command': command, 'description': 'Process one fixture order'})}}
            chunks = [({'role': 'assistant', 'tool_calls': [call]}, None), ({}, 'tool_calls')]
        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream')
        self.end_headers()
        for delta, finish in chunks:
            chunk = {'id': 'chatcmpl-fixture', 'object': 'chat.completion.chunk', 'created': 1, 'model': 'fixture',
                     'choices': [{'index': 0, 'delta': delta, 'finish_reason': finish}]}
            self.wfile.write(('data: ' + json.dumps(chunk) + '\n\n').encode())
        if self.server.priced:
            chunk['choices'] = []
            chunk['usage'] = {'prompt_tokens': 12, 'completion_tokens': 6, 'total_tokens': 18}
            self.wfile.write(('data: ' + json.dumps(chunk) + '\n\n').encode())
        self.wfile.write(b'data: [DONE]\n\n')


def install_pending_check(root, env, head):
    bin_dir = root / 'fixture-bin'
    bin_dir.mkdir()
    gh = bin_dir / 'gh'
    polls = root / 'check-polls'
    passing = root / 'passing-check'
    gh.write_text('#!' + sys.executable + """
import json, sys
from pathlib import Path
args = sys.argv[1:]
if args == ['pr', 'view', '12', '--json', 'headRefOid,mergeable']:
    print(json.dumps({'headRefOid': HEAD, 'mergeable': 'MERGEABLE'}))
elif args == ['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner']:
    print('fixture/orders')
elif args[:2] == ['api', 'graphql'] and any('object(oid: "' + HEAD + '")' in v for v in args):
    state = 'SUCCESS' if Path(PASSING).exists() else 'PENDING'
    with Path(POLLS).open('a') as journal: print(state, file=journal)
    print(json.dumps({'data': {'repository': {'c0': {'statusCheckRollup': {'state': state}}}}}))
else:
    sys.exit(1)
""".replace('HEAD', repr(head)).replace('PASSING', repr(str(passing))).replace('POLLS', repr(str(polls))))
    gh.chmod(0o700)
    env['PATH'] = str(bin_dir) + os.pathsep + env['PATH']
    return polls, passing


def review_codex_hook(call, terminal, project):
    output = re.sub(r'\x1b\[[0-?]*[ -/]*[@-~]', '', call(terminal + '/output')['data'])
    if 'Trustallandcontinue' in ''.join(output.split()):
        group, = json.loads((project / '.codex/hooks.json').read_text())['hooks']['SessionStart']
        hook, = group['hooks']
        assert shlex.split(hook['command'])[-4:] == [CLI[-1], 'manager', 'terminal', 'context']
        call(terminal + '/input', {'data': '2'})
        time.sleep(.25)
        call(terminal + '/input', {'data': '\r'})
        return True
    return False


def open_from_chat(call, route, runner, project, *, existing=False):
    prompt = 'What is the status of the ledger?'
    assert bool(call(route + '/native-terminal')['sessions']) is existing
    call(route + '/messages', {'text': prompt})
    session, = call(route + '/native-terminal')['sessions']
    screen = call(route + '/connect-terminal', {})
    assert screen['kind'] == 'terminal' and screen['session']['id'] == session['id'] and not screen['created']
    terminal = route + '/native-terminal/' + session['id']
    reviewed_hook = False
    def answered():
        nonlocal reviewed_hook
        if runner == 'codex' and not reviewed_hook:
            reviewed_hook = review_codex_hook(call, terminal, project)
        history = call(route + '/messages')['messages']
        user, = [row for row in history if row['kind'] == 'user' and row.get('text') == prompt]
        replies = [row for row in history if row['kind'] == 'assistant' and row.get('text') == 'T5 fixture complete']
        assert len(replies) <= 1
        return user.get('terminalDelivery', {}).get('status') == 'delivered' and replies
    wait('first chat answered by the same terminal', answered, 90)
    return session['id']


def trial(root, boundary, model, runner):
    project = root / 'project'
    home = root / 'home'
    codex = root / 'codex'
    for path in [project, home, codex, root / 'user', root / 'runtime']: path.mkdir(mode=0o700)
    env = {'HOME': str(root / 'user'), 'PATH': os.environ['PATH'], 'LANG': 'C.UTF-8', 'TERM': 'xterm-256color',
           'CODEX_HOME': str(codex), 'XDG_RUNTIME_DIR': str(root / 'runtime'), 'CEZ_HOME': str(home),
           'OPENAI_API_KEY': 'fixture-local', 'CEZ_AUTO_PROJECT_MANAGERS': '0', 'CEZ_TELEMETRY': '0',
           'CEZ_NO_BANNER': '1', 'CEZ_SKILLS_AUTO_UPDATE': '0'}
    def run(*args, **kwargs):
        return subprocess.run(args, cwd=project, env=env, check=True, capture_output=True, text=True, timeout=45, **kwargs).stdout
    run('git', 'init', '-q')
    (home / 'config.json').write_text(json.dumps({'projects': [{'id': 'sales', 'name': 'Sales', 'root': str(project)}]}))
    if runner == 'codex':
        sandbox = 'sandbox_mode="read-only"\n' if boundary in ('visibility', 'quota', 'service-outage', 'shell-options', 'settings-effort', 'hosted-account', 'offline-account', 'simultaneous-open', 'simultaneous-chat', 'consecutive-chat') else ''
        provider_options = 'request_max_retries=0\nstream_max_retries=0\n' if boundary == 'service-outage' else ''
        (codex / 'config.toml').write_text(f'''{sandbox}model_provider="fixture"
check_for_update_on_startup=false
model="gpt-6.2-sol"
model_reasoning_effort="low"
[features]
hooks=true
[projects."{project}"]
trust_level="trusted"
[analytics]
enabled=false
[tui]
screen_reader_detection_done=true
[tui.model_availability_nux]
"gpt-6.1-sol" = 2
[model_providers.fixture]
{provider_options}name="Loopback fixture"
base_url="http://127.0.0.1:{model.server_port}/v1"
wire_api="responses"
requires_openai_auth=false
''')
    else:
        env.update({key: str(root / key.lower()) for key in ('XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'XDG_STATE_HOME', 'XDG_DATA_HOME')})
        env.update(SHELL='/bin/sh', TMPDIR=str(root / 'runtime'), OPENCODE_DISABLE_AUTOUPDATE='1')
        config = Path(env['XDG_CONFIG_HOME']) / 'opencode'
        config.mkdir(parents=True)
        provider = {'name': 'Loopback fixture', 'package': '@ai-sdk/openai-compatible',
                    'settings': {'baseURL': f'http://127.0.0.1:{model.server_port}/v1', 'apiKey': 'fixture'},
                    'models': {'fixture': {'name': 'Fixture', 'limit': {'context': 32000, 'output': 1000}}}}
        if boundary == 'model-reset':
            provider['models']['manager-choice'] = dict(provider['models']['fixture'], name='Chosen for manager', cost={'input': 2, 'output': 4})
        (config / 'opencode.json').write_text(json.dumps({'model': 'fixture/fixture', 'update': 'disable', 'providers': {'fixture': provider}}))
    starts = project / 'starts.jsonl'
    effects = project / 'effects.jsonl'
    (root / 'worker.py').write_text('import json, os, sys\nfrom pathlib import Path\n'
        'with Path(' + repr(str(starts)) + ').open("a") as out: out.write(str(os.getpid())+"\\n")\n'
        'attachment = Path(sys.argv[1])\nwith Path(' + repr(str(effects)) + ').open("a") as out:\n'
        '    out.write(json.dumps({"worker":os.getpid(),"path":str(attachment),"body":attachment.read_text()})+"\\n")\n')
    shutil.copyfile(HERE / 'inspect_interrupted.py', root / 'inspect_order.py')
    model.root = root
    model.request_count = 0
    model.turn_selections = set()
    model.user_models = []
    model.ledger_trial = boundary in ('simultaneous-chat', 'consecutive-chat')
    model.priced = boundary == 'model-reset'
    model.followup_failure = boundary if boundary in ('quota', 'service-outage') else None
    model.worker_attempts = []
    model.reset_at = 0
    with socket.socket() as s:
        s.bind(('127.0.0.1', 0))
        port = s.getsockname()[1]
    origin = f'http://127.0.0.1:{port}'
    env['CEZ_API_URL'] = origin
    base = '/api/v1/workspace/managers'
    def call(path, body=None, *, base_url=origin):
        req = urllib.request.Request(base_url + path, data=json.dumps(body).encode() if body is not None else None,
                                     headers={'Content-Type': 'application/json'})
        with urllib.request.urlopen(req, timeout=12) as r:
            data = r.read()
            return json.loads(data) if data else None
    def reachable():
        try: return call(base)
        except (ConnectionError, urllib.error.URLError): return None
    log = (root / 'cockpit.log').open('w')
    cockpit = None
    named_env = None
    def start(fault=False):
        nonlocal cockpit
        args = CLI[:]
        if fault: args[1:1] = ['--require', str(HERE / 'codex-crash-cut.cjs')]
        cockpit = subprocess.Popen([*args, '--repo', str(project), '--port', str(port), '--no-open'], cwd=project,
                    env=dict(env, CEZ_CRASH_TRIAL=str(root), CEZ_CRASH_BOUNDARY=boundary), stdout=log, stderr=log)
        wait('cockpit startup', reachable)
    def owner():
        pointer = manager_dir / 'terminal/current.json'
        if pointer.exists():
            value = json.loads((pointer.parent / (json.loads(pointer.read_text()) + '.json')).read_text())
            if not value.get('endedAt') and value.get('threadId'): return value
    def tmux(*args): return run('tmux', '-S', str(root / 'mux'), *args)
    def open_managed():
        def connect():
            result = call(route + '/connect-terminal', {})
            return result if result['kind'] == 'terminal' else None
        wait('managed OpenCode PTY', connect, 65)
        saved = json.loads((manager_dir / 'terminal/opencode-managed.json').read_text())
        def verified():
            query = '?projectId=sales&generation=' + saved['generation'] + '&threadId=' + saved['sessionId']
            try: call(route + '/terminal-owner' + query); return True
            except urllib.error.HTTPError as e:
                if e.code != 409: raise
        wait('current OpenCode foreground', verified)
        return {**saved, 'threadId': saved['sessionId']}
    try:
        if runner == 'codex':
            run('codex', 'app-server', 'daemon', 'start')
            if boundary == 'simultaneous-chat':
                # The first chat must reach the untouched editor even when an observer initializes the daemon first.
                module = (CHECKOUT / 'packages/cezar/src/managers/codex-terminal.ts').as_uri()
                run(*CLI[:3], '--input-type=module', '-e',
                    'const {withCodexTerminal} = await import(' + json.dumps(module) + '); await withCodexTerminal(async () => {});')
        start(boundary not in ('visibility', 'quota', 'service-outage', 'model-reset', 'shell-options', 'settings-effort', 'hosted-account', 'offline-account', 'simultaneous-open', 'simultaneous-chat', 'consecutive-chat'))
        selection = {'model': 'gpt-6.2-astra', 'effort': 'medium'} if runner == 'codex' and boundary in ('visibility', 'shell-options', 'settings-effort') else {}
        if boundary in ('hosted-account', 'offline-account'):
            named = root / 'work-account'
            named.mkdir(mode=0o700)
            (named / 'config.toml').write_text((codex / 'config.toml').read_text().replace('gpt-6.2-sol', 'gpt-6.2-astra'))
            named_env = dict(env, CODEX_HOME=str(named))
            assert subprocess.run(['codex', 'app-server', 'daemon', 'version'], env=named_env, capture_output=True).returncode != 0
            accounts = home / 'agent-accounts.json'
            accounts.write_text(json.dumps({'accounts': [{'id': 'work', 'provider': 'codex', 'configDir': str(named)}]}))
            selection = {'agentProfile': 'work'}
        if boundary == 'model-reset':
            selection = {'model': 'fixture/manager-choice'}
        manager = call(base, {**selection, 'instructions': 'Use the fixture worker for each order.', 'projects': ['sales'],
                              'autonomous': True, 'runner': runner, 'cronMinutes': 0})
        mid = manager['id']
        manager_dir = home / 'managers' / mid
        model.history = manager_dir / 'chat.ndjson'
        route = base + '/' + mid
        if boundary in ('hosted-account', 'offline-account'):
            assert manager['agentProfile'] == 'work'
            if boundary == 'offline-account':
                cockpit.terminate()
                cockpit.wait(timeout=15)
            script = root / 'open-manager.sh'
            script.write_text(run(*CLI, 'manager', 'terminal', 'shell') + '\ncodex --sandbox=read-only\n')
            tmux('new-session', '-d', '-s', 'owner', '-x', '140', '-y', '40', '-c', str(project), shlex.join(['bash', str(script)]))
            def registered_account():
                current = owner()
                if current: return current
                pane = tmux('capture-pane', '-p', '-t', 'owner')
                if 'Trust all and continue' in pane:
                    tmux('send-keys', '-t', 'owner', '2', 'Enter')
                elif 'Press enter to continue' in pane:
                    tmux('send-keys', '-t', 'owner', 'Enter')
            current = wait('named-account manager terminal', registered_account)
            if boundary == 'hosted-account':
                screen = call(route + '/connect-terminal', {})
                assert screen['kind'] == 'terminal' and not screen['created'], screen
            expected = json.loads(subprocess.check_output(['codex', 'app-server', 'daemon', 'version'], env=named_env))['socketPath']
            ambient = json.loads(run('codex', 'app-server', 'daemon', 'version'))['socketPath']
            assert expected != ambient
            assert current['socket'] == expected, 'Manager connected to the wrong Codex account'
            tmux('send-keys', '-t', 'owner', '-l', 'What is the status of the ledger?')
            time.sleep(.3)
            tmux('send-keys', '-t', 'owner', 'Enter')
            wait('selected account answered a keyboard message', lambda: 'T5 fixture complete' in tmux('capture-pane', '-p', '-t', 'owner'))
            assert model.turn_selections == {('gpt-6.2-astra', 'low')}, model.turn_selections
            tmux('kill-session', '-t', 'owner')
            if boundary == 'hosted-account':
                assert call(route + '/native-terminal')['projectSessionId'] == screen['session']['id']
                print('The cockpit and shell shared the selected account. The terminal stayed open after the shell detached.', flush=True)
                return
            accounts.write_text(json.dumps({'accounts': []}))
            gone = subprocess.run([*CLI, 'manager', 'terminal', 'open'], cwd=project, env=env, capture_output=True, text=True, timeout=15)
            assert gone.returncode and 'account selected for this manager is unavailable' in gone.stderr
            assert json.loads(run('codex', 'app-server', 'daemon', 'version'))['socketPath'] == ambient
            print('The offline shell used the selected account for its keyboard turn. Removing that account left the other daemon untouched.', flush=True)
            return
        if boundary in ('simultaneous-open', 'simultaneous-chat', 'consecutive-chat'):
            with socket.socket() as sock:
                sock.bind(('127.0.0.1', 0))
                peer_port = sock.getsockname()[1]
            peer_origin = f'http://127.0.0.1:{peer_port}'
            with subprocess.Popen([*CLI, '--repo', str(project), '--port', str(peer_port), '--no-open'], cwd=project,
                    env=dict(env, CEZ_INSTANCE_ID='peer', CEZ_API_URL=peer_origin), stdout=log, stderr=log) as peer:
                try:
                    def peer_ready():
                        try: return call(route + '/native-terminal', base_url=peer_origin)
                        except urllib.error.URLError: return None
                    wait('second cockpit startup', peer_ready)
                    urls = [origin, peer_origin]
                    barrier = threading.Barrier(2)
                    prompts = ['East ledger status', 'West ledger status']
                    bodies = [{'text': text, 'idempotencyKey': str(uuid.uuid4())} for text in prompts]
                    def connect(index):
                        barrier.wait(timeout=10)
                        if boundary == 'simultaneous-chat':
                            return call(route + '/messages', bodies[index], base_url=urls[index])
                        return call(route + '/connect-terminal', {}, base_url=urls[index])
                    if boundary == 'consecutive-chat':
                        results = [call(route + '/messages', bodies[i], base_url=urls[i]) for i in range(2)]
                    else:
                        with ThreadPoolExecutor(max_workers=2) as pool:
                            results = list(pool.map(connect, range(2)))
                    states = [call(route + '/native-terminal', base_url=url)['sessions'] for url in urls]
                    winner, = [i for i, sessions in enumerate(states) if sessions]
                    host, viewer = urls[winner], urls[1-winner]
                    session, = states[winner]
                    session_id = session['id']
                    if boundary == 'simultaneous-open':
                        assert [i for i, row in enumerate(results) if row.get('created')] == [winner]
                    else:
                        assert all(row.get('ok') for row in results), results
                    def attached():
                        response = call(route + '/connect-terminal', {}, base_url=viewer)
                        return response.get('peer') == {'origin': host, 'sessionId': session_id}
                    wait('second cockpit joins the winning terminal', attached)
                    def host_call(path, body=None): return call(path, body, base_url=host)
                    if boundary == 'simultaneous-open':
                        assert open_from_chat(host_call, route, runner, project, existing=True) == session_id
                        join = ['env', '-u', 'CEZ_INSTANCE_ID', '-u', 'CEZ_API_URL', *CLI, 'manager', 'terminal', 'open']
                        tmux('new-session', '-d', '-s', 'client', '-x', '140', '-y', '40', '-c', str(project), shlex.join(join))
                        try:
                            wait('unnamed shell joined the existing conversation',
                                 lambda: 'T5 fixture complete' in tmux('capture-pane', '-p', '-t', 'client'))
                            host_call(route + '/native-terminal/' + session_id + '/input', {'data': 'DraftForTheSameEditor'})
                            wait('unnamed shell saw the private draft in the hosting cockpit',
                                 lambda: 'DraftForTheSameEditor' in tmux('capture-pane', '-p', '-t', 'client'))
                            assert not any(row.get('text') == 'DraftForTheSameEditor' for row in host_call(route + '/messages')['messages'])
                        finally:
                            subprocess.run(['tmux', '-S', str(root / 'mux'), 'kill-server'], env=env, capture_output=True)
                    else:
                        file_bytes = b'Consolidated ledger fixture'
                        shared = {'text': 'Central ledger status', 'idempotencyKey': str(uuid.uuid4()), 'images': [
                            {'mediaType': 'text/plain', 'name': 'central.txt', 'data': base64.b64encode(file_bytes).decode()}]}
                        def resend(url):
                            barrier.wait(timeout=10)
                            return call(route + '/messages', shared, base_url=url)
                        with ThreadPoolExecutor(max_workers=2) as pool:
                            assert all(row == {'ok': True, 'attachments': 1} for row in list(pool.map(resend, urls)))
                        expected_prompts = sorted([*prompts, shared['text']])
                        # Retry both original messages through the opposite cockpit.
                        for i, body in enumerate(bodies):
                            assert call(route + '/messages', body, base_url=urls[1-i])['ok']
                        reviewed = False
                        def answered():
                            nonlocal reviewed
                            if runner == 'codex' and not reviewed:
                                reviewed = review_codex_hook(host_call, route + '/native-terminal/' + session_id, project)
                            rows = host_call(route + '/messages')['messages']
                            sent = [row for row in rows if row['kind'] == 'user']
                            replies = [row['text'] for row in rows if row['kind'] == 'assistant']
                            if runner == 'opencode':
                                counts = [sum(text.count('Checked ' + name + '.') for text in replies)
                                          for name in ('East', 'West', 'Central')]
                                assert max(counts) <= 1
                                all_answered = counts == [1, 1, 1]
                            else:
                                assert replies.count('T5 fixture complete') <= 3
                                all_answered = replies.count('T5 fixture complete') == 3
                            assert len(sent) <= 3
                            return (sorted(row['text'] for row in sent) == expected_prompts and all_answered and
                                    all(row.get('terminalDelivery', {}).get('status') == 'delivered' for row in sent))
                        wait('both first messages and the repeated attachment answered once', answered, 90)
                        saved, = (manager_dir / 'attachments').iterdir()
                        assert saved.read_bytes() == file_bytes
                    print(boundary, 'passed with one', runner, 'terminal and confirmed replies', flush=True)
                finally:
                    peer.terminate()
            return
        if boundary == 'settings-effort':
            subprocess.run(['node', str(HERE / 'codex-manager-effort.mjs'), origin, mid], check=True, timeout=90)
            assert call(route)['effort'] == 'high'
            open_from_chat(call, route, runner, project)
            assert model.turn_selections == {('gpt-6.2-astra', 'high')}, model.turn_selections
            print('The first native reply used the Codex effort saved in Chromium before reload.', flush=True)
            return
        if boundary == 'shell-options':
            script = root / 'open-manager.sh'
            script.write_text(run(*CLI, 'manager', 'terminal', 'shell') +
                '\ncodex --no-alt-screen --model=gpt-6.2-sol --config=model_reasoning_effort=high\n')
            tmux('new-session', '-d', '-s', 'owner', '-x', '140', '-y', '40', '-c', str(project), shlex.join(['bash', str(script)]))
            wait('bare shell opened a managed terminal', lambda: call(route + '/native-terminal')['sessions'])
            open_from_chat(call, route, runner, project, existing=True)
            assert model.turn_selections == {('gpt-6.2-sol', 'high')}, model.turn_selections
            wait('cockpit reply visible in the shell', lambda: 'T5 fixture complete' in tmux('capture-pane', '-p', '-t', 'owner'))
            assert tmux('display-message', '-p', '-t', 'owner', '#{alternate_on}').strip() == '0'
            assert '--no-alt-screen' in owner()['recovery']['args']
            print('The cockpit joined the same inline terminal. Its reply used the native model and effort from the shell.', flush=True)
            return
        if boundary == 'visibility':
            session = open_from_chat(call, route, runner, project)
            subprocess.run(['node', str(HERE / 'terminal-visibility.mjs'), origin, mid, session], check=True, timeout=250)
            if selection:
                assert model.turn_selections == {(selection['model'], selection['effort'])}, model.turn_selections
            return
        if boundary == 'model-reset':
            session = open_from_chat(call, route, runner, project)
            record = manager_dir / 'terminal/opencode-managed.json'
            original = json.loads(record.read_text())
            input_path = route + '/native-terminal/' + session + '/input'
            call(input_path, {'data': '/new'})
            time.sleep(.8)
            call(input_path, {'data': '\r'})
            time.sleep(1)
            second = 'What dates are in the January report?'
            call(input_path, {'data': second})
            time.sleep(.4)
            call(input_path, {'data': '\r'})
            wait('role transferred to a fresh native session', lambda: json.loads(record.read_text())['sessionId'] != original['sessionId'])
            wait('model request after reset', lambda: any(text == second for text, _ in model.user_models))
            current = json.loads(record.read_text())
            assert current['generation'] == original['generation']
            assert any(old['id'] == original['sessionId'] for old in current['retired'])
            for prompt in ('What is the status of the ledger?', second):
                assert [name for text, name in model.user_models if text == prompt] == ['manager-choice']
            expected = 2 * (12 * 2 + 6 * 4) / 1_000_000
            wait('OpenCode reported both priced replies', lambda: abs(call(route)['costUsd'] - expected) < 1e-12, 15)
            prior_requests = list(model.user_models)
            cockpit.terminate()
            cockpit.wait(timeout=15)
            env['CEZ_HIDE_COST'] = '1'
            start()
            assert call(route)['costUsd'] == 0
            del env['CEZ_HIDE_COST']
            cockpit.terminate()
            cockpit.wait(timeout=15)
            start()
            for _ in range(3):
                assert abs(call(route)['costUsd'] - expected) < 1e-12
            assert model.user_models == prior_requests
            print(json.dumps({'turns': 2, 'model': 'manager-choice', 'sameManagerAfterReset': True,
                              'reportedUsd': expected, 'extraModelRequests': 0, 'hiddenCostChecked': True}), flush=True)
            return
        if boundary in ('quota', 'service-outage'):
            open_from_chat(call, route, runner, project)
            cockpit.terminate()
            cockpit.wait(timeout=15)
            saved = manager_dir / 'state.json'
            seed = """import { ManagerStore } from MODULE;
                const store = new ManagerStore();
                store.updateState(process.argv[1], state => ({ ...state, followups: [
                  { ledger: 'sales/order-check:done', line: 'The worker checked ORDER-CHECK-772.' }
                ] }));""".replace('MODULE', json.dumps((CHECKOUT / 'packages/cezar/src/managers/store.ts').as_uri()))
            run(*CLI[:3], '--input-type=module', '-e', seed, mid)
            start()
            def held():
                wake = json.loads(saved.read_text()).get('terminalWake', {})
                return wake if wake.get('retryAt') else None
            pending = wait('provider retry time and original worker receipt', held, 100)
            assert len(model.worker_attempts) == 1
            cockpit.terminate()
            cockpit.wait(timeout=15)
            start()
            assert held()['id'] == pending['id']
            def resumed():
                state = json.loads(saved.read_text())
                return len(model.worker_attempts) >= 2 and not state.get('terminalWake') and not state['followups']
            wait('worker report handled after the account reset', resumed, 165)
            assert len(model.worker_attempts) == 2
            assert model.worker_attempts[1] >= model.reset_at and model.worker_attempts[1] >= pending['retryAt'] / 1000
            notices = [m for m in call(route + '/messages')['messages'] if m['kind'] == 'notice' and 'account usage limit' in m.get('text', '')]
            assert len(notices) == (1 if boundary == 'quota' else 0)
            if boundary == 'service-outage':
                assert pending['serviceFailures'] == 1
                assert not any(m['id'].startswith('terminal-failure:') for m in call(route + '/messages')['messages'])
            print(json.dumps({'workerReports':1, 'failure':boundary, 'attemptsBeforeRetry':1, 'attemptsAfterRetry':1,
                              'notices':len(notices), 'restart':True}), flush=True)
            return
        if runner == 'codex':
            display = ['--no-alt-screen'] if boundary == 'queued' else []
            tmux('new-session', '-d', '-s', 'owner', '-x', '140', '-y', '40',
                 shlex.join([*CLI, 'manager', 'terminal', 'screen', mid, *display, '--sandbox', 'danger-full-access', '--ask-for-approval', 'never']))
            def registered():
                live = owner()
                if live: return live
                screen = tmux('capture-pane', '-p', '-t', 'owner')
                if 'Trust all and continue' in screen:
                    tmux('send-keys', '-t', 'owner', '2', 'Enter')
                elif any(x in screen.lower() for x in ['enter to continue', 'trust this', 'trust and enable', 'press enter']): tmux('send-keys', '-t', 'owner', 'Enter')
            old = wait('native terminal registration', registered)
        else: old = open_managed()
        key = str(uuid.uuid4())
        payload = 'T5 attached receipt ' + key
        attachment = {'mediaType': 'text/plain', 'name': 'order.txt', 'data': base64.b64encode(payload.encode()).decode()}
        send = {'text': ORDER, 'images': [attachment], 'idempotencyKey': key}
        try: call(route + '/messages', send)
        except (ConnectionError, http.client.RemoteDisconnected): pass
        wait('controlled process crash', lambda: cockpit.poll() == -signal.SIGKILL)
        cut = json.loads((root / 'cut.json').read_text())['message']
        rows = [json.loads(line) for line in (manager_dir / 'chat.ndjson').read_text().splitlines()]
        state = [r for r in rows if r.get('id') == cut['id']][-1]['terminalDelivery']['status']
        assert state == ('queued' if boundary == 'queued' else 'submitting'), state
        print(f'{boundary}: cockpit killed with durable status {state}', flush=True)
        start()
        # A client can lose the HTTP response at either boundary.
        assert call(route + '/messages', send) == {'ok': True, 'attachments': 1}
        if boundary == 'submitting':
            def unconfirmed():
                if starts.exists(): raise AssertionError('Unconfirmed input was resubmitted to the worker')
                message, = [m for m in call(route + '/messages')['messages'] if m.get('text') == ORDER]
                return message.get('terminalDelivery', {}).get('status') == 'uncertain'
            wait('visible unconfirmed input', unconfirmed, 95)
            journal = root / 'inspections.jsonl'
            def reviewed():
                state = json.loads((manager_dir / 'state.json').read_text())
                return journal.exists() and not state['followups'] and not state.get('terminalWake')
            wait('the manager checks the original order and finishes the review', reviewed, 95)
            inspection, = map(json.loads, journal.read_text().splitlines())
            assert inspection == {'id': cut['id'], 'file': cut['attachments'][0]['file'], 'count': 0}, inspection
            assert unconfirmed() and not effects.exists()
            print(json.dumps({'runner': runner, 'cut': boundary, 'state': 'uncertain', 'managerInspections': 1, 'workerStarts': 0, 'effects': 0}), flush=True)
            return
        def completed():
            rows = call(route + '/messages')['messages']
            found = [m for m in rows if m.get('text') == ORDER]
            if len(found) > 1: raise AssertionError(f'HTTP retry created {len(found)} distinct order IDs')
            return (found and found[0].get('terminalDelivery', {}).get('status') == 'delivered' and
                    any(m.get('text') == 'T5 fixture complete' for m in rows) and effects.exists())
        wait('one delivered input and downstream worker', completed, 95)
        rows = call(route + '/messages')['messages']
        message, = [m for m in rows if m.get('text') == ORDER]
        effect, = [json.loads(line) for line in effects.read_text().splitlines()]
        worker, = [int(pid) for pid in starts.read_text().splitlines()]
        assert worker == effect['worker'] and effect['body'] == payload
        assert cut['id'] == message['id'] == 'client:' + key and cut['attachments'] == message['attachments']
        assert list((manager_dir / 'attachments').iterdir()) == [Path(effect['path'])]
        if runner == 'codex':
            query = '''import { withCodexTerminal } from MODULE;
              const [socket, thread] = process.argv.slice(1);
              console.log(JSON.stringify(await withCodexTerminal(t => t.messages(thread), socket)));'''.replace(
                'MODULE', json.dumps((CHECKOUT / 'packages/cezar/src/managers/codex-terminal.ts').as_uri()))
            transcript = json.loads(run(*CLI[:3], '--input-type=module', '-e', query, old['socket'], old['threadId']))
            native, = [item for item in transcript['messages'] if item.get('kind') == 'user' and ORDER in item['text']]
            assert native['clientId'] == message['id'] and effect['path'] in native['text']
            tmux('send-keys', '-l', '-t', 'owner', '/exit')
            wait('native exit command', lambda: '/exit' in tmux('capture-pane', '-p', '-t', 'owner'))
            tmux('send-keys', '-t', 'owner', 'Enter')
            wait('old owner released', lambda: not owner())
            if boundary == 'queued':
                followup = 'Please confirm the completed order'
                call(route + '/messages', {'text': followup, 'idempotencyKey': str(uuid.uuid4())})
                wait('unattended replacement', lambda: (o if (o := owner()) and o['generation'] != old['generation'] else None))
            screen = call(route + '/connect-terminal', {})
            assert screen['kind'] == 'terminal', screen
            if boundary == 'queued':
                assert not screen['created'], screen
                again = call(route + '/connect-terminal', {})
                assert not again['created'] and again['session']['id'] == screen['session']['id']
                def followup_delivered():
                    row, = [m for m in call(route + '/messages')['messages'] if m.get('text') == followup]
                    return row.get('terminalDelivery', {}).get('status') == 'delivered'
                wait('follow-up on the shared replacement', followup_delivered)
                replay = call(route + '/native-terminal/' + screen['session']['id'] + '/output?cursor=0')
                assert replay['data'] and not replay['truncated'] and '\x1b[?1049h' not in replay['data'], 'Recovery changed the native display mode'
                active = [s['id'] for s in call(route + '/native-terminal')['sessions'] if s['exitCode'] is None]
                assert active == [screen['session']['id']], active
                assert len(starts.read_text().splitlines()) == len(effects.read_text().splitlines()) == 1
                print('Two desktop visits joined the unattended replacement. The follow-up was delivered and the worker ran once.', flush=True)
            new = wait('replacement bound', lambda: (o if (o := owner()) and o['generation'] != old['generation'] else None))
        else:
            # The service must already have recovered without a screen request.
            saved = json.loads((manager_dir / 'terminal/opencode-managed.json').read_text())
            new = {**saved, 'threadId': saved['sessionId']}
            native_rows = json.loads(run('opencode', 'api', 'session.message.list', '--param', 'sessionID=' + old['threadId']))['data']
            native, = [item for item in native_rows if item['type'] == 'user' and ORDER in item['text']]
            expected = 'msg_cezar_' + hashlib.sha256(message['id'].encode()).hexdigest()
            assert native['id'] == message['terminalDelivery']['receiptId'] == expected
            if boundary == 'accepted': assert cut['terminalDelivery']['receiptId'] == expected
            assert effect['path'] in native['text']
        assert new['generation'] != old['generation']
        assert new['threadId'] == old['threadId']
        try:
            call(route + '/terminal-owner?projectId=sales&generation=' + old['generation'] + '&threadId=' + old['threadId'])
        except urllib.error.HTTPError as e:
            assert e.code == 409, e.code
        else:
            raise AssertionError('The restarted cockpit authorized the retired callback')
        shim = manager_dir / 'terminal' / (old['generation'] + '-cez-manager')
        late = subprocess.run([shim, 'status'], cwd=project, env={**env, ('CODEX_THREAD_ID' if runner == 'codex' else 'OPENCODE_SESSION_ID'): old['threadId']},
                              capture_output=True, text=True, timeout=15)
        assert late.returncode != 0 and 'does not own' in late.stderr, late.stderr[-400:]
        if runner == 'codex' and boundary == 'queued':
            cockpit.terminate()
            cockpit.wait(timeout=15)
            reports = finish_workers(project, 'sales', mid, env)
            start()
            def work_done():
                state = json.loads((manager_dir / 'state.json').read_text())
                history = call(route + '/messages')['messages']
                return (not state.get('terminalWake') and not state['followups'] and
                        sum(bool(m.get('taskReport')) for m in history) == len(reports) and
                        any(m.get('jobName') == 'Order check' for m in history))
            wait('off-screen worker reports and scheduled check', work_done, 90)
            transcript = json.loads(run(*CLI[:3], '--input-type=module', '-e', query, old['socket'], old['threadId']))
            inputs = [m['text'] for m in transcript['messages'] if m['kind'] == 'user']
            batches = [batch for text in inputs if (batch := re.findall(r'CEDAR-\d{3}', text))]
            verify_reports(reports, batches, call(route + '/messages')['messages'])
            assert sum('OAK-634' in text for text in inputs) == 1
            requests_before = model.request_count
            cockpit.terminate()
            cockpit.wait(timeout=15)
            head = 'ab' * 20
            polls, passing = install_pending_check(root, env, head)
            parked = json.loads(run(*CLI[:3], str(HERE / 'offline-ci-wait.ts'), str(project), 'sales', mid, head))
            def check_state(): return call('/api/v1/p/sales/runs/' + parked['id'])
            start()
            wait('first pending CI observation', lambda: polls.exists() and polls.read_text().splitlines())
            assert check_state()['ciWait'] == parked['ciWait']
            cockpit.terminate()
            cockpit.wait(timeout=15)
            before = len(polls.read_text().splitlines())
            start()
            wait('two more unchanged CI observations after restart', lambda: len(polls.read_text().splitlines()) >= before + 2)
            assert check_state()['ciWait'] == parked['ciWait'] and set(polls.read_text().splitlines()) == {'PENDING'}
            assert work_done() and model.request_count == requests_before
            passing.touch()
            def check_report():
                history = call(route + '/messages')['messages']
                state = json.loads((manager_dir / 'state.json').read_text())
                return (any(m.get('taskReport', {}).get('runId') == parked['id'] for m in history) and
                        not state.get('terminalWake') and not state['followups'] and model.request_count > requests_before)
            wait('manager follows up on completed CI', check_report, 90)
            assert model.request_count == requests_before + 1
            assert check_state()['graphState']['outputs']['ci']['status'] == 'passing'
            assert len(starts.read_text().splitlines()) == 1
            print('All 21 reports reached Codex in two batches. Pending CI kept its deadline across restart and used zero model requests. Passing CI woke the manager once.', flush=True)
        print(json.dumps({'runner': runner, 'cut': boundary, 'clientId': message['id'], 'attachmentSHA256': hashlib.sha256(payload.encode()).hexdigest(),
                          'harnessReceipt': cut['terminalDelivery'].get('receiptId') or message['terminalDelivery'].get('receiptId'), 'workerStarts': 1, 'effects': 1,
                          'oldOwnerRejected': True, 'sameThread': True}), flush=True)
    except Exception:
        if (root / 'mux').exists():
            try: print(tmux('capture-pane', '-p', '-t', 'owner')[-1800:], flush=True)
            except Exception: pass
        raise
    finally:
        if runner == 'codex': subprocess.run(['tmux','-S',str(root/'mux'),'kill-server'],env=env,capture_output=True)
        if cockpit and cockpit.poll() is None:
            cockpit.terminate()
            try: cockpit.wait(timeout=8)
            except subprocess.TimeoutExpired: cockpit.kill(); cockpit.wait()
        stop = ['codex', 'app-server', 'daemon', 'stop'] if runner == 'codex' else ['opencode', 'service', 'stop']
        subprocess.run(stop, env=env, capture_output=True, timeout=20)
        if named_env:
            subprocess.run(stop, env=named_env, capture_output=True, timeout=20)
        log.close()


if __name__ == '__main__':
    if sys.argv[1:2] == ['--run']:
        os.execvp('unshare', ['unshare','-Urn',sys.executable,str(Path(__file__).resolve()),'--isolated',*sys.argv[2:]])
    if sys.argv[1:2] != ['--isolated'] or [n for _,n in socket.if_nameindex()] != ['lo']: sys.exit(__doc__)
    subprocess.run(['ip','link','set','lo','up'], check=True)
    runner = 'opencode' if '--opencode' in sys.argv else 'codex'
    for cut in [arg for arg in sys.argv[2:] if arg != '--opencode'] or ['queued','accepted']:
        assert cut in ('queued','submitting','accepted','visibility', 'simultaneous-open', 'simultaneous-chat', 'consecutive-chat') or (cut in ('quota', 'service-outage', 'shell-options', 'settings-effort', 'hosted-account', 'offline-account') and runner == 'codex') or (cut == 'model-reset' and runner == 'opencode')
        with tempfile.TemporaryDirectory(prefix='cez-t5-') as directory, ThreadingHTTPServer(('127.0.0.1',0), OpenCodeChat if runner == 'opencode' else Responses) as model:
            threading.Thread(target=model.serve_forever,daemon=True).start()
            trial(Path(directory), cut, model, runner)
