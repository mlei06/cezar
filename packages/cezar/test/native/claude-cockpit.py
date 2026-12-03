"""Run the installed Claude TUI and an actual Cezar cockpit against a loopback Messages fixture."""
import importlib.util
import json
import os
from pathlib import Path
import re
import shlex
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
here = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("raw_probe", here / "claude-terminal.py")
raw = importlib.util.module_from_spec(spec)
spec.loader.exec_module(raw)


def exercise(root, model):
    project, home, config = (root / name for name in ['project', 'cezar', 'account'])
    for directory in [project, home, config]: directory.mkdir(mode=0o700)
    subprocess.run(['git', 'init', '-q', str(project)], check=True)
    (project / '.claude').mkdir()
    (project / '.claude/settings.json').write_text(json.dumps({'permissions': {'defaultMode': 'default'}}))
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
    def api(path, body=None, token=None):
        req = urllib.request.Request(base + '/api/v1/workspace/managers' + path, data=json.dumps(body).encode() if body is not None else None,
                                     headers={'Content-Type': 'application/json', **({'x-cezar-claude-screen':token} if token else {})})
        with urllib.request.urlopen(req, timeout=12) as response: return json.loads(response.read() or 'null')
    def until(label, check):
        for _ in range(180):
            try:
                result = check()
                if result: return result
            except urllib.error.URLError as err:
                if isinstance(err, urllib.error.HTTPError): raise
            time.sleep(.25)
        raise RuntimeError('Timed out waiting for ' + label)
    marker, draft = 'SCOPED-INBOX-BODY-6381', 'typing-a-private-draft'
    model.markers, model.observed = {}, []
    seen = []
    read_tickets, acked_tickets = set(), set()
    def respond(body):
        text = json.dumps(body)
        seen.append(text)
        shim = re.search(r"(/[^ '\\\"]+/[a-f0-9-]+-cez-manager)", text)
        tickets = re.findall(r'Cezar cockpit inbox ticket ([a-f0-9-]{36})', text)
        if tickets and shim:
            prefix = shlex.quote(shim[1]) + ' inbox '
            if tickets[-1] not in read_tickets:
                read_tickets.add(tickets[-1])
                return '', prefix + 'read ' + tickets[-1]
            if (marker in text or 'AFTER-CLEAR-INBOX' in text) and tickets[-1] not in acked_tickets:
                acked_tickets.add(tickets[-1])
                return '', prefix + 'ack ' + tickets[-1]
            if marker in text or 'AFTER-CLEAR-INBOX' in text: return 'Handled the authenticated inbox message.', None
        return 'Native Claude ready.', None
    model.cockpit_response = respond
    repo = here.parents[3]
    command = [node, '--import', str(repo / 'node_modules/tsx/dist/loader.mjs'), str(repo / 'packages/cezar/src/index.ts'),
               '--repo', str(project), '--port', str(port), '--no-open']
    with (root / 'cockpit.log').open('w') as log:
        server = subprocess.Popen(command, env=env, cwd=project, stdout=log, stderr=log)
        try:
            until('cockpit', lambda: isinstance(api(''), (list, dict)))
            manager = api('', {'name':'Native Claude', 'instructions':'Qualification role CLAUDE-ROLE-MARKER.',
                               'projects':['sales'], 'runner':'claude', 'autonomous':True, 'cronMinutes':0})
            path = '/' + manager['id']
            assert api(path+'/connect-terminal', {})['kind'] == 'ordinary'
            screen = api(path+'/connect-terminal', {'experimentalClaude':True})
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
            write(draft)
            until('editor draft', lambda: draft in re.sub(r'\x1b\[[0-9;?]*[A-Za-z]', '', output()))
            api(path + '/messages', {'text':marker})
            def rows(): return api(path + '/messages')['messages']
            confirmed = until('acknowledgement of original message', lambda: next((r for r in rows()
                if r.get('text') == marker and r.get('terminalDelivery',{}).get('status') == 'delivered'), None))
            until('reply in cockpit', lambda: any(r.get('text') == 'Handled the authenticated inbox message.' for r in rows()))
            assert sum(r.get('text') == marker for r in rows()) == 1
            assert seen and all(draft not in request for request in seen) and any('CLAUDE-ROLE-MARKER' in request for request in seen)
            delivery=confirmed['terminalDelivery']
            generation=delivery['generation'].split(':')[-1]
            def unauthorized(action, session):
                try: api(path+'/claude-bridge', {'action':action, 'generation':generation, 'session':session,'ticket':delivery['receiptId']}, token=(md/'terminal'/(generation+'-claude-token')).read_text())
                except urllib.error.HTTPError as err: assert err.code == 409
                else: raise AssertionError('Retired actor was admitted')
            write('\r')
            until('native editor retained exactly the operator draft', lambda: any(draft in request for request in seen))
            write('/clear'); time.sleep(.3); write('\r')
            until('reset owner', lambda: snapshot().get('session') not in (None, initial))
            unauthorized('tool', initial); unauthorized('read', initial); unauthorized('ack', snapshot()['session'])
            api(path+'/messages', {'text':'AFTER-CLEAR-INBOX'})
            until('second cockpit message delivered to the cleared conversation', lambda: any(
                m.get('text') == 'AFTER-CLEAR-INBOX' and m.get('terminalDelivery', {}).get('status') == 'delivered'
                and m['terminalDelivery']['threadId'] == snapshot()['session'] for m in rows()))
            assert api(path+'/connect-terminal', {})['session']['id'] == screen['session']['id']
            print(json.dumps({'native':subprocess.check_output([claude,'--version'],env=env,text=True).strip(),
              'session':initial, 'reset':snapshot()['session'], 'cockpitMessage':confirmed['id'],'draftKeptPrivate':True,
              'ownerFenced':True,'provider':'loopback'},indent=2))
        finally:
            server.terminate()
            try: server.wait(timeout=8)
            except subprocess.TimeoutExpired: server.kill();server.wait()


if __name__ == '__main__':
    if sys.argv[1:] != ['--run']: sys.exit(__doc__)
    with tempfile.TemporaryDirectory(prefix='cez-claude-cockpit-') as directory:
        with ThreadingHTTPServer(('127.0.0.1',0),raw.Messages) as model:
            threading.Thread(target=model.serve_forever,daemon=True).start()
            try: exercise(Path(directory),model)
            finally: model.shutdown()
