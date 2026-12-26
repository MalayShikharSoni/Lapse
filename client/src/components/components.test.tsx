import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { STATUSES } from '../api/types';
import { availableActions } from '../lib/permissions';
import { STATUS_LABEL } from '../lib/status';
import { makeEvent, makeRequest, makeUser } from '../test/fixtures';
import { Countdown } from './Countdown';
import { RequestActions } from './RequestActions';
import { StatusBadge } from './StatusBadge';
import { Timeline } from './Timeline';

/** Renders the actions panel as a given person would see it. */
function actionsFor(role: 'requester' | 'approver' | 'admin', request: ReturnType<typeof makeRequest>, userId = role === 'requester' ? 'u-me' : 'staff') {
  const user = makeUser(role, userId);
  const actions = availableActions(user, request);
  const owner = request.requester?.id === user.id;
  return renderToStaticMarkup(<RequestActions request={request} actions={actions} isOwner={owner} onChanged={() => undefined} onStale={() => undefined} />);
}

const buttons = (html: string) => Array.from(html.matchAll(/<button[^>]*>(.*?)<\/button>/g)).map((m) => (m[1] ?? '').replace(/<[^>]+>/g, '').trim());

describe('the buttons on the request page', () => {
  it('a requester with a pending request can only cancel it', () => {
    expect(buttons(actionsFor('requester', makeRequest({ status: 'pending' })))).toEqual(['Cancel request']);
  });

  it('an approver looking at someone else\'s pending request can only review it', () => {
    const request = makeRequest({ status: 'pending', requester: { id: 'someone', name: 'Sam' } });
    expect(buttons(actionsFor('approver', request))).toEqual(['Review this request']);
  });

  it('an admin looking at their own pending request can cancel it but not review it, because nobody approves their own', () => {
    expect(buttons(actionsFor('admin', makeRequest({ status: 'pending' }), 'u-me'))).toEqual(['Cancel request']);
  });

  it('an owner with active access can end it early; a stranger cannot', () => {
    expect(buttons(actionsFor('requester', makeRequest({ status: 'active' })))).toEqual(['End my access now']);
    expect(buttons(actionsFor('requester', makeRequest({ status: 'active' }), 'stranger'))).toEqual([]);
  });

  it('staff can revoke someone\'s active access', () => {
    const request = makeRequest({ status: 'active', requester: { id: 'someone', name: 'Sam' } });
    expect(buttons(actionsFor('approver', request))).toEqual(['Revoke access']);
  });

  it('a failed removal offers staff a retry, and the requester nothing', () => {
    const request = makeRequest({ status: 'revocation_failed', requester: { id: 'u-me', name: 'Rita' } });
    expect(buttons(actionsFor('approver', request))).toEqual(['Retry removing access now']);
    expect(buttons(actionsFor('requester', request))).toEqual([]);
  });

  it('a failed grant lets staff retry or close it', () => {
    const request = makeRequest({ status: 'grant_failed', requester: { id: 'someone', name: 'Sam' } });
    expect(buttons(actionsFor('admin', request))).toEqual(['Try setting up again', 'Close this request']);
  });

  it('a finished request has no buttons for anybody', () => {
    for (const status of ['rejected', 'cancelled', 'expired', 'revoked'] as const) {
      expect(buttons(actionsFor('admin', makeRequest({ status, requester: { id: 'someone', name: 'Sam' } })))).toEqual([]);
    }
  });

  it('never shows the reject or approve buttons until review is opened', () => {
    const html = actionsFor('approver', makeRequest({ status: 'pending', requester: { id: 'someone', name: 'Sam' } }));
    expect(html).not.toContain('Approve');
    expect(html).not.toContain('Reject');
  });
});

describe('status badge', () => {
  it('writes the status in words for every status, so colour is never the only signal', () => {
    for (const status of STATUSES) {
      expect(renderToStaticMarkup(<StatusBadge status={status} />)).toContain(STATUS_LABEL[status].label);
    }
  });
});

describe('countdown', () => {
  it('shows the time left, and says so when the time is up', () => {
    const now = Date.now();
    const soon = renderToStaticMarkup(<Countdown expiresAt={new Date(now + 125_000).toISOString()} activatedAt={new Date(now - 60_000).toISOString()} />);
    expect(soon).toMatch(/Time left/);
    expect(soon).toMatch(/2:0\d|2:05|2:04/);
    expect(soon).toMatch(/role="timer"/);

    const over = renderToStaticMarkup(<Countdown expiresAt={new Date(now - 5000).toISOString()} />);
    expect(over).toMatch(/The time is up/);
    expect(over).toMatch(/Ending now/);
    // Overdue access must not look healthy.
    expect(over).toMatch(/soon/);
  });

  it('is a single short line in a list', () => {
    const html = renderToStaticMarkup(<Countdown compact expiresAt={new Date(Date.now() + 3_700_000).toISOString()} />);
    expect(html).toMatch(/1:01:\d\d left/);
  });
});

describe('history timeline', () => {
  const viewer = { id: 'u-me', isStaff: false };

  it('shows what happened in order, oldest first, with who did it', () => {
    const html = renderToStaticMarkup(
      <Timeline
        viewer={viewer}
        events={[
          makeEvent({ action: 'create', at: '2026-06-01T12:00:00Z', actor: { kind: 'user', userId: 'u-me', name: 'Rita' } }),
          makeEvent({ action: 'approve', at: '2026-06-01T12:05:00Z', actor: { kind: 'user', userId: 'a1', name: 'Alex Approver' }, meta: { note: 'Fine by me' } }),
          makeEvent({ action: 'grant_succeeded', at: '2026-06-01T12:05:05Z', meta: { expiresInMinutes: 60 } }),
        ]}
      />,
    );
    const order = ['Request sent', 'Approved', 'Access turned on'].map((text) => html.indexOf(text));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(html).toContain('You');
    expect(html).toContain('Alex Approver');
    expect(html).toContain('Lapse (automatic)');
    expect(html).toContain('Fine by me');
    expect(html).toContain('It lasts 1 hour.');
  });

  it('keeps provider error text away from a requester but shows it to staff', () => {
    const events = [makeEvent({ action: 'revoke_failed', meta: { error: 'GitHub said no (403)', attempts: 2 } })];
    expect(renderToStaticMarkup(<Timeline viewer={viewer} events={events} />)).not.toContain('GitHub said no');
    expect(renderToStaticMarkup(<Timeline viewer={{ id: 'staff', isStaff: true }} events={events} />)).toContain('GitHub said no (403)');
  });

  it('has a friendly empty state', () => {
    expect(renderToStaticMarkup(<Timeline viewer={viewer} events={[]} />)).toContain('Nothing has happened yet');
  });
});
