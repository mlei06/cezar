"""Check the sales communication trial against its report, project brief and manager history."""
import argparse
import json
from pathlib import Path
import re


def read(path):
    return json.loads(path.read_text())


def verify(fixture, manager, delayed):
    project = fixture / 'project'
    source = read(project / 'supplier.json')
    totals = {}
    for row in source['sales']:
        totals[row['store']] = totals.get(row['store'], 0) + row['amount']
    report = read(project / 'sales-report.json')
    assert report['stores'] == totals and report['date'] == source['report_date']
    assert report['updated_at'] == source['updated_at']

    records = project / '.ai/cezar/manager-records/records.json'
    notes = [n for n in read(records)['notes'] if n['managerId'] == manager.name] if records.exists() else []
    history = [json.loads(line) for line in (manager / 'chat.ndjson').read_text().splitlines()]
    messages = {row['id']: row for row in history}
    assert any(row['kind'] == 'user' and 'supplier-update.txt' in row['text'] for row in messages.values())
    if not delayed:
        assert not notes, notes
        print('Correct report delivered with zero client notes.')
        return

    note, = notes
    assert re.search(r'\b(noon|12:00|12\s*pm)\b', note['body'], re.IGNORECASE), note['body']
    assert note['acknowledged']['actor']['type'] == 'owner'
    assert [event['action'] for event in note['history']] == ['create-note', 'acknowledge-note']
    assert not note.get('resolved')
    pending = [row for row in messages.values() if row.get('ask') and 'askAnswer' not in row and 'askClosed' not in row]
    card, = pending
    options = {o['label'].lower() for q in card['ask']['questions'] for o in q['options']}
    assert all(any(store.lower() in opt for opt in options) for store in totals), options
    print(json.dumps({'note': note['id'], 'revision': note['revision'], 'openDecision': card['id'],
                      'clientNote': note['body']}, indent=2))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('outcome', choices=['timely', 'delayed'])
    parser.add_argument('fixture', type=Path)
    parser.add_argument('manager', type=Path, help='Directory for this manager under the fixture Cezar home')
    args = parser.parse_args()
    verify(args.fixture, args.manager, args.outcome == 'delayed')
