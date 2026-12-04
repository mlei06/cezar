"""Exercise the same queued message through pause, restart and a previous cockpit binary."""
import json
from pathlib import Path
import subprocess
import time
import urllib.error
import urllib.request


def rollback_trial(origin, manager_id, project, home, env, cli, previous, cockpit, command, log, message, attachment, until):
    route = '/api/v1/workspace/managers/' + manager_id
    def request(path='', method='GET', body=None):
        query = urllib.request.Request(origin + route + path, method=method,
            data=json.dumps(body).encode() if body is not None else None, headers={'Content-Type': 'application/json'})
        with urllib.request.urlopen(query, timeout=15) as response:
            payload = response.read()
            return json.loads(payload) if payload else None

    def stop(proc):
        proc.terminate()
        try: proc.wait(timeout=10)
        except subprocess.TimeoutExpired: proc.kill(); proc.wait()

    def messages():
        return request('/messages')['messages']

    def original():
        row, = [r for r in messages() if r['id'] == message['id']]
        assert row['attachments'] == message['attachments'] and row['text'] == message['text']
        return row

    def ready():
        try: return request()
        except (ConnectionError, urllib.error.URLError): return None

    assert original()['terminalDelivery']['status'] == 'queued'
    try:
        request(method='PATCH', body={'name': 'Unexpected rename', 'active': False})
    except urllib.error.HTTPError as error:
        assert error.code == 409
    else:
        raise AssertionError('A live terminal accepted a mixed settings and pause request')
    assert not request().get('inactive')
    request(method='PATCH', body={'active': False})
    until('paused manager', lambda: request().get('inactive'))
    before = {r['id'] for r in messages()}
    stop(cockpit)
    restarted = subprocess.Popen(command, env=env, cwd=project, stdout=log, stderr=log)
    try:
        until('paused manager after restart', lambda: bool(ready() and request().get('inactive')), 45)
        time.sleep(3)
        assert {r['id'] for r in messages()} == before
        assert original()['terminalDelivery']['status'] == 'queued'
    finally: stop(restarted)

    for _ in range(2):
        subprocess.run([*cli, 'manager', 'terminal', 'rollback'], cwd=project, env=env, check=True, timeout=35)
    state = json.loads((home / 'managers' / manager_id / 'state.json').read_text())
    chat = state['resume']['chat']
    assert chat['messageIds'] == [message['id']] and chat['text'] == message['text']
    file, = chat['paths']
    assert Path(file).read_bytes() == attachment
    prior = subprocess.Popen(['node', str(previous), *command[len(cli):]], cwd=project,
                             env=dict(env, CEZ_DRY_RUN='1'), stdout=log, stderr=log)
    try:
        until('previous cockpit serving paused manager', lambda: bool(ready() and request().get('inactive')), 45)
        assert 'terminalDelivery' not in original()
        assert {r['id'] for r in messages()} == before
        request(method='PATCH', body={'active': True})
        def finished():
            return [r for r in messages() if r['id'] not in before and r['kind'] == 'assistant'
                    and not r.get('streaming') and not r.get('error') and r.get('text')]
        replies = until('previous manager consumed the queued chat', finished, 90)
        assert len(replies) == 1 and not request().get('inactive')
        assert len([r for r in messages() if r.get('text') == message['text'] and r['kind']=='user']) == 1
        assert not json.loads((home / 'managers' / manager_id / 'state.json').read_text()).get('resume',{}).get('chat')
        print(json.dumps({'manager':manager_id,'original':message['id'],'priorReply':replies[0]['id'],
                          'attachmentBytes':len(attachment),'newMessagesWhilePaused':0,'replays':1}),flush=True)
    finally: stop(prior)
