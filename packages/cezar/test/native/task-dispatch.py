"""Run with --run to kill a local cockpit between worker admission and its manager's dispatch receipt."""
import concurrent.futures
import json
import os
from pathlib import Path
import signal
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request

checkout = Path(__file__).resolve().parents[4]
cli = ['node', '--import', str(checkout / 'node_modules/tsx/dist/loader.mjs'),
       str(checkout / 'packages/cezar/src/index.ts')]


def exercise(root):
    home = root / 'cezar'
    project = root / 'project'
    home.mkdir()
    project.mkdir()
    subprocess.run(['git', 'init', '-q', str(project)], check=True)
    (project / 'ledger.txt').write_text('Pine 30\nCedar 45\n')
    subprocess.run(['git', 'add', 'ledger.txt'], cwd=project, check=True)
    subprocess.run(['git', '-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid',
                    'commit', '-qm', 'Seed local ledger'], cwd=project, check=True)
    (home / 'config.json').write_text(json.dumps({'projects': [{'id': 'sales', 'name': 'Sales', 'root': str(project)}]}))
    fault = root / 'cut.mjs'
    fault.write_text("""
import { promises as fs, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const rename = fs.rename.bind(fs);
fs.rename = async (from, to) => {
  if (to.startsWith(join(process.env.CEZ_HOME, 'managers') + '/') && to.includes('/task-requests/')) {
    const receipt = JSON.parse(readFileSync(from, 'utf8'));
    if (receipt.response) {
      writeFileSync(process.env.CEZ_FIXTURE_CUT, receipt.response.runId);
      process.kill(process.pid, 'SIGKILL');
    }
  }
  return rename(from, to);
};
""")
    with socket.socket() as listener:
        listener.bind(('127.0.0.1', 0))
        port = listener.getsockname()[1]
    origin = f'http://127.0.0.1:{port}'
    route = '/api/v1/workspace/managers'
    env = dict(os.environ, CEZ_HOME=str(home), CEZ_API_URL=origin, CEZ_DRY_RUN='1', CEZ_AUTO_PROJECT_MANAGERS='0',
               CEZ_AUTOMATIONS='0', CEZ_TELEMETRY='0', CEZ_NO_BANNER='1', CEZ_SKILLS_AUTO_UPDATE='0')
    cut = root / 'admitted'

    def api(path, body=None):
        request = urllib.request.Request(origin + path, data=json.dumps(body).encode() if body else None,
                                         headers={'Content-Type': 'application/json'})
        with urllib.request.urlopen(request, timeout=5) as response:
            return json.load(response)

    def launch(log, crash=False):
        extra = ['--import', str(fault)] if crash else []
        proc = subprocess.Popen([cli[0], *extra, *cli[1:], '--repo', str(project), '--port', str(port), '--no-open'],
                                cwd=project, stdout=log, stderr=log, env=dict(env, CEZ_FIXTURE_CUT=str(cut)))
        deadline = time.monotonic() + 40
        while proc.poll() is None and time.monotonic() < deadline:
            try:
                api(route)
                return proc
            except (ConnectionError, urllib.error.URLError):
                time.sleep(.15)
        proc.kill()
        proc.wait()
        raise AssertionError('The fixture cockpit failed to start')

    with (root / 'cockpit.log').open('w') as log:
        proc = launch(log, crash=True)
        try:
            manager = api(route, {'name': 'Reporting', 'instructions': 'Prepare the store count.', 'projects': ['sales'], 'autonomous': True,
                                  'runner': 'claude', 'cronMinutes': 0, 'followUp': False})
            manager_env = dict(env, CEZ_MANAGER_ID=manager['id'])
            def dispatch(brief='Read ledger.txt and report the number of stores.'):
                return subprocess.run([*cli, 'manager', 'task', 'create', '--project', 'sales',
                                       '--request-id', 'monthly-stores', brief], cwd=project,
                                      env=manager_env, text=True, capture_output=True, timeout=45)
            assert dispatch().returncode != 0
            assert proc.wait(timeout=10) == -signal.SIGKILL
            admitted = cut.read_text()
            proc = launch(log)
            with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
                replies = list(pool.map(lambda _: dispatch(), range(2)))
            for reply in replies:
                assert reply.returncode == 0 and admitted in reply.stdout, (reply.stdout, reply.stderr)
            changed = dispatch('Produce a different ledger')
            assert changed.returncode != 0 and 'different work' in changed.stderr
            request_file, = (home / 'managers' / manager['id'] / 'task-requests').glob('*.json')
            assert json.loads(request_file.read_text())['response']['runId'] == admitted
            scoped = api('/api/v1/p/sales/runs')
            assert [r['id'] for r in scoped if r.get('startedByManager', {}).get('id') == manager['id']] == [admitted]
            run = api('/api/v1/p/sales/runs/' + admitted)
            assert run['startedByManager']['requestId'] == 'monthly-stores'
            print(f'Two retries returned the admitted worker {admitted}. Reusing its request ID for different work was refused.')
        finally:
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait()


if __name__ == '__main__':
    if sys.argv[1:] != ['--run']:
        sys.exit(__doc__)
    with tempfile.TemporaryDirectory(prefix='cezar-task-request-') as directory:
        exercise(Path(directory))
