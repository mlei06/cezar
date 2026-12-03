"""Run the shared offline task fixture and check the reports the native manager actually saw."""
import json
from pathlib import Path
import re
import subprocess


def finish_workers(project, project_id, manager_id, env):
    fixture = Path(__file__).with_name('offline-worker-reports.ts')
    loader = fixture.parents[4] / 'node_modules/tsx/dist/loader.mjs'
    return json.loads(subprocess.check_output(['node', '--import', str(loader), str(fixture), str(project),
                                               project_id, manager_id], env=env, text=True))


def verify_reports(reports, batches, history):
    assert sorted(map(len, batches)) == [1, 20], batches
    assert sorted(label for batch in batches for label in batch) == sorted(reports.values()), batches
    assert sorted(m['taskReport']['runId'] for m in history if m.get('taskReport')) == sorted(reports)
    assert sum(m.get('jobName') == 'Order check' for m in history) == 1
    assert not any(re.search(r'CEDAR-\d{3}|OAK-634', m.get('text', '')) for m in history if m['kind'] == 'user')
