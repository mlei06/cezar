"""Exercise the real local cockpit, PTY and manager routes inside opencode-terminal.py's loopback fixture."""
import json
import re
import shlex
import socket
import subprocess
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path


def cockpit_probe(root, project, env, model):
    checkout = Path(__file__).resolve().parents[4]
    home = root / 'cezar'
    home.mkdir()
    orders = root / 'orders'
    subprocess.run(['git', 'init', '-q', str(orders)], env=env, check=True)
    (orders / '.ai/cezar').mkdir(parents=True)
    (orders / '.ai/cezar/config.json').write_text(json.dumps({'defaultRunner': 'opencode'}))
    (home / 'config.json').write_text(json.dumps({'projects': [
        {'id': 'sales', 'name': 'Sales', 'root': str(project)}, {'id': 'orders', 'name': 'Orders', 'root': str(orders)}]}))
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        port = sock.getsockname()[1]
    base = f'http://127.0.0.1:{port}'
    route = '/api/v1/workspace/managers'
    env = dict(env, CEZ_HOME=str(home), CEZ_AUTO_PROJECT_MANAGERS='0', CEZ_NO_BANNER='1', CEZ_TELEMETRY='0')
    def call(path, body=None, headers=None):
        req = urllib.request.Request(base + path, data=json.dumps(body).encode() if body is not None else None,
                                     headers={'Content-Type': 'application/json', **(headers or {})})
        with urllib.request.urlopen(req, timeout=20) as response:
            data = response.read()
            return json.loads(data) if data else None

    def until(label, check, timeout=20):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            try:
                result = check()
                if result:
                    return result
            except ConnectionRefusedError:
                pass
            except urllib.error.URLError as e:
                if isinstance(e, urllib.error.HTTPError): raise
            time.sleep(.2)
        raise RuntimeError('Timed out waiting for ' + label)

    mux = ['tmux', '-S', str(root / 'enrollment.sock')]
    def terminal(*args):
        return subprocess.check_output([*mux, *args], env=dict(env, CEZ_API_URL=base), cwd=orders, text=True)
    command = ['node', '--import', str(checkout / 'node_modules/tsx/dist/loader.mjs'),
               str(checkout / 'packages/cezar/src/index.ts'), '--repo', str(project), '--port', str(port), '--no-open']
    with (root / 'cockpit.log').open('w+') as log:
        cockpit = subprocess.Popen(command, cwd=project, env=env, stdout=log, stderr=log)
        try:
            until('cockpit', lambda: call(route))
            manager = call(route, {'instructions': 'Role marker ORIOLE', 'projects': ['sales'],
                                   'runner': 'opencode', 'autonomous': True, 'cronMinutes': 0})
            path = route + '/' + manager['id']
            connect = lambda: call(path + '/connect-terminal', {})
            assert call(path + '/connect-terminal', {'codexArgs': []}) == {'kind': 'ordinary'}
            screen = connect()
            assert screen['kind'] == 'terminal' and screen['created'], screen
            assert call(path + '/connect-terminal', {'codexArgs': []}) == {'kind': 'ordinary'}
            assert connect()['session']['id'] == screen['session']['id']
            pty = path + '/native-terminal/' + screen['session']['id']
            def output():
                return re.sub(r'\x1b\[[0-?]*[ -/]*[@-~]', '', call(pty + '/output')['data'])
            def type_text(data):
                assert call(pty + '/input', {'data': data})['delivered']
            def rows():
                return call(path + '/messages')['messages']
            saved = json.loads(next(home.rglob('opencode-managed.json')).read_text())
            def active_owner():
                query = '?generation=' + saved['generation'] + '&projectId=sales&threadId=' + saved['sessionId']
                try:
                    call(path + '/terminal-owner' + query)
                    return True
                except urllib.error.HTTPError as e:
                    if e.code != 409: raise
                    return False
            until('verified foreground route', active_owner)
            until('rendered native composer', lambda: 'Build' in output())

            type_text('cockpit-unsent-draft')
            until('native composer draft', lambda: 'cockpit-unsent-draft' in output())
            text = 'First input from the Cezar cockpit'
            call(path + '/messages', {'text': text})
            until('one reconciled cockpit user row', lambda: any(m.get('text') == text and
                  m.get('terminalDelivery', {}).get('status') == 'delivered' for m in rows()))
            until('mirrored reply', lambda: any(m.get('kind') == 'assistant' and m.get('text') == 'Fixture reply with role' for m in rows()))
            assert sum(m.get('text') == text for m in rows()) == 1
            call(path + '/messages', {'text': 'Use the scoped Cezar command now'})
            until('native manager tool returned scoped project records', lambda: any(
                m.get('kind') == 'assistant' and m.get('text') == 'Scoped command ran successfully' for m in rows()))
            assert all('cockpit-unsent-draft' not in r for r in model.requests)
            delivered = next(m['terminalDelivery'] for m in rows() if m.get('text') == text)
            query = '?generation=' + delivered['generation'] + '&projectId=sales&threadId='
            call(path + '/terminal-owner' + query + delivered['threadId'])
            try:
                call(path + '/terminal-owner' + query + 'ses_other')
                raise AssertionError('Sibling identity accepted')
            except urllib.error.HTTPError as e:
                assert e.code == 409
            type_text('\x15')
            type_text('/new')
            until('new session command', lambda: 'New session' in output())
            type_text('\r')
            until('new composer', lambda: 'Ask anything' in output())
            try:
                call(path + '/terminal-owner' + query + delivered['threadId'])
                raise AssertionError('Retired foreground accepted')
            except urllib.error.HTTPError as e:
                assert e.code == 409
            pending = 'Cezar message while the native route is away'
            call(path + '/messages', {'text': pending})
            until('pending input', lambda: any(m.get('text') == pending and
                  m.get('terminalDelivery', {}).get('status') == 'queued' for m in rows()))
            type_text('\x03\x03')
            until('terminal exit', lambda: any(s.get('id') == screen['session']['id'] and
                  s['exitCode'] is not None for s in call(path + '/native-terminal')['sessions']))
            offline = 'Message queued after the managed terminal closed'
            call(path + '/messages', {'text': offline})
            until('closed owner pending input', lambda: any(m.get('text') == offline and
                  m.get('terminalDelivery', {}).get('status') == 'queued' for m in rows()))
            reopened = connect()
            assert reopened['kind'] == 'terminal' and reopened['session']['id'] != screen['session']['id']
            until('replayed pending input', lambda: any(m.get('text') == pending and
                  m.get('terminalDelivery', {}).get('status') == 'delivered' for m in rows()))
            recovered = next(m['terminalDelivery'] for m in rows() if m.get('text') == pending)
            assert recovered['threadId'] == delivered['threadId']
            until('closed-owner input reconciled on reopen', lambda: any(m.get('text') == offline and
                  m.get('terminalDelivery', {}).get('status') == 'delivered' for m in rows()))
            assert sum(m.get('text') == pending for m in rows()) == 1
            other = call(route, {'instructions': 'Role marker ORIOLE', 'projects': ['orders'], 'autonomous': True, 'cronMinutes': 0})
            other_path = route + '/' + other['id'] + '/connect-terminal'
            for action in ['remove', 'install']:
                subprocess.run([*command[:4], 'manager', 'terminal', action], env=env, cwd=orders, check=True)
                if action == 'remove':
                    assert call(other_path, {'shellRunner': 'opencode'}) == {'kind': 'ordinary'}
                assert not (orders / '.codex').exists()
            shell_setup = subprocess.check_output([*command[:4], 'manager', 'terminal', 'shell'], env=env, cwd=orders, text=True)
            launch = root / 'enrolled.bash'
            launch.write_text(shell_setup + '\nopencode\n')
            def open_shell(name):
                terminal('new-session', '-d', '-s', name, '-x', '130', '-y', '40', shlex.join(['bash', str(launch)]))
                def editor_ready():
                    pane = terminal('capture-pane', '-p', '-t', name)
                    return 'ctrl+p commands' in pane.lower() or 'Build · Fixture' in pane or 'Ask anything' in pane
                try: until('OpenCode editor in ' + name, editor_ready)
                except RuntimeError:
                    print(terminal('capture-pane', '-p', '-t', name).strip()[-700:], flush=True)
                    raise
            with ThreadPoolExecutor(2) as workers:
                first = workers.submit(open_shell, 'first')
                assert call(other_path, {'codexArgs': []}) == {'kind': 'ordinary'}
                first.result()
            shared = call(other_path, {})
            assert shared['kind'] == 'terminal' and shared['created'] is False
            assert shared['session']['label'] == 'Project manager · OpenCode'
            terminal('send-keys', '-t', 'first', '-l', 'First shell-owned order')
            until('first shell input', lambda: 'First shell-owned order' in terminal('capture-pane', '-p', '-t', 'first'))
            terminal('send-keys', '-t', 'first', 'Enter')
            first_request = until('first managed request', lambda: next((r for r in model.requests if 'First shell-owned order' in r), None))
            assert 'Role marker ORIOLE' in first_request
            open_shell('second')
            terminal('send-keys', '-t', 'second', '-l', 'independent-editor')
            until('second private draft', lambda: 'independent-editor' in terminal('capture-pane', '-p', '-t', 'second'))
            assert 'independent-editor' not in terminal('capture-pane', '-p', '-t', 'first')
            assert call(other_path, {})['session']['id'] == shared['session']['id']
            terminal('send-keys', '-t', 'second', 'Enter')
            ordinary_request = until('ordinary request', lambda: next((r for r in model.requests if 'independent-editor' in r), None))
            assert 'Role marker ORIOLE' not in ordinary_request
            terminal('kill-session', '-t', 'first')
            assert call(other_path, {})['session']['id'] == shared['session']['id']
            fake_codex = root / 'ordinary-codex'
            fake_codex.write_text('#!/bin/sh\ntouch ' + shlex.quote(str(root / 'ordinary-codex-ran')) + '\n')
            fake_codex.chmod(0o700)
            shell = [*command[:4], 'manager', 'terminal', 'auto']
            subprocess.run(['script', '-qefc', shlex.join(shell), '/dev/null'], env=dict(env, CEZ_CODEX_BIN=str(fake_codex)),
                           cwd=orders, stdin=subprocess.DEVNULL, timeout=15, check=True)
            assert (root / 'ordinary-codex-ran').exists() and not (orders / '.codex/hooks.json').exists()
            # Rehearse a cold service with a saved worker report and a job already due.
            cockpit.terminate()
            cockpit.wait(timeout=15)
            manager_dir = home / 'managers' / other['id']
            state_file = manager_dir / 'state.json'
            state = json.loads(state_file.read_text()) if state_file.exists() else {}
            state['followups'] = [{'ledger': 'orders/fixture-worker/completed', 'line': 'Verify the worker result CEDAR-291.'}]
            state_file.write_text(json.dumps(state))
            config_file = home / 'managers.json'
            config = json.loads(config_file.read_text())
            scheduled = next(m for m in config['managers'] if m['id'] == other['id'])
            scheduled['jobs'] = [{'id':'check-orders', 'name':'Order check', 'prompt':'Check order OAK-634.',
                                  'enabled':True, 'everyMinutes':60, 'lastRunAt':'2000-01-01T00:00:00Z'}]
            config_file.write_text(json.dumps(config))
            saved_session = json.loads((manager_dir / 'terminal/opencode-managed.json').read_text())['sessionId']
            cockpit = subprocess.Popen(command, cwd=project, env=env, stdout=log, stderr=log)
            until('cockpit restart', lambda: call(route))
            def settled():
                current = json.loads(state_file.read_text())
                jobs = call(route + '/' + other['id'] + '/messages')['messages']
                return not current.get('terminalWake') and not current['followups'] and any(m.get('jobName') == 'Order check' for m in jobs)
            until('off-screen worker and scheduled job', settled, timeout=90)
            native = json.loads(subprocess.check_output(['opencode', 'api', 'session.message.list', '--param',
                                'sessionID=' + saved_session], env=env, cwd=orders, text=True))['data']
            for marker in ['CEDAR-291', 'OAK-634']:
                assert sum(m['type'] == 'user' and marker in m.get('text','') for m in native) == 1
            history = call(route + '/' + other['id'] + '/messages')['messages']
            assert not any('CEDAR-291' in m.get('text','') or 'OAK-634' in m.get('text','') for m in history if m['kind'] == 'user')
            assert sum(m.get('jobName') == 'Order check' for m in history) == 1
            print('Off-screen recovery delivered one saved worker report and one due job on the original OpenCode session.', flush=True)
            print('The non-boot project selected its own default OpenCode runner during a concurrent bare Codex launch.', flush=True)
            print('Cezar screen joined one PTY, mirrored a cockpit send/reply, rejected foreign and /new '
                  'ownership, and delivered the queued input once on explicit same-session reopen.', flush=True)
        except Exception:
            log.flush()
            log.seek(0)
            print(log.read()[-1400:], flush=True)
            raise
        finally:
            subprocess.run([*mux, 'kill-server'], env=env, capture_output=True)
            cockpit.terminate()
            try:
                cockpit.wait(timeout=10)
            except subprocess.TimeoutExpired:
                cockpit.kill()
                cockpit.wait()
