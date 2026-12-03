"""Run inside opencode-terminal.py's local provider and private network namespace."""
import json
import re
import shlex
import socket


def reset_probe(root, project, model, tmux, visible, type_text, enter, sessions, wait_for, api, screen):
    model.primary_requests = []
    (project / 'opencode.json').write_text(json.dumps({'commands': {'check-order': {
        'description': 'Review the fixture order', 'template': 'COUNTED-ORDER $ARGUMENTS'}}}))
    plugins = project / '.opencode/plugins'
    plugins.mkdir(parents=True)
    socket_path = str(root / 'manager.sock')
    trace = str(root / 'admissions.jsonl')
    server = """
import { appendFileSync } from 'node:fs';
import { request } from 'node:http';
export default {
  id: 'cezar-pre-dispatch-probe',
  async setup(ctx) {
    await ctx.session.hook('prompt', async (event) => {
      const { sessionID, messageID } = event;
      const ours = await new Promise(resolve => {
        const req = request({socketPath: SOCKET, path: '/' + sessionID + '/' + messageID}, res => {
          res.resume(); resolve(res.statusCode === 204);
        });
        req.on('error', () => resolve(false)); req.end();
      });
      appendFileSync(TRACE, JSON.stringify({sessionID, messageID, ours}) + '\\n');
      if (ours) await ctx.session.instructions.entry.put({ sessionID, key: 'fixture-role', value: 'Role marker MAGNOLIA-602' });
    });
  },
};
"""
    (plugins / 'cezar-context.ts').write_text(server.replace('SOCKET', json.dumps(socket_path)).replace('TRACE', json.dumps(trace)))
    tui = root / 'owner-plugin'
    tui.mkdir()
    (tui / 'tui.js').write_text("""
import { createServer } from 'node:http';
import { createRoot, createRenderEffect, on } from 'solid-js';
export default {
  id: 'cezar-local-admission-probe',
  setup(ctx) {
    let first;
    const dispose = createRoot(dispose => {
      createRenderEffect(on(() => {
        const route = ctx.ui.router.current();
        return route.type === 'session' ? route.sessionID : route.type;
      }, (current, previous) => {
        const pending = previous === 'home' ? ctx.data.session.pending.list(current) : [];
        first = previous !== 'home' ? undefined : {
          session: current, id: pending?.length === 1 ? pending[0].id : undefined,
          creating: ctx.data.session.creating?.(current) === true,
        };
      }));
      return dispose;
    });
    const server = createServer((req, res) => {
      const [,session,id] = req.url.split('/');
      if (session === 'select') {
        ctx.ui.router.navigate({type: 'session', sessionID: id});
        res.writeHead(204).end();
        return;
      }
      const route = ctx.ui.router.current();
      const local = ctx.data.session.pending.list(session) ?? [];
      const isFirst = first?.session === session && (first.creating || (first.id === id && local.some(m => m.id === id)));
      const visible = route.type === 'session' && route.sessionID === session;
      res.writeHead(isFirst && visible ? 204 : 409).end();
    });
    server.listen(SOCKET);
    return () => { dispose(); server.close(); };
  },
};
""".replace('SOCKET', json.dumps(socket_path)))
    config = json.dumps({'plugins': [{'package': str(tui)}]})
    tmux('new-session', '-d', '-s', 'probe', '-n', 'owner', '-x', '130', '-y', '40',
         shlex.join(['env', 'OPENCODE_CLI_CONFIG_CONTENT=' + config, 'opencode']))
    visible('owner', 'Ask anything')

    def verify_request(text, ours):
        def match():
            for raw in model.primary_requests:
                messages = json.loads(raw)
                if messages[-1].get('role') == 'user' and messages[-1].get('content') == text:
                    return raw
        req = wait_for('verbatim provider input ' + text, match)
        assert ('MAGNOLIA-602' in req) == ours, (text, (root / 'admissions.jsonl').read_text())

    def submit(pane, text, ours):
        type_text(pane, text)
        visible(pane, text)
        enter(pane)
        verify_request(text, ours)
        visible(pane, 'Fixture reply')

    def new_session():
        type_text('owner', '/new')
        wait_for('new session command', lambda: re.search(r'/new\s+New session', screen('owner')))
        enter('owner')
        visible('owner', 'Ask anything')

    submit('owner', 'original owned text', True)
    tmux('new-window', '-d', '-n', 'sibling', 'opencode')
    visible('sibling', 'Ask anything')
    new_session()
    draft = 'preserve my first draft after reset'
    type_text('owner', draft)
    visible('owner', draft)
    submit('sibling', 'independent first request', False)
    assert all(draft not in request for request in model.requests)
    visible('owner', draft)
    enter('owner')
    verify_request(draft, True)
    visible('owner', 'Fixture reply')

    new_session()
    type_text('owner', '/skills')
    wait_for('skill picker command', lambda: re.search(r'/skills\s+Skills', screen('owner')))
    enter('owner')
    visible('owner', 'fixture-lookup')
    type_text('owner', 'fixture-lookup')
    wait_for('filtered skill picker', lambda: 'OpenCode itself' not in screen('owner'))
    enter('owner')
    visible('owner', '@fixture-lookup')
    enter('owner')
    wait_for('first skill request with role', lambda: any(
        'TANAGER' in req and 'MAGNOLIA-602' in req for req in model.primary_requests))
    visible('owner', 'Fixture reply')

    new_session()
    type_text('owner', '/check-order')
    visible('owner', 'Review the fixture order')
    type_text('owner', ' PEONY-847')
    enter('owner')
    request = wait_for('expanded custom command at provider', lambda: next((r for r in model.primary_requests
        if 'COUNTED-ORDER PEONY-847' in r), None))
    assert 'MAGNOLIA-602' in request, (root / 'admissions.jsonl').read_text()
    visible('owner', 'Fixture reply')

    # Navigate to a pre-existing empty session from the same home screen.
    # Its first submission must stay ordinary, whether it is text or a command.
    def select_empty(title):
        ordinary = api('session.create', body={'location': {'directory': str(project)}, 'title': title})
        new_session()
        with socket.socket(socket.AF_UNIX) as client:
            client.connect(socket_path)
            client.sendall(('GET /select/' + ordinary['id'] + ' HTTP/1.0\r\n\r\n').encode())
            assert b'204' in client.recv(256)
        visible('owner', title)
    select_empty('Ordinary conversation')
    submit('owner', 'ordinary session from the same keyboard', False)
    select_empty('Ordinary command conversation')
    type_text('owner', '/check-order')
    visible('owner', 'Review the fixture order')
    type_text('owner', ' IRIS-128')
    enter('owner')
    req = wait_for('ordinary custom command', lambda: next((r for r in model.primary_requests
        if 'COUNTED-ORDER IRIS-128' in r), None))
    assert 'MAGNOLIA-602' not in req
    assert len(model.primary_requests) == len(sessions()) == 7
    print('Native launch, /new, a first skill and a first server command received the role. '
          'A sibling and both visits to existing empty conversations stayed ordinary. Seven inputs reached their models once.', flush=True)
