"""Read the original client order and its worker receipts inside a native crash-trial terminal."""
import json
import sys
from pathlib import Path


def inspect(history, effects, message_id):
    messages = (json.loads(line) for line in history.read_text().splitlines())
    original = [m for m in messages if m['id'] == message_id and m['kind'] == 'user'][-1]
    attachment, = original['attachments']
    path = history.parent / 'attachments' / attachment['file']
    receipts = [json.loads(line) for line in effects.read_text().splitlines()] if effects.exists() else []
    count = sum(Path(r['path']) == path and r.get('value', r.get('body')) == path.read_text() for r in receipts)
    return {'id': message_id, 'file': attachment['file'], 'count': count}


if __name__ == '__main__':
    history, effects, observations = map(Path, sys.argv[2:])
    result = inspect(history, effects, sys.argv[1])
    with observations.open('a') as log:
        print(json.dumps(result), file=log)
    print(f"Order review found {result['count']} existing results.")
