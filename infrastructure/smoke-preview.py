#!/usr/bin/env python3
"""Verify one private synthetic account, including ONE live model turn; delete it afterwards.

No posts or comments are published. Credentials are read from an owner-only local file.
"""
import argparse
import json
from pathlib import Path
import time
import urllib.error
import urllib.request
import uuid
from datetime import datetime, timedelta, timezone


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--base-url', default='https://reeknee.129-154-239-50.sslip.io')
    parser.add_argument('--access-code-file', type=Path, default=Path.home() / '.config/reeknee/preview-access-code')
    args = parser.parse_args()
    base = args.base_url.rstrip('/')
    token = None

    def request(path, method='GET', body=None, expected=200, stream=False):
        headers = {'Content-Type': 'application/json'}
        if token:
            headers['Authorization'] = 'Bearer ' + token
        req = urllib.request.Request(base + path, data=None if body is None else json.dumps(body).encode(), headers=headers, method=method)
        try:
            response = urllib.request.urlopen(req, timeout=100)
        except urllib.error.HTTPError as error:
            if error.code != expected:
                raise RuntimeError(f'{method} {path} returned {error.code}, expected {expected}') from None
            return json.loads(error.read())
        if response.status != expected:
            response.close()
            raise RuntimeError('Unexpected HTTP status')
        if stream:
            return response
        with response:
            return json.load(response)

    def command(kind, payload, **extra):
        return request('/v1/commands', 'POST', {'operationId': str(uuid.uuid4()), 'type': kind, 'payload': payload, **extra})

    try:
        health = request('/health')
        assert health['version'] == '0.2.0' and health['provider'] == 'hive'
        request('/v1/snapshot', expected=401)
        session = request('/v1/demo-session', 'POST', {'accessCode': args.access_code_file.read_text().strip()})
        token = session['token']
        snapshot = session['snapshot']
        assert all(key in snapshot for key in ['conversations', 'reminders', 'checkins', 'progress'])
        message = {'messageId': str(uuid.uuid4()), 'conversationId': snapshot['defaultConversationId'],
                   'content': 'Synthetic research test: are muskmellon seeds proven to make ACL ligaments heal faster? Please check published sources and distinguish background nutrition from human healing evidence. Do not create any plans or reminders.'}
        started = time.monotonic()
        first_delta = None
        delta_count = 0
        visible = ''
        complete = None
        event = ''
        with request('/v1/chat/stream', 'POST', message, stream=True) as response:
            assert response.headers['Content-Type'].startswith('text/event-stream')
            for raw in response:
                line = raw.decode('utf-8').rstrip('\r\n')
                if line.startswith('event: '):
                    event = line[7:]
                elif line.startswith('data: '):
                    data = json.loads(line[6:])
                    if event == 'error':
                        raise RuntimeError('The streaming companion returned a controlled error')
                    if event == 'delta':
                        first_delta = first_delta if first_delta is not None else time.monotonic() - started
                        delta_count += 1
                        visible += data['text']
                    elif event == 'complete':
                        complete = data
        elapsed = time.monotonic() - started
        assert complete and first_delta is not None and elapsed - first_delta > 0.25 and delta_count > 1
        assert '<suggestions>' not in visible and '<think>' not in visible
        assert len(complete['message']['sources']) >= 1 and 1 <= len(complete['message']['suggestions']) <= 4
        assert not complete['snapshot']['reminders']
        with request('/v1/chat/stream', 'POST', message, stream=True) as response:
            replay = response.read().decode()
        assert '"replayed":true' in replay and 'event: delta' not in replay
        print(json.dumps({'live_stream': 'passed', 'first_delta_seconds': round(first_delta, 2), 'total_seconds': round(elapsed, 2),
                          'delta_count': delta_count, 'sources': len(complete['message']['sources']), 'replay': 'passed'}), flush=True)
        command('message.bookmark', {'bookmarked': True}, entityId=complete['message']['id'])
        conversation = command('conversation.create', {'title': 'A fresh synthetic chat'})
        suggestions = request('/v1/suggestions?conversationId=' + conversation['entityId'])
        assert 1 <= len(suggestions['suggestions']) <= 4
        assert any(message['bookmarked'] for message in conversation['snapshot']['messages'])
        command('preferences.update', {'timezone': 'UTC', 'quietStart': 0, 'quietEnd': 0})
        plan = command('plan.create', {'title': 'Synthetic chosen routine', 'kind': 'personal', 'category': 'nutrition',
                                     'sourceLabel': 'User-defined synthetic habit', 'tasks': [{'title': 'My chosen snack', 'detail': 'A fictional food habit, with no healing claim.'}]})
        due = (datetime.now(timezone.utc) + timedelta(minutes=1)).replace(second=0, microsecond=0)
        if (due - datetime.now(timezone.utc)).total_seconds() < 10:
            due += timedelta(minutes=1)
        reminder = command('reminder.create', {'title': 'Synthetic scheduled reminder', 'detail': 'Private verification only',
                                             'localTimes': [due.strftime('%H:%M')], 'weekdays': list(range(7)), 'timezone': 'UTC',
                                             'startDate': due.date().isoformat(), 'enabled': True, 'planId': plan['entityId']})
        reminder_id = reminder['entityId']
        assert not request('/v1/community')['member']['joined']
        print('PASS conversation/bookmark persistence, personalized suggestions, personal routine and scoped community read', flush=True)
        print('Waiting for the scheduled in-app reminder…', flush=True)
        until = time.monotonic() + 160
        while time.monotonic() < until:
            snapshot = request('/v1/snapshot')
            notifications = [item for item in snapshot['notifications'] if item.get('reminderId') == reminder_id]
            if notifications:
                assert len(notifications) == 1
                break
            time.sleep(5)
        else:
            raise RuntimeError('The scheduled reminder did not arrive within the verification window')
        checked = command('checkin.log', {'targetType': 'reminder', 'targetId': reminder_id, 'localDate': due.date().isoformat(),
                                         'slot': due.strftime('%H:%M'), 'completed': True, 'note': 'Synthetic check-in'})
        assert checked['snapshot']['progress']['totalCompleted'] >= 1
        exported = request('/v1/export')
        assert exported['community']['posts'] == []
        print('PASS durable reminder delivery, daily progress and private export; no community content published', flush=True)
    finally:
        if token:
            request('/v1/account', 'DELETE', {'confirm': 'DELETE'})
            request('/v1/snapshot', expected=401)
            print('Synthetic verification account deleted', flush=True)


if __name__ == '__main__':
    main()
