"""Check which client message authorized a note acknowledgement in a real terminal session."""
import urllib.error


def verify_client_notes(api, handle_prompt, rows, wait):
    receipts = {}
    for surface in ('terminal', 'cockpit'):
        note = api('/records', {'projectId': 'sales', 'command': {
            'action': 'create-note', 'title': 'The report will arrive later',
            'body': 'Your sales figures will arrive at noon today.'}})['record']
        note_id = note['id']

        def acknowledge():
            return api('/records', {'projectId': 'sales', 'command': {
                'action': 'acknowledge-note', 'id': note_id, 'revision': note['revision']}})['record']

        def expect_refusal():
            try:
                acknowledge()
            except urllib.error.HTTPError as err:
                assert err.code == 403, err
            else:
                raise AssertionError('Manager marked a note read without the current client request')

        expect_refusal()
        if surface == 'terminal':
            handle_prompt(surface, 'Show me my unread notes', expect_refusal)
        prompt = 'Mark note ' + note_id + ' as read'

        def check():
            ack = acknowledge()
            matches = wait('explicit request mirrored in chat', lambda: [
                m for m in rows() if m['kind'] == 'user' and m['text'] == prompt])
            assert len(matches) == 1
            message_id = matches[0]['id']
            assert message_id.startswith('terminal:') == (surface == 'terminal')
            assert ack['history'][-1]['detail'] == 'Owner message ' + message_id and ack['revision'] == 2
            receipts[note_id] = message_id

        handle_prompt(surface, prompt, check)
        expect_refusal()
    return receipts


def verify_saved_notes(records, receipts):
    notes = {note['id']: note for project in records['projects'] for note in project['notes']}
    for note_id, message_id in receipts.items():
        note = notes[note_id]
        assert note['acknowledged'] and note['revision'] == 2
        assert note['history'][-1]['detail'] == 'Owner message ' + message_id
