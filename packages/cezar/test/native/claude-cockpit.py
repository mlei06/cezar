"""Run the installed Claude TUI and an actual Cezar cockpit against a loopback Messages fixture."""
from concurrent.futures import ThreadPoolExecutor
import base64
import importlib.util
import json
import os
from pathlib import Path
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
from http.server import ThreadingHTTPServer

sys.dont_write_bytecode = True
from worker_reports import finish_workers, verify_reports

here = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("raw_probe", here / "claude-terminal.py")
raw = importlib.util.module_from_spec(spec)
spec.loader.exec_module(raw)


def enroll_shell(root, project, env, cli, path, api, until, seen, removal=False):
    mux = ['tmux', '-S', str(root / 'shell.sock')]
    def tmux(*args): return subprocess.check_output([*mux, *args], cwd=project, env=env, text=True)
    setup = subprocess.check_output([*cli, 'manager', 'terminal', 'shell'], cwd=project, env=env, text=True)
    launcher = root / 'enrolled.bash'
    launcher.write_text(setup + '\nclaude\n')
    def open_shell(name):
        tmux('new-session', '-d', '-s', name, '-x', '120', '-y', '36', shlex.join(['bash', str(launcher)]))
        until('native editor in ' + name, lambda: 'Claude' in tmux('capture-pane', '-p', '-t', name))
    def submit(name, marker):
        tmux('send-keys', '-t', name, '-l', marker)
        until('editable text in ' + name, lambda: marker in tmux('capture-pane', '-p', '-t', name))
        tmux('send-keys', '-t', name, 'Enter')
        return until('model request from ' + name, lambda: next((r for r in seen if marker in r), None))
    try:
        open_shell('owner')
        owner = api(path + '/connect-terminal', {})
        assert owner['kind'] == 'terminal' and owner['created'] is False
        if removal:
            assert not seen, 'An untouched eligible terminal already called the provider'
            api(path + '/messages', {'text':'First enrolled sales request'})
            def first_reply():
                rows = api(path + '/messages')['messages']
                requests = [m for m in rows if m.get('text') == 'First enrolled sales request']
                answers = [m for m in rows if m.get('text') == 'Received the first sales request.']
                return len(requests) == len(answers) == 1 and requests[0]['terminalDelivery']['status'] == 'delivered'
            until('cockpit delivers the first request to the untouched terminal', first_reply)
            assert any('CLAUDE-ROLE-MARKER' in request and 'PERSONAL-STARTUP' in request
                       and 'First enrolled sales request' in request for request in seen)
        else:
            assert 'CLAUDE-ROLE-MARKER' in submit('owner', 'first-shell-meeting')
        open_shell('ordinary')
        assert 'CLAUDE-ROLE-MARKER' not in submit('ordinary', 'independent-shell-meeting')
        assert api(path + '/connect-terminal', {})['session']['id'] == owner['session']['id']
        if removal:
            settings = project / '.claude/settings.json'
            skill = project / '.claude/skills/report-brief/SKILL.md'
            original = (settings.read_bytes(), skill.read_bytes())
            subprocess.run([*cli, 'manager', 'terminal', 'remove'], env=env, cwd=project, check=True)
            open_shell('after-removal')
            before = len(seen)
            tmux('send-keys', '-t', 'after-removal', '-l', '/report-brief After removal')
            until('personal skill in ordinary editor', lambda: 'After removal' in tmux('capture-pane', '-p', '-t', 'after-removal'))
            tmux('send-keys', '-t', 'after-removal', 'Enter')
            actual = until('ordinary skill execution after removing Cezar', lambda: next((r for r in seen[before:] if 'JUNIPER-423' in r), None))
            assert 'PERSONAL-STARTUP' in actual and 'CLAUDE-ROLE-MARKER' not in actual
            assert (settings.read_bytes(), skill.read_bytes()) == original
            print('The untouched shell handled one cockpit request, the sibling stayed ordinary, and the personal hook and skill ran after removal.', flush=True)
            return owner
    finally:
        subprocess.run([*mux, 'kill-server'], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    assert api(path + '/connect-terminal', {})['session']['id'] == owner['session']['id']
    print('Bare Claude project shell registered the first session. A second shell handled its own first input.', flush=True)
    return owner


def exercise(root, model, shell=False, crash=None, enrollment=False, previous=None, chat_first=False, visibility=False, peer_cockpit=False):
    project, home, config = (root / name for name in ['project', 'cezar', 'account'])
    for directory in [project, home, config]: directory.mkdir(mode=0o700)
    subprocess.run(['git', 'init', '-q', str(project)], check=True)
    skill = project / '.claude/skills/report-brief'
    skill.mkdir(parents=True)
    (skill / 'SKILL.md').write_text('---\nname: report-brief\ndescription: Read the supplier brief.\n---\nInternal supplier procedure JUNIPER-423.\n')
    # The model sees the order only by invoking the native shell tool on the forwarded file.
    worker = project / 'read_order.py'
    effects = root / 'order-worker.jsonl'
    worker.write_text('from pathlib import Path\nimport json, os, sys\np=Path(sys.argv[1])\n'
        + 'value=p.read_text()\nwith open(' + repr(str(effects)) + ', "a") as f: '
        + 'print(json.dumps({"pid":os.getpid(),"path":str(p),"value":value}),file=f)\nprint(value)\n')
    settings = {'permissions': {'defaultMode': 'default', 'allow': ['Bash(python3 read_order.py *)', 'Bash(python3 inspect_order.py *)']}}
    if enrollment:
        context = json.dumps({'hookSpecificOutput': {'hookEventName': 'SessionStart', 'additionalContext': 'Personal project hook PERSONAL-STARTUP'}})
        settings['hooks'] = {'SessionStart': [{'hooks': [{'type':'command','command':shlex.join(['echo', context])}]}]}
    (project / '.claude/settings.json').write_text(json.dumps(settings))
    shutil.copyfile(here / 'inspect_interrupted.py', project / 'inspect_order.py')
    observations = root / 'inspections.jsonl'
    key = 'loopback-only'
    (config / '.claude.json').write_text(json.dumps({'hasCompletedOnboarding': True, 'theme': 'dark',
        'lastOnboardingVersion': '2.1.333', 'customApiKeyResponses': {'approved': [key]},
        'projects': {str(project): {'hasTrustDialogAccepted': True}}}))
    (home / 'config.json').write_text(json.dumps({'projects': [{'id': 'sales', 'root': str(project), 'name': 'Sales'}]}))
    with socket.socket() as socket_:
        socket_.bind(('127.0.0.1', 0)); port = socket_.getsockname()[1]
    base = f'http://127.0.0.1:{port}'
    claude = shutil.which('claude')
    node = shutil.which('node')
    if not claude or not node: raise RuntimeError('Install Claude Code and Node first')
    env = dict(PATH=os.pathsep.join([str(Path(node).parent), str(Path(claude).parent), '/usr/bin', '/bin']),
        HOME=str(root), CEZ_HOME=str(home), CEZ_API_URL=base, CEZ_CLAUDE_BIN=claude, CLAUDE_CONFIG_DIR=str(config),
        CEZ_SINGLE_PROJECT='0', CEZ_AUTO_PROJECT_MANAGERS='0', CEZ_TELEMETRY='0', CEZ_NO_BANNER='1',
        CEZ_SKILLS_AUTO_UPDATE='0', CEZ_AUTOMATIONS='0', CEZ_DRY_RUN='1', TERM='xterm-256color', LC_ALL='C.UTF-8',
        ANTHROPIC_API_KEY=key, ANTHROPIC_BASE_URL=f'http://127.0.0.1:{model.server_port}', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC='1',
        DISABLE_AUTOUPDATER='1', HTTP_PROXY='http://127.0.0.1:1', HTTPS_PROXY='http://127.0.0.1:1', NO_PROXY='127.0.0.1,localhost')
    probe_bin = root / 'claude-version-probe'
    probe_bin.write_text('#!/bin/sh\nif [ "$1" = "--version" ]; then echo "2.0.0 (Claude Code)"; exit 0; fi\nexec '
                         + shlex.quote(claude) + ' "$@"\n')
    probe_bin.chmod(0o700)
    env['CEZ_CLAUDE_BIN'] = str(probe_bin)
    def api(path, body=None, token=None):
        req = urllib.request.Request(base + '/api/v1/workspace/managers' + path, data=json.dumps(body).encode() if body is not None else None,
                                     headers={'Content-Type': 'application/json', **({'x-cezar-claude-screen':token} if token else {})})
        with urllib.request.urlopen(req, timeout=12) as response: return json.loads(response.read() or 'null')
    def until(label, check, timeout=45):
        end = time.monotonic() + timeout
        while time.monotonic() < end:
            try:
                result = check()
                if result: return result
            except urllib.error.URLError as err:
                if isinstance(err, urllib.error.HTTPError): raise
            time.sleep(.25)
        raise RuntimeError('Timed out waiting for ' + label)
    order_value = 'Order-' + os.urandom(6).hex()
    order_reply = 'Verified order ' + order_value
    marker, draft = 'SCOPED-INBOX-BODY-6381', 'typing-a-private-draft'
    model.markers, model.observed = {}, []
    seen = []
    read_tickets, acked_tickets, ticket_results = set(), set(), {}
    working = threading.Event()
    finish_reply = threading.Event()
    read_before_crash = threading.Event()
    release_provider = threading.Event()
    crash_cut = threading.Event()
    release_cut = threading.Event()
    crash_tickets = set()
    note_prompt = None
    note_started, note_release = threading.Event(), threading.Event()
    worker_batches = {}
    visible_before_reply = threading.Event()
    def respond(body):
        text = json.dumps(body)
        seen.append(text)
        shims = re.findall(r"(/[^ '\\\"]+/[a-f0-9-]+-cez-manager)", text)
        shim = next((s for s in reversed(shims) if Path(s).exists()), None)
        tickets = re.findall(r'Cezar cockpit inbox ticket ([a-f0-9-]{36})', text)
        latest_user = next((m['content'] for m in reversed(body['messages']) if m['role'] == 'user'), [])
        if visibility and re.search(r'Sales ledger item [0-9]{2}', json.dumps(latest_user)):
            if 'Sales ledger item 01' in json.dumps(latest_user) and not visible_before_reply.is_set():
                until('native client row before the provider responds', lambda: any(
                    row['kind'] == 'user' and row.get('text') == 'Sales ledger item 01'
                    for row in api(path + '/messages')['messages']), 8)
                visible_before_reply.set()
            return 'T5 fixture complete', None
        if note_prompt and note_prompt in json.dumps(latest_user):
            note_started.set()
            note_release.wait(40)
            ticket = tickets[-1] if tickets else None
            if ticket and ticket in read_tickets and ticket not in acked_tickets and shim:
                acked_tickets.add(ticket)
                ticket_results[ticket] = (note_prompt, 'Handled your note request.')
                return '', shlex.quote(shim) + ' inbox ack ' + ticket
            return 'Handled your note request.', None
        if draft in json.dumps(latest_user):
            working.set()
            finish_reply.wait(40)
            return 'Received your terminal message.', None
        if 'JUNIPER-423' in json.dumps(latest_user): return 'The supplier brief is ready.', None
        if 'persisted-keyboard-turn' in json.dumps(latest_user): return 'This turn survives a restart.', None
        if tickets and shim:
            ticket = tickets[-1]
            prefix = shlex.quote(shim) + ' inbox '
            if ticket not in read_tickets:
                read_tickets.add(ticket)
                return '', prefix + 'read ' + ticket
            latest = json.dumps(latest_user)
            if 'BEFORE-ACK-753' in latest:
                crash_tickets.add(ticket)
                read_before_crash.set()
                release_provider.wait(15)
                return 'Interrupted after reading the worker report.', None
            for block in latest_user if isinstance(latest_user, list) else []:
                if block.get('type') != 'tool_result':
                    continue
                result = block.get('content')
                if isinstance(result, list):
                    result = '\n'.join(item.get('text', '') for item in result if isinstance(item, dict))
                try:
                    inbox = json.loads(result)
                except (ValueError, TypeError):
                    continue
                if isinstance(inbox, dict) and inbox.get('kind') == 'worker-follow-up':
                    source = re.search(r'Client message ((?:client:)?[a-f0-9-]{36}) has unconfirmed delivery', inbox['text'])
                    if source:
                        return '', shlex.join(['python3', 'inspect_order.py', source[1], str(md / 'chat.ndjson'),
                                               str(effects), str(observations)])
                if isinstance(inbox, dict) and inbox.get('text') == marker:
                    if crash == 'read':
                        crash_cut.set()
                        release_cut.wait(120)
                        return 'Interrupted before the worker started.', None
                    attached, = inbox['attachments']
                    return '', shlex.join(['python3', 'read_order.py', attached])
            if crash == 'effect' and order_value in latest:
                crash_cut.set()
                release_cut.wait(120)
                return 'Interrupted after the worker finished.', None
            cues = {order_value:order_reply, 'AFTER-CLEAR-INBOX':'Handled the cleared conversation.',
                    'OAK-634':'Completed the order check.', 'First enrolled sales request':'Received the first sales request.'}
            review = re.search(r'Order review found [01] existing results\.', latest)
            if review:
                cues[review[0]] = review[0]
            batch = re.findall(r'CEDAR-\d{3}', latest)
            if batch and ticket not in acked_tickets:
                worker_batches[ticket] = batch
                cues[batch[0]] = ('Reviewed one worker report.' if len(batch) == 1 else f'Reviewed {len(batch)} worker reports.')
            if ticket not in acked_tickets:
                for cue, answer in cues.items():
                    if cue in latest:
                        ticket_results[ticket] = (cue, answer)
                        acked_tickets.add(ticket)
                        return '', prefix + 'ack ' + ticket
            if ticket in ticket_results: return ticket_results[ticket][1], None
        return 'Native Claude ready.', None
    model.cockpit_response = respond
    repo = here.parents[3]
    command = [node, '--import', str(repo / 'node_modules/tsx/dist/loader.mjs'), str(repo / 'packages/cezar/src/index.ts'),
               '--repo', str(project), '--port', str(port), '--no-open']
    with (root / 'cockpit.log').open('w') as log:
        peer = None
        if peer_cockpit:
            env.pop('CEZ_API_URL')
            env['CEZ_INSTANCE_ID'] = 'sales-owner'
            with socket.socket() as sock:
                sock.bind(('127.0.0.1', 0))
                peer_base = f'http://127.0.0.1:{sock.getsockname()[1]}'
                peer_command = [*command[:-2], str(sock.getsockname()[1]), '--no-open']
            peer = subprocess.Popen(peer_command, env=dict(env, CEZ_INSTANCE_ID='sales-peer'), cwd=project, stdout=log, stderr=log)
        server = subprocess.Popen(command, env=env, cwd=project, stdout=log, stderr=log)
        stopped_child = None
        try:
            until('cockpit', lambda: isinstance(api(''), (list, dict)))
            selection = {'model': 'sonnet', 'effort': 'high'} if chat_first else {}
            manager = api('', {**selection, 'name':'Native Claude', 'instructions':'Qualification role CLAUDE-ROLE-MARKER.',
                               'projects':['sales'], 'runner':'claude', 'autonomous':True, 'cronMinutes':0})
            path = '/' + manager['id']
            if not chat_first:
                assert api(path+'/connect-terminal', {}) == {'kind': 'ordinary', 'experimentalClaude': True}
            probe_bin.unlink()
            if enrollment:
                missed = root / 'inventory-unavailable-once'
                probe_bin.write_text('#!/bin/sh\nif [ "$1" = agents ] && mkdir ' + shlex.quote(str(missed))
                                     + ' 2>/dev/null; then exit 1; fi\nexec ' + shlex.quote(claude) + ' "$@"\n')
                probe_bin.chmod(0o700)
            else:
                probe_bin.symlink_to(claude)
            if chat_first:
                first = 'First enrolled sales request'
                assert not api(path + '/native-terminal')['sessions'] and not seen
                if peer_cockpit:
                    peer_url = peer_base + '/api/v1/workspace/managers' + path
                    def peer_api(route, body=None):
                        req = urllib.request.Request(peer_url + route,
                            data=None if body is None else json.dumps(body).encode(), headers={'Content-Type': 'application/json'})
                        with urllib.request.urlopen(req, timeout=8) as res: return json.load(res)
                    until('second named cockpit', lambda: isinstance(peer_api('/native-terminal'), dict))
                    message = {'text':'OAK-634', 'idempotencyKey':'f2fc7960-f33e-42d0-bcc3-9e12eb0c4f13'}
                api(path + '/messages', {'text': first})
                if peer_cockpit:
                    peer_api('/messages', message)
                sessions = api(path + '/native-terminal')['sessions']
                assert len(sessions) == 1
                screen = api(path + '/connect-terminal', {})
                assert not screen['created'] and screen['session']['id'] == sessions[0]['id']
                def first_reply():
                    messages = api(path + '/messages')['messages']
                    client = [m for m in messages if m.get('text') == first]
                    answers = [m for m in messages if m.get('text') == 'Received the first sales request.']
                    return (len(client) == len(answers) == 1 and
                            client[0].get('terminalDelivery', {}).get('status') == 'delivered')
                until('first chat reached the same terminal that the desktop joined', first_reply, 100)
                matching = [json.loads(request) for request in seen if 'CLAUDE-ROLE-MARKER' in request and first in request]
                assert any('sonnet' in request['model'] and request.get('output_config', {}).get('effort') == 'high' for request in matching)
                if visibility:
                    subprocess.run([node, str(here / 'terminal-visibility.mjs'), base, manager['id'], screen['session']['id']], check=True, timeout=300)
                    assert visible_before_reply.is_set()
                if peer_cockpit:
                    assert peer_api('/connect-terminal', {})['peer'] == {'origin': base, 'sessionId': screen['session']['id']}
                    peer_api('/messages', message)
                    peer_api('/messages', message)
                    until('reply to the peer cockpit', lambda: any(row.get('text') == 'Completed the order check.' for row in api(path+'/messages')['messages']))
                    for rows in (api(path+'/messages')['messages'], peer_api('/messages')['messages']):
                        sent, = [row for row in rows if row.get('text') == 'OAK-634']
                        assert sent['terminalDelivery']['status'] == 'delivered'
                        assert len([row for row in rows if row.get('text') == 'Completed the order check.']) == 1
                    subprocess.run([node, str(here/'peer-manager-terminal.mjs'), peer_base, base, manager['id'], screen['session']['id']], check=True, timeout=50)
                    mux = ['tmux', '-S', str(root/'viewer.sock')]
                    def viewer(*args):
                        return subprocess.check_output([*mux,*args], env=dict(env,CEZ_INSTANCE_ID='sales-peer'), cwd=project, text=True)
                    try:
                        viewer('new-session','-d','-s','client','-x','120','-y','36',shlex.join(command[:4]+['manager','terminal','open']))
                        until('existing Claude editor in a second shell',lambda: 'Claude' in viewer('capture-pane','-p','-t','client'))
                        viewer('send-keys','-t','client','-l','JUNIPER-423')
                        until('private draft in joined editor',lambda: 'JUNIPER-423' in viewer('capture-pane','-p','-t','client'))
                        assert not any(row.get('text') == 'JUNIPER-423' for row in api(path+'/messages')['messages'])
                        viewer('send-keys','-t','client','Enter')
                        until('reply to the joined shell',lambda: any(row.get('text') == 'The supplier brief is ready.' for row in api(path+'/messages')['messages']))
                    finally:
                        subprocess.run([*mux,'kill-server'],capture_output=True)
                    assert not peer_api('/native-terminal')['sessions']
                    session_id = screen['session']['id']
                    assert [row['id'] for row in api(path+'/native-terminal')['sessions']] == [session_id]
                    terminal = path + '/native-terminal/' + session_id
                    try:
                        api(terminal + '/input', {'data': 'UnsentCedarMarker'})
                        viewer('new-session', '-d', '-s', 'client', '-x', '120', '-y', '36', '-e', 'CEZ_INSTANCE_ID=', '-e', 'CEZ_API_URL=',
                               shlex.join(command[:4] + ['manager', 'terminal', 'open']))
                        until('unnamed shell saw the original draft', lambda: 'UnsentCedarMarker' in viewer('capture-pane', '-p', '-t', 'client'))
                        viewer('send-keys', '-t', 'client', 'C-u')
                        until('cleared unnamed shell draft', lambda: 'UnsentCedarMarker' not in viewer('capture-pane', '-p', '-t', 'client'))
                    finally:
                        subprocess.run([*mux, 'kill-server'], capture_output=True)
                    # Let Claude flush its transcript before this fixture removes the disposable account.
                    api(terminal + '/input', {'data': '/exit'})
                    until('exit command in the native editor', lambda: '/exit' in api(terminal + '/output')['data'])
                    api(terminal + '/input', {'data': '\r'})
                    until('native editor exited', lambda: api(terminal + '/output')['exitCode'] is not None)
                    print('Two cockpits, Chromium and the shell shared one Claude terminal, one peer reply and a private draft.',flush=True)
                print('The first local chat opened one Claude terminal and its reply reached the desktop.', flush=True)
                return
            if shell or enrollment:
                screen = enroll_shell(root, project, env, command[:4], path, api, until, seen, enrollment)
                if enrollment:
                    assert missed.is_dir(), 'The manager never checked the foreground Claude process'
                    return
            else:
                with ThreadPoolExecutor(max_workers=2) as pool:
                    screens = list(pool.map(lambda _: api(path + '/connect-terminal', {}), range(2)))
                screen, joined = sorted(screens, key=lambda s: s['created'], reverse=True)
                assert screen['created'] and not joined['created'] and screen['session']['id'] == joined['session']['id']
                assert api(path + '/connect-terminal', {'experimentalClaude': True})['session']['id'] == screen['session']['id']
                print('Two desktop connections automatically opened and joined a single Claude terminal.', flush=True)
            assert screen['kind'] == 'terminal' and screen['session']['cwd'] == str(project), screen
            pty = path + '/native-terminal/' + screen['session']['id']
            def write(text): return api(pty + '/input', {'data':text})
            def output(): return api(pty + '/output?cursor=0')['data']
            md = home / 'managers' / manager['id']
            checkpoint = md / 'terminal/claude-session.json'
            def snapshot(): return json.loads(checkpoint.read_text()) if checkpoint.exists() else {}
            initial = until('native SessionStart ownership', lambda: snapshot().get('session'))
            assert any(row['sessionId'] == initial and row['cwd'] == str(project) for row in json.loads(
                subprocess.check_output([claude,'agents','--json'], env=env, cwd=project)))
            def rows(): return api(path + '/messages')['messages']
            if crash:
                write('persisted-keyboard-turn'); time.sleep(.3); write('\r')
                until('a resumable terminal before the crash', lambda: snapshot().get('resumable') and
                      any(m.get('text') == 'This turn survives a restart.' for m in rows()))
                [foreground] = [agent for agent in json.loads(subprocess.check_output([claude, 'agents', '--json'], env=env, cwd=project))
                    if agent.get('kind') == 'interactive' and agent.get('sessionId') == initial and agent.get('cwd') == str(project)]
                token_file, = (md / 'terminal').glob('*-claude-token')
                old_generation = token_file.name.removesuffix('-claude-token')
                old_token = token_file.read_text()
                if crash == 'queued':
                    stopped_child = os.pidfd_open(foreground['pid'])
                    signal.pidfd_send_signal(stopped_child, signal.SIGSTOP)
            else:
                write(draft)
                until('editor draft', lambda: draft in re.sub(r'\x1b\[[0-9;?]*[A-Za-z]', '', output()))
            attachment = {'name': 'order.txt', 'mediaType': 'text/plain', 'data': base64.b64encode(order_value.encode()).decode()}
            assert api(path + '/messages', {'text':marker, 'images': [attachment]}) == {'ok': True, 'attachments': 1}
            if crash:
                if crash != 'queued':
                    assert crash_cut.wait(75), 'The real native turn did not reach the requested boundary'
                original, = [m for m in rows() if m.get('text') == marker]
                cut = original['terminalDelivery']
                assert cut['status'] == ('queued' if crash == 'queued' else 'accepted'), cut
                if previous:
                    from rollback_trial import rollback_trial
                    rollback_trial(base, manager['id'], project, home, env, command[:4], previous, server,
                                   command, log, original, order_value.encode(), until)
                    return
                server.kill(); server.wait(timeout=10)
                try: os.kill(foreground['pid'], signal.SIGKILL)
                except ProcessLookupError: pass
                release_cut.set()
                server = subprocess.Popen(command, env=env, cwd=project, stdout=log, stderr=log)
                expected = 'delivered' if crash == 'queued' else 'uncertain'
                def reconciled():
                    matches = [m for m in rows() if m.get('text') == marker]
                    if len(matches) == 1 and matches[0]['terminalDelivery']['status'] == expected:
                        return matches[0]
                restored = until('original input after the host cut', reconciled, timeout=110)
                assert restored['id'] == original['id'] and restored['attachments'] == original['attachments']
                try:
                    api(path + '/claude-bridge', {'action':'stop','session':initial,'generation':old_generation,'text':'Stale completion'},old_token)
                except urllib.error.HTTPError as error: assert error.code == 409
                else: raise AssertionError('The stopped owner could publish into the new terminal')
                if crash == 'queued':
                    until('the restored answer from the real worker', lambda: any(m.get('text') == order_reply for m in rows()))
                else:
                    count = int(crash == 'effect')
                    answer = f'Order review found {count} existing results.'
                    until('inspection of the interrupted order', lambda: any(m.get('text') == answer for m in rows()), timeout=100)
                    inspection, = map(json.loads, observations.read_text().splitlines())
                    assert inspection == {'id': original['id'], 'file': original['attachments'][0]['file'], 'count': count}
                assert all(m.get('text') != 'Stale completion' for m in rows())
                receipts = [json.loads(line) for line in effects.read_text().splitlines()] if effects.exists() else []
                assert len(receipts) == (0 if crash == 'read' else 1), receipts
                assert all(r['value'] == order_value and Path(r['path']) == md / 'attachments' / original['attachments'][0]['file'] for r in receipts)
                print(json.dumps({'cut':crash,'native':subprocess.check_output([claude,'--version'],env=env,text=True).strip(),
                    'status':expected,'sameMessage':True,'managerInspections':int(crash != 'queued'),'workerStarts':len(receipts),'attachmentEffects':len(receipts),'lateOwnerRefused':True}), flush=True)
                return
            confirmed = until('acknowledgement of original message', lambda: next((r for r in rows()
                if r.get('text') == marker and r.get('terminalDelivery',{}).get('status') == 'delivered'), None))
            until('reply in cockpit', lambda: any(r.get('text') == order_reply for r in rows()))
            assert sum(r.get('text') == marker for r in rows()) == 1
            effect, = map(json.loads, effects.read_text().splitlines())
            assert effect['pid'] > 0 and effect['value'] == order_value
            assert Path(effect['path']) == md / 'attachments' / confirmed['attachments'][0]['file']
            assert seen and all(draft not in request for request in seen) and any('CLAUDE-ROLE-MARKER' in request for request in seen)
            assert all(draft not in m.get('text','') for m in rows())
            if shell:
                until('submitted shell text in the cockpit', lambda: any(m.get('text') == 'first-shell-meeting' for m in rows()))
                assert all('independent-shell-meeting' not in m.get('text','') for m in rows())
            delivery=confirmed['terminalDelivery']
            generation=delivery['generation'].split(':')[-1]
            def unauthorized(action, session):
                try: api(path+'/claude-bridge', {'action':action, 'generation':generation, 'session':session,'ticket':delivery['receiptId']}, token=(md/'terminal'/(generation+'-claude-token')).read_text())
                except urllib.error.HTTPError as err: assert err.code == 409
                else: raise AssertionError('Retired actor was admitted')
            write('\r')
            assert working.wait(15), 'Terminal input did not reach the model'
            def restart_blocked():
                with urllib.request.urlopen(base + '/api/v1/workspace/self-update', timeout=12) as response:
                    return any(manager['name'] in text for text in json.load(response)['restartBlockers'])
            try:
                assert api(path)['status'] == 'working', 'Claude is working but the manager screen shows it idle'
                assert restart_blocked(), 'A cockpit restart could interrupt the native manager turn'
            finally:
                finish_reply.set()
            until('native editor retained exactly the operator draft', lambda: any(draft in request for request in seen))
            until('submitted terminal prompt and reply in the cockpit', lambda: any(m.get('text') == draft for m in rows())
                and any(m.get('text') == 'Received your terminal message.' for m in rows()))
            until('completed native turn releases restart while the terminal stays open',
                  lambda: api(path)['status'] != 'working' and not restart_blocked())
            write('/clear'); time.sleep(.3); write('\r')
            until('reset owner', lambda: snapshot().get('session') not in (None, initial))
            unauthorized('tool', initial); unauthorized('read', initial); unauthorized('ack', snapshot()['session'])
            api(path+'/messages', {'text':'AFTER-CLEAR-INBOX'})
            until('second cockpit message delivered to the cleared conversation', lambda: any(
                m.get('text') == 'AFTER-CLEAR-INBOX' and m.get('terminalDelivery', {}).get('status') == 'delivered'
                and m['terminalDelivery']['threadId'] == snapshot()['session'] for m in rows()))
            assert api(path+'/connect-terminal', {})['session']['id'] == screen['session']['id']
            until('second native answer', lambda: any(m.get('text') == 'Handled the cleared conversation.' for m in rows()))
            command_text = '/report-brief Read the report'
            write(command_text); time.sleep(.3); write('\r')
            until('native skill and answer in the cockpit', lambda: all(any(m.get('text') == expected for m in rows())
                  for expected in [command_text, 'The supplier brief is ready.']))
            assert not any('JUNIPER-423' in m.get('text', '') for m in rows())
            write('persisted-keyboard-turn'); time.sleep(.3); write('\r')
            until('keyboard answer in the replacement session', lambda: any(m.get('text') == 'This turn survives a restart.' for m in rows()))
            from client_note import verify_client_notes, verify_saved_notes
            def handle_note_prompt(surface, prompt, check):
                nonlocal note_prompt
                note_prompt = prompt
                note_started.clear()
                note_release.clear()
                if surface == 'cockpit':
                    api(path + '/messages', {'text': prompt})
                else:
                    write(prompt); time.sleep(.3); write('\r')
                try:
                    assert note_started.wait(30)
                    until('native client turn is running', lambda: api(path)['status'] == 'working')
                    check()
                finally:
                    note_release.set()
                until('native client turn finished', lambda: api(path)['status'] == 'idle')
            note_receipts = verify_client_notes(lambda suffix, body: api(path + suffix, body), handle_note_prompt, rows, until)
            saved = snapshot()['session']
            server.terminate()
            server.wait(timeout=15)
            state_file = md / 'state.json'
            reports = finish_workers(project, 'sales', manager['id'], env)
            server = subprocess.Popen(command, env=env, cwd=project, stdout=log, stderr=log)
            def work_done():
                current = json.loads(state_file.read_text())
                return not current.get('terminalWake') and not current['followups'] and any(m.get('jobName') == 'Order check' for m in rows())
            try:
                until('21 reports and one job after restarting the cockpit', work_done, timeout=100)
            except RuntimeError:
                current = json.loads(state_file.read_text())
                wake = current.get('terminalWake') or {}
                print('Pending reports:', len(current['followups']), 'wake:', wake.get('status'), 'offered:', bool(wake.get('receiptId')),
                      'completed batch sizes:', list(map(len, worker_batches.values())), flush=True)
                raise
            verify_saved_notes(api(path + '/records?projectId=sales'), note_receipts)
            assert snapshot()['session'] == saved
            history = rows()
            for text in [command_text, 'The supplier brief is ready.', draft, 'Received your terminal message.', 'persisted-keyboard-turn', 'This turn survives a restart.',
                         order_reply, 'Handled the cleared conversation.']:
                assert sum(m.get('text') == text for m in history) == 1, text
            assert not any('Cezar cockpit inbox ticket' in m.get('text','') for m in history)
            verify_reports(reports, list(worker_batches.values()), history)
            for answer in ['Reviewed one worker report.', 'Reviewed 20 worker reports.', 'Completed the order check.']:
                assert sum(m.get('text') == answer for m in history if m['kind'] == 'assistant') == 1, answer
            # Cut power after the real manager reads the report and before it can acknowledge or finish.
            state = json.loads(state_file.read_text())
            state['followups'] = [{'ledger':'sales/worker/crash', 'line':'Check report BEFORE-ACK-753.'}]
            temp_state = state_file.with_suffix('.tmp')
            temp_state.write_text(json.dumps(state))
            temp_state.replace(state_file)
            assert read_before_crash.wait(30), 'The Claude turn never received the crash fixture'
            accepted = json.loads(state_file.read_text())['terminalWake']
            assert accepted['status'] == 'accepted'
            server.kill()
            server.wait(timeout=10)
            release_provider.set()
            server = subprocess.Popen(command, env=env, cwd=project, stdout=log, stderr=log)
            until('restart reconciles an unconfirmed native turn', lambda: json.loads(state_file.read_text()).get('terminalWake', {}).get('status') == 'uncertain')
            after = json.loads(state_file.read_text())
            assert after['terminalWake']['id'] == accepted['id'] and after['followups'][0]['ledger'] == 'sales/worker/crash'
            assert snapshot()['session'] == saved and len(crash_tickets) == 1
            print(json.dumps({'native':subprocess.check_output([claude,'--version'],env=env,text=True).strip(),
              'session':initial, 'reset':snapshot()['session'], 'cockpitMessage':confirmed['id'],'draftKeptPrivate':True,'keyboardTurnInChat':True, 'attachmentWorkerStarts':len(effects.read_text().splitlines()),
              'ownerFenced':True,'reopenedWithoutClientInput':True,'scheduledJob':True,'workerBatchSizes':sorted(map(len, worker_batches.values()), reverse=True),'readWithoutAckRetained':True,'provider':'loopback'},indent=2))
        finally:
            if peer is not None:
                peer.terminate()
                try: peer.wait(timeout=8)
                except subprocess.TimeoutExpired: peer.kill(); peer.wait()
            if stopped_child is not None:
                try: signal.pidfd_send_signal(stopped_child, signal.SIGCONT)
                except ProcessLookupError: pass
                os.close(stopped_child)
            release_cut.set()
            release_provider.set()
            server.terminate()
            try: server.wait(timeout=8)
            except subprocess.TimeoutExpired: server.kill();server.wait()


if __name__ == '__main__':
    crash = sys.argv[3] if len(sys.argv) == 4 and sys.argv[1:3] == ['--run', '--crash'] else None
    previous = Path(sys.argv[3]).resolve(strict=True) if len(sys.argv) == 4 and sys.argv[1:3] == ['--run', '--rollback'] else None
    if previous: crash = 'queued'
    if crash not in ('queued', 'read', 'effect') and sys.argv[1:] not in (['--run'], ['--run', '--shell'], ['--run', '--enrollment'], ['--run', '--chat-first'], ['--run', '--peer-cockpit'], ['--run', '--visibility']):
        sys.exit('Run with --run [--shell|--enrollment|--chat-first|--peer-cockpit|--visibility], --run --crash queued|read|effect, or --run --rollback PATH_TO_PREVIOUS_DIST_INDEX_JS.')
    with tempfile.TemporaryDirectory(prefix='cez-claude-cockpit-') as directory:
        with ThreadingHTTPServer(('127.0.0.1',0),raw.Messages) as model:
            threading.Thread(target=model.serve_forever,daemon=True).start()
            try: exercise(Path(directory), model, '--shell' in sys.argv, crash, '--enrollment' in sys.argv, previous, any(flag in sys.argv for flag in ('--chat-first', '--visibility', '--peer-cockpit')), '--visibility' in sys.argv, '--peer-cockpit' in sys.argv)
            finally: model.shutdown()
