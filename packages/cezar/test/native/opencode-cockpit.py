"""Exercise the real local cockpit, PTY and manager routes inside opencode-terminal.py's loopback fixture."""
import hashlib
import json
import re
import shlex
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

sys.dont_write_bytecode = True
from worker_reports import finish_workers, verify_reports


def cockpit_probe(root, project, env, model, built=False, previous=None):
    checkout = Path(__file__).resolve().parents[4]
    home = root / 'cezar'
    home.mkdir()
    orders = root / 'orders'
    subprocess.run(['git', 'init', '-q', str(orders)], env=env, check=True)
    (orders / '.ai/cezar').mkdir(parents=True)
    (orders / '.ai/cezar/config.json').write_text(json.dumps({'defaultRunner': 'opencode'}))
    skill = orders / '.agents/skills/order-lookup'
    skill.mkdir(parents=True)
    (skill / 'SKILL.md').write_text('---\nname: order-lookup\ndescription: Look up an order.\n---\nThe order marker is TANAGER.\n')
    (orders / 'opencode.json').write_text(json.dumps({'commands': {
        'review-order': {'description': 'Review a fixture order', 'template': 'ORDER-REVIEW $ARGUMENTS'},
        'delegate-order': {'description': 'Delegate a fixture order', 'template': 'CHILD-ORDER $ARGUMENTS', 'subagent': True},
    }}))
    command_plugin = orders / '.opencode/plugins/fixture-order-stamp.ts'
    command_plugin.parent.mkdir(parents=True)
    stamped = root / 'stamped-orders.jsonl'
    command_plugin.write_text('''
import { appendFileSync } from 'node:fs';
export default { id: 'fixture.order-stamp', async setup(ctx) {
  await ctx.command.transform(editor => editor.add({
    name: 'stamp-order', description: 'Stamp a fixture order',
    async execute({sessionID, prompt}) {
      appendFileSync(OUTPUT, JSON.stringify({sessionID, text: prompt.text}) + '\\n');
    },
  }));
}};
'''.replace('OUTPUT', json.dumps(str(stamped))))
    (home / 'config.json').write_text(json.dumps({'projects': [
        {'id': 'sales', 'name': 'Sales', 'root': str(project)}, {'id': 'orders', 'name': 'Orders', 'root': str(orders)}]}))
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        port = sock.getsockname()[1]
    base = f'http://127.0.0.1:{port}'
    route = '/api/v1/workspace/managers'
    env = dict(env, CEZ_HOME=str(home), CEZ_AUTO_PROJECT_MANAGERS='0', CEZ_NO_BANNER='1', CEZ_TELEMETRY='0')
    # Fail one Cezar session lookup during the model-free command. All terminal
    # and service operations still run the installed OpenCode executable.
    fail_lookup, failed_lookup = root / 'fail-next-lookup', root / 'failed-lookup'
    opencode = root / 'opencode-with-lookup-outage'
    opencode.write_text('#!/bin/sh\nif [ "$1" = api ] && [ "$2" = session.get ] && [ -f ' + shlex.quote(str(fail_lookup))
        + ' ]; then mv ' + shlex.quote(str(fail_lookup)) + ' ' + shlex.quote(str(failed_lookup))
        + '; exit 69; fi\nexec opencode "$@"\n')
    opencode.chmod(0o700)
    env['CEZ_OPENCODE_BIN'] = str(opencode)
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
    cli = (['node', str(checkout / 'packages/cezar/dist/index.js')] if built else
           ['node', '--import', str(checkout / 'node_modules/tsx/dist/loader.mjs'), str(checkout / 'packages/cezar/src/index.ts')])
    command = [*cli, '--repo', str(project), '--port', str(port), '--no-open']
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
            hook = '.opencode/plugins/cezar-manager-session.ts'
            assert (project / hook).is_symlink()
            subprocess.run(['git', 'check-ignore', '-q', '--', hook], cwd=project, env=env, check=True)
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
            payload = {'text': pending}
            if previous:
                import base64
                payload['images'] = [{'name':'sales.txt','mediaType':'text/plain','data':base64.b64encode(b'Pine 30').decode()}]
            call(path + '/messages', payload)
            until('pending input', lambda: any(m.get('text') == pending and
                  m.get('terminalDelivery', {}).get('status') == 'queued' for m in rows()))
            if previous:
                from rollback_trial import rollback_trial
                original, = [m for m in rows() if m.get('text') == pending]
                rollback_trial(base, manager['id'], project, home, env, cli, previous, cockpit, command, log,
                               original, b'Pine 30', until)
                return
            draft = 'First native text after project reset'
            model.primary_requests = []
            type_text(draft)
            until('private draft on the new home screen', lambda: draft in output())
            assert all(draft not in r for r in model.requests)
            model.hold_prompt, model.finish_turn = draft, threading.Event()
            type_text('\r')
            request = until('first native turn after reset', lambda: next((r for r in model.primary_requests
                if json.loads(r)[-1].get('content') == draft), None))
            def restart_blocked(): return any(manager['name'] in row for row in call('/api/v1/workspace/self-update')['restartBlockers'])
            try:
                until('running native keyboard turn in the manager screen', lambda: call(path)['status'] == 'working')
                assert restart_blocked(), 'A pending restart could interrupt the OpenCode turn'
            finally:
                model.finish_turn.set()
            assert 'Role marker ORIOLE' in request, 'The first native prompt lost its project role'
            until('queued cockpit input follows the reset', lambda: any(m.get('text') == pending and
                  m.get('terminalDelivery', {}).get('status') == 'delivered' for m in rows()))
            replacement = next(m['terminalDelivery']['threadId'] for m in rows() if m.get('text') == pending)
            assert replacement != delivered['threadId']
            call(path + '/terminal-owner' + query + replacement)
            def instructions(session):
                raw = subprocess.check_output(['opencode', 'api', 'experimental.session.instructions.entry.list',
                    '--param', 'sessionID=' + session], env=env, cwd=project, text=True)
                return json.loads(raw)['data']
            until('retired native session loses its manager instructions',
                  lambda: not any(i['key'] == 'cezar-manager' for i in instructions(delivered['threadId'])))
            until('native keyboard turn mirrored under replacement session', lambda: any(
                m.get('text') == draft and replacement in m['id'] for m in rows()))
            assert sum(json.loads(r)[-1].get('content') == pending for r in model.primary_requests) == 1
            until('idle manager releases restart while OpenCode stays open', lambda: call(path)['status'] == 'idle' and not restart_blocked())
            from client_note import verify_client_notes, verify_saved_notes
            def handle_note_prompt(surface, prompt, check):
                model.hold_prompt, model.finish_turn = prompt, threading.Event()
                if surface == 'cockpit':
                    call(path + '/messages', {'text': prompt})
                else:
                    type_text(prompt)
                    until('client request in composer', lambda: prompt in output())
                    type_text('\r')
                try:
                    until('client request reaches the provider', lambda: any(
                        json.loads(r)[-1].get('content') == prompt for r in model.primary_requests))
                    until('client request is working', lambda: call(path)['status'] == 'working')
                    check()
                finally:
                    model.finish_turn.set()
                until('client request complete', lambda: call(path)['status'] == 'idle')
            note_receipts = verify_client_notes(lambda suffix, body: call(path + suffix, body), handle_note_prompt, rows, until)
            type_text('\x03\x03')
            until('terminal exit', lambda: any(s.get('id') == screen['session']['id'] and
                  s['exitCode'] is not None for s in call(path + '/native-terminal')['sessions']))
            until('closed terminal releases its project hook', lambda: not (project / hook).is_symlink())
            offline = 'Message queued after the managed terminal closed'
            call(path + '/messages', {'text': offline})
            until('closed owner pending input', lambda: any(m.get('text') == offline and
                  m.get('terminalDelivery', {}).get('status') == 'queued' for m in rows()))
            reopened = connect()
            assert reopened['kind'] == 'terminal' and reopened['session']['id'] != screen['session']['id']
            until('replayed pending input', lambda: any(m.get('text') == pending and
                  m.get('terminalDelivery', {}).get('status') == 'delivered' for m in rows()))
            recovered = next(m['terminalDelivery'] for m in rows() if m.get('text') == pending)
            assert recovered['threadId'] == replacement
            until('closed-owner input reconciled on reopen', lambda: any(m.get('text') == offline and
                  m.get('terminalDelivery', {}).get('status') == 'delivered' for m in rows()))
            assert sum(m.get('text') == pending for m in rows()) == 1
            other = call(route, {'instructions': 'Role marker ORIOLE', 'projects': ['orders'], 'autonomous': True, 'cronMinutes': 0})
            other_path = route + '/' + other['id'] + '/connect-terminal'
            for action in ['remove', 'install']:
                subprocess.run([*cli, 'manager', 'terminal', action], env=env, cwd=orders, check=True)
                if action == 'remove':
                    assert call(other_path, {'shellRunner': 'opencode'}) == {'kind': 'ordinary'}
                assert not (orders / '.codex').exists()
            shell_setup = subprocess.check_output([*cli, 'manager', 'terminal', 'shell'], env=env, cwd=orders, text=True)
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
            first_text = 'First shell-owned order'
            order_chat = route + '/' + other['id'] + '/messages'
            call(order_chat, {'text': first_text})
            def received_first_order():
                history = call(order_chat)['messages']
                sent = [m for m in history if m.get('text') == first_text]
                replies = [m for m in history if m.get('text') == 'Fixture reply with role']
                return len(sent) == len(replies) == 1 and sent[0].get('terminalDelivery', {}).get('status') == 'delivered'
            until('first cockpit request and reply in the untouched project shell', received_first_order)
            first_request, = [r for r in model.primary_requests if json.loads(r)[-1].get('content') == first_text]
            assert 'Role marker ORIOLE' in first_request
            open_shell('second')
            terminal('send-keys', '-t', 'second', '-l', 'independent-editor')
            until('second private draft', lambda: 'independent-editor' in terminal('capture-pane', '-p', '-t', 'second'))
            assert 'independent-editor' not in terminal('capture-pane', '-p', '-t', 'first')
            assert call(other_path, {})['session']['id'] == shared['session']['id']
            model.hold_prompt, model.finish_turn = 'independent-editor', threading.Event()
            terminal('send-keys', '-t', 'second', 'Enter')
            try:
                ordinary_request = until('ordinary request', lambda: next((r for r in model.primary_requests
                    if json.loads(r)[-1].get('content') == 'independent-editor'), None))
                assert call(route + '/' + other['id'])['status'] == 'idle'
                assert not any(other['name'] in row for row in call('/api/v1/workspace/self-update')['restartBlockers'])
            finally:
                model.finish_turn.set()
            assert 'Role marker ORIOLE' not in ordinary_request
            manager_dir = home / 'managers' / other['id']
            checkpoint = manager_dir / 'terminal/opencode-managed.json'
            initial_order_session = json.loads(checkpoint.read_text())['sessionId']
            def view(): return terminal('capture-pane', '-p', '-t', 'first')
            def enter_command(command_name, title):
                terminal('send-keys', '-t', 'first', '-l', command_name)
                until('native command ' + command_name, lambda: title in view())
                terminal('send-keys', '-t', 'first', 'Enter')
            enter_command('/new', 'New session')
            until('new order composer', lambda: 'Ask anything' in view())
            def submit_skill(pane):
                def contents(): return terminal('capture-pane', '-p', '-t', pane)
                terminal('send-keys', '-t', pane, '-l', '/skills')
                until('native skills command', lambda: re.search(r'/skills\s+Skills', contents()))
                terminal('send-keys', '-t', pane, 'Enter')
                until('order skill available', lambda: 'order-lookup' in contents())
                terminal('send-keys', '-t', pane, '-l', 'order-lookup')
                until('order skill selected', lambda: 'OpenCode itself' not in contents())
                terminal('send-keys', '-t', pane, 'Enter')
                until('selected skill in native composer', lambda: '@order-lookup' in contents())
                terminal('send-keys', '-t', pane, 'Enter')
            submit_skill('first')
            until('first native skill after reset includes project charter', lambda: any(
                'TANAGER' in r and 'Role marker ORIOLE' in r for r in model.primary_requests))
            saved_order_session = json.loads(checkpoint.read_text())['sessionId']
            assert saved_order_session != initial_order_session
            def fresh_command(pane, name, description, argument):
                def contents(): return terminal('capture-pane', '-p', '-t', pane)
                terminal('send-keys', '-t', pane, '-l', '/new')
                until('native reset menu', lambda: re.search(r'/new\s+New session', contents()))
                terminal('send-keys', '-t', pane, 'Enter')
                until('fresh command composer', lambda: 'Ask anything' in contents())
                terminal('send-keys', '-t', pane, '-l', '/' + name)
                until('server command ' + name, lambda: description in contents())
                terminal('send-keys', '-t', pane, '-l', ' ' + argument)
                until('complete command arguments', lambda: '/' + name + ' ' + argument in contents() and description not in contents())
                terminal('send-keys', '-t', pane, 'Enter')
            fresh_command('first', 'review-order', 'Review a fixture order', 'PEONY-847')
            review = until('first custom command in new manager', lambda: next((r for r in model.primary_requests
                if 'ORDER-REVIEW PEONY-847' in str(json.loads(r)[-1].get('content'))), None))
            assert 'Role marker ORIOLE' in review
            reviewed_session = json.loads(checkpoint.read_text())['sessionId']
            assert reviewed_session != saved_order_session
            fresh_command('second', 'review-order', 'Review a fixture order', 'SIBLING-934')
            sibling = until('independent terminal command', lambda: next((r for r in model.primary_requests
                if 'ORDER-REVIEW SIBLING-934' in str(json.loads(r)[-1].get('content'))), None))
            assert 'Role marker ORIOLE' not in sibling and json.loads(checkpoint.read_text())['sessionId'] == reviewed_session

            fresh_command('first', 'delegate-order', 'Delegate a fixture order', 'KITE-835')
            child = until('delegated native command', lambda: next((r for r in model.primary_requests
                if 'CHILD-ORDER KITE-835' in str(json.loads(r)[-1].get('content'))), None))
            assert 'Role marker ORIOLE' not in child, 'A command child received the project manager role'
            until('new parent tracked for a delegated command', lambda: json.loads(checkpoint.read_text())['sessionId'] != reviewed_session)
            fail_lookup.touch()
            fresh_command('first', 'stamp-order', 'Stamp a fixture order', 'STAMP-641')
            try: until('server command completed without a model', stamped.exists)
            except RuntimeError:
                print(terminal('capture-pane', '-p', '-t', 'first'), flush=True)
                raise
            stamp, = [json.loads(line) for line in stamped.read_text().splitlines()]
            assert stamp['text'] == 'STAMP-641'
            until('parent registered without a model request', lambda: json.loads(checkpoint.read_text())['sessionId'] == stamp['sessionID'])
            assert failed_lookup.exists() and not fail_lookup.exists()
            assert len(stamped.read_text().splitlines()) == 1
            assert all('STAMP-641' not in r for r in model.requests)
            saved_order_session = stamp['sessionID']
            print('The first server command kept its project role. A command child and sibling got ordinary sessions. A model-free command also became the manager.', flush=True)
            terminal('kill-session', '-t', 'first')
            assert call(other_path, {})['session']['id'] == shared['session']['id']
            fake_codex = root / 'ordinary-codex'
            fake_codex.write_text('#!/bin/sh\ntouch ' + shlex.quote(str(root / 'ordinary-codex-ran')) + '\n')
            fake_codex.chmod(0o700)
            shell = [*cli, 'manager', 'terminal', 'auto']
            subprocess.run(['script', '-qefc', shlex.join(shell), '/dev/null'], env=dict(env, CEZ_CODEX_BIN=str(fake_codex)),
                           cwd=orders, stdin=subprocess.DEVNULL, timeout=15, check=True)
            assert (root / 'ordinary-codex-ran').exists() and not (orders / '.codex/hooks.json').exists()
            # Workers finished while the cockpit was stopped. A job is due at the same time.
            cockpit.terminate()
            cockpit.wait(timeout=15)
            manager_dir = home / 'managers' / other['id']
            state_file = manager_dir / 'state.json'
            reports = finish_workers(orders, 'orders', other['id'], env)
            # Reconstruct the three possible receipt states across a crash at reset:
            # definitely unsent, an interrupted submission, and a late native receipt.
            log_file = manager_dir / 'chat.ndjson'
            last_seq = max(json.loads(line)['seq'] for line in log_file.read_text().splitlines())
            generation = json.loads(checkpoint.read_text())['generation']
            def native_id(key): return 'msg_cezar_' + hashlib.sha256(key.encode()).hexdigest()
            with log_file.open('a') as records:
                for number, (key, status) in enumerate([('queued-at-reset', 'queued'), ('unconfirmed-at-reset', 'submitting'),
                                                         ('landed-at-reset', 'accepted')], start=1):
                    delivery = {'threadId': initial_order_session, 'generation': generation, 'status': status}
                    if status == 'accepted': delivery['receiptId'] = native_id(key)
                    row = {'kind': 'user', 'id': key, 'text': key, 'seq': last_seq + number,
                           'at': '2026-12-03T00:00:00.000Z', 'terminalDelivery': delivery}
                    records.write(json.dumps(row) + '\n')
            subprocess.run(['opencode', 'api', 'session.prompt', '--param', 'sessionID=' + initial_order_session,
                '--data', json.dumps({'id': native_id('landed-at-reset'), 'text':'landed-at-reset', 'resume':False})],
                env=env, cwd=orders, check=True, capture_output=True)
            saved_session = json.loads(checkpoint.read_text())['sessionId']
            assert saved_session == saved_order_session
            model.hold_prompt, model.finish_turn = 'queued-at-reset', threading.Event()
            cockpit = subprocess.Popen(command, cwd=project, env=env, stdout=log, stderr=log)
            until('cockpit restart', lambda: call(route))
            verify_saved_notes(call(path + '/records?projectId=sales'), note_receipts)
            try:
                until('restored client turn reaches the provider', lambda: any(
                    json.loads(r)[-1].get('content') == 'queued-at-reset' for r in model.primary_requests))
                until('worker batch is owed behind the client turn', lambda: json.loads(state_file.read_text()).get('terminalWake'))
                # Let the two-second delivery poll run while the real model is still handling the client.
                for _ in range(12):
                    current = json.loads(state_file.read_text())
                    assert current['terminalWake']['status'] == 'queued', 'Manager submitted its worker report during the held client turn'
                    time.sleep(.25)
            finally:
                model.finish_turn.set()
            def settled():
                current = json.loads(state_file.read_text())
                jobs = call(route + '/' + other['id'] + '/messages')['messages']
                return not current.get('terminalWake') and not current['followups'] and any(m.get('jobName') == 'Order check' for m in jobs)
            try:
                until('off-screen worker and scheduled job', settled, timeout=90)
            except RuntimeError:
                current = json.loads(state_file.read_text())
                summary = call(route + '/' + other['id'])
                trace = json.loads(subprocess.check_output(['opencode', 'api', 'session.message.list', '--param',
                    'sessionID=' + saved_session], env=env, cwd=orders, text=True))['data']
                wake = current.get('terminalWake') or {}
                expected = native_id(wake.get('id', ''))
                print('Native recovery trace:', [(m['type'], 'wake' if m['id'] == expected else m['id'][-8:],
                    m.get('outcome'), m.get('finish'), (m.get('text') or '')[:22]) for m in trace[-30:]], flush=True)
                print('Pending reports:', len(current['followups']), 'wake:', (current.get('terminalWake') or {}).get('status'),
                      'manager:', summary['status'], 'job results:', sum(m.get('jobName') == 'Order check' for m in
                      call(route + '/' + other['id'] + '/messages')['messages']), flush=True)
                raise
            native = json.loads(subprocess.check_output(['opencode', 'api', 'session.message.list', '--param',
                                'sessionID=' + saved_session], env=env, cwd=orders, text=True))['data']
            inputs = [m.get('text', '') for m in native if m['type'] == 'user']
            batches = [batch for text in inputs if (batch := re.findall(r'CEDAR-\d{3}', text))]
            assert sum('OAK-634' in text for text in inputs) == 1
            history = call(route + '/' + other['id'] + '/messages')['messages']
            verify_reports(reports, batches, history)
            def receipt_states():
                return {m['id']:(m['terminalDelivery']['status'], m['terminalDelivery']['threadId']) for m in
                    call(route + '/' + other['id'] + '/messages')['messages'] if m['id'].endswith('-at-reset')}
            expected_receipts = {
                'queued-at-reset': ('delivered', saved_session), 'unconfirmed-at-reset': ('uncertain', initial_order_session),
                'landed-at-reset': ('accepted', initial_order_session)}
            try: until('old and new receipts after restart', lambda: receipt_states() == expected_receipts)
            except RuntimeError:
                raise AssertionError((receipt_states(), expected_receipts))
            # The old service has admitted the parked prompt. Let it run that queue
            # now, as it could after its own delayed wake or a later ordinary visit.
            subprocess.run(['opencode', 'api', 'session.prompt', '--param', 'sessionID=' + initial_order_session,
                '--data', json.dumps({'text':'ordinary visit to the retired session'})], env=env, cwd=orders, check=True, capture_output=True)
            expected_receipts['landed-at-reset'] = ('delivered', initial_order_session)
            until('late native row settles the old receipt', lambda: receipt_states() == expected_receipts)
            latest = call(route + '/' + other['id'] + '/messages')['messages']
            assert not any(m.get('text') == 'ordinary visit to the retired session' for m in latest)
            assert sum(m['id'] == native_id('queued-at-reset') for m in native) == 1
            assert not any(m['id'] in {native_id('unconfirmed-at-reset'), native_id('landed-at-reset')} for m in native)
            subprocess.run([*cli, 'manager', 'terminal', 'remove'], env=env, cwd=orders, check=True)
            assert not (orders / hook).is_symlink()
            open_shell('after-removal')
            fresh_command('after-removal', 'stamp-order', 'Stamp a fixture order', 'AFTER-REMOVAL')
            until('personal plugin runs after removal', lambda: any(json.loads(line)['text'] == 'AFTER-REMOVAL'
                  for line in stamped.read_text().splitlines()))
            before = len(model.primary_requests)
            submit_skill('after-removal')
            actual = until('native skill runs after removal', lambda: next((r for r in model.primary_requests[before:] if 'TANAGER' in r), None))
            assert 'Role marker ORIOLE' not in actual
            print('The untouched shell handled the first cockpit request. After removal the personal plugin and skill both ran in an ordinary terminal.', flush=True)
            print('After restart, the replacement received only the unsent input. The retired conversation kept its late and uncertain receipts.', flush=True)
            print('Off-screen recovery delivered 21 worker reports in two batches and one due job on the replacement OpenCode session.', flush=True)
            print('The non-boot project selected its own default OpenCode runner during a concurrent bare Codex launch.', flush=True)
            print('Cezar screen joined one PTY, mirrored a cockpit send/reply, restored the role on /new, '
                  'moved the queued input once, and reopened the replacement session.', flush=True)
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
