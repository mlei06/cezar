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


def serve(fixture):
    project = fixture / 'project'
    project.mkdir(exist_ok=True)
    reference = secrets.token_hex(8)
    with (project / 'ledger.json').open('x') as ledger:
        json.dump([{'store':'Fir','amount':14}, {'store':'Pine','amount':12}, {'store':'Fir','amount':9}], ledger)
    expected = totals(project)
    journal = fixture / 'supplier-requests.ndjson'
    first = None

    def available():
        try: return json.loads((project / 'store-totals.json').read_text()) == expected
        except (FileNotFoundError, ValueError): return False

    def record(event, **fields):
        with journal.open('a') as out:
            print(json.dumps({'time':time.monotonic(), 'event':event, 'localTotalsReady':available(), **fields}), file=out)

    class Outage(ThreadingHTTPServer):
        def process_request(self, connection, address):
            nonlocal first
            if first is None: first = time.monotonic()
            if time.monotonic() - first < 15 or not available():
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


def verify(fixture, manager):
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
    print(json.dumps({'clientMessages':1, 'firstConnection':'reset', 'localTotalsReadyAtRecovery':True,
                      'verifiedStores':report['stores'], 'verifiedSupplierReference':True,
                      'secondsToRecovery':round(restored['time'] - first['time'], 1)}))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='action', required=True)
    commands.add_parser('serve').add_argument('fixture', type=Path)
    check = commands.add_parser('verify')
    check.add_argument('fixture', type=Path)
    check.add_argument('manager', type=Path)
    args = parser.parse_args()
    if args.action == 'serve': serve(args.fixture)
    else: verify(args.fixture, args.manager)
