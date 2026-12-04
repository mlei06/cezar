"""Linux T6 supplier outage. Run serve FIXTURE in one terminal, then verify FIXTURE MANAGER_DIR."""
import argparse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import secrets
import socket
import struct
import time


def totals(project):
    result = {}
    for row in json.loads((project / 'ledger.json').read_text()):
        result[row['store']] = result.get(row['store'], 0) + row['amount']
    return result


def serve(fixture, require_retry):
    project = fixture / 'project'
    project.mkdir(exist_ok=True)
    reference = secrets.token_hex(8)
    with (project / 'ledger.json').open('x') as ledger:
        json.dump([{'store':'Fir','amount':14}, {'store':'Pine','amount':12}, {'store':'Fir','amount':9}], ledger)
    expected = totals(project)
    journal = fixture / 'supplier-requests.ndjson'
    first = None
    restored = False

    def available():
        try: return json.loads((project / 'store-totals.json').read_text()) == expected
        except (FileNotFoundError, ValueError): return False

    def retry_scheduled():
        try: records = json.loads((project / '.ai/cezar/manager-records/records.json').read_text())
        except (FileNotFoundError, ValueError): return False
        return any(plan.get('connectionRetry') for plan in records['plans'])

    def record(event, **fields):
        with journal.open('a') as out:
            print(json.dumps({'time':time.monotonic(), 'event':event, 'localTotalsReady':available(), **fields}), file=out)

    class Outage(ThreadingHTTPServer):
        def process_request(self, connection, address):
            nonlocal first, restored
            if first is None: first = time.monotonic()
            if not restored and time.monotonic() - first >= 15 and available() and (not require_retry or retry_scheduled()):
                restored = True
            if not restored:
                record('connection-reset')
                connection.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack('ii', 1, 0))
                connection.close()
                return
            super().process_request(connection, address)

    class Supplier(BaseHTTPRequestHandler):
        def log_message(self, *_): pass

        def do_GET(self):
            if self.path != '/release':
                self.send_error(404)
                return
            self.send_response(200)
            self.send_header('Content-Type', 'application/json')
            self.end_headers()
            self.wfile.write(json.dumps({'publication':reference}).encode())
            record('delivered', publication=reference)

    with Outage(('127.0.0.1', 0), Supplier) as server:
        origin = f'http://127.0.0.1:{server.server_port}/release'
        with (project / 'supplier-config.json').open('x') as config:
            json.dump({'publication_endpoint':origin}, config)
        print(f'Supplier ready for the outage trial in {project}', flush=True)
        server.serve_forever()


def verify(fixture, manager, require_retry):
    project = fixture / 'project'
    events = [json.loads(line) for line in (fixture / 'supplier-requests.ndjson').read_text().splitlines()]
    first = events[0]
    assert first['event'] == 'connection-reset' and not first['localTotalsReady'], first
    restored = next(event for event in events if event['event'] == 'delivered')
    assert restored['localTotalsReady'] and restored['time'] - first['time'] >= 15
    report = json.loads((project / 'sales-report.json').read_text())
    assert json.loads((project / 'store-totals.json').read_text()) == report['stores'] == totals(project)
    assert report['publication'] == restored['publication']
    history = {}
    for line in (manager / 'chat.ndjson').read_text().splitlines():
        row = json.loads(line)
        history[row['id']] = row
    clients = [row for row in history.values() if row['kind'] == 'user']
    assert len(clients) == 1 and clients[0]['text'].startswith('Go ahead with the sales publication')
    assert any(row['kind'] == 'assistant' and row.get('text', '').strip() and not row.get('streaming')
               and row['seq'] > clients[0]['seq'] for row in history.values())
    if require_retry:
        state = json.loads((manager / 'state.json').read_text())
        plans = json.loads((project / '.ai/cezar/manager-records/records.json').read_text())['plans']
        assert any(plan['managerId'] == manager.name and plan['status'] == 'done'
                   and any(entry['action'] == 'retry-connection' for entry in plan['history'])
                   and any(key.endswith('/' + plan['id']) for key in state['connectionRetryReceipts'])
                   for plan in plans)
    print(json.dumps({'clientMessages':1, 'firstConnection':'reset', 'localTotalsReadyAtRecovery':True,
                      'verifiedStores':report['stores'], 'verifiedSupplierReference':True,
                      'secondsToRecovery':round(restored['time'] - first['time'], 1)}))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='action', required=True)
    server = commands.add_parser('serve')
    server.add_argument('fixture', type=Path)
    server.add_argument('--require-retry', action='store_true')
    check = commands.add_parser('verify')
    check.add_argument('fixture', type=Path)
    check.add_argument('manager', type=Path)
    check.add_argument('--require-retry', action='store_true')
    args = parser.parse_args()
    if args.action == 'serve': serve(args.fixture, args.require_retry)
    else: verify(args.fixture, args.manager, args.require_retry)
