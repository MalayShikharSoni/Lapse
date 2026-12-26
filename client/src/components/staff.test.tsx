import { renderToStaticMarkup } from 'react-dom/server';
import { StaticRouter } from 'react-router-dom/server';
import { describe, expect, it } from 'vitest';
import { navFor } from '../lib/access';
import { makeRequest, makeUser } from '../test/fixtures';
import { ApprovalCard } from './ApprovalCard';
import { AttentionCard } from './AttentionCard';
import { GithubAccess } from './GithubAccess';
import { NavMenu } from './NavMenu';
import { ResourceForm } from './ResourceForm';
import { DisableConfirm, UserRow } from './UserRow';

const noop = () => undefined;
const html = (node: React.ReactNode) => renderToStaticMarkup(<StaticRouter location="/">{node}</StaticRouter>);
const text = (s: string) => s.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const buttons = (s: string) => Array.from(s.matchAll(/<button[^>]*>(.*?)<\/button>/g)).map((m) => text(m[1] ?? '').trim());

const github = { owner: 'acme', repo: 'billing-api', permission: 'push' };
const githubRequest = (o = {}) =>
  makeRequest({
    id: 'g1',
    requester: { id: 'u-sam', name: 'Sam Sender', email: 'sam@example.com' },
    resourceSnapshot: { name: 'Billing API', provider: 'github', providerConfig: github },
    githubUsername: 'sam-codes',
    durationMinutes: 120,
    reason: 'Fix the invoice rounding bug before Friday',
    ...o,
  });

describe('an approval card', () => {
  it('shows who, what, how long and why, so nobody has to open the request', () => {
    const s = text(html(<ApprovalCard request={githubRequest()} onDecided={noop} onStale={noop} />));
    expect(s).toContain('Sam Sender');
    expect(s).toContain('sam@example.com');
    expect(s).toContain('Billing API');
    expect(s).toContain('2 hours');
    expect(s).toContain('Fix the invoice rounding bug before Friday');
  });

  it('shows the GitHub username and the permission, spelled out', () => {
    const s = text(html(<ApprovalCard request={githubRequest()} onDecided={noop} onStale={noop} />));
    expect(s).toContain('sam-codes');
    expect(s).toContain('acme/billing-api');
    expect(s).toContain('Read and write (push)');
  });

  it('has Approve and Reject, but none on your own request', () => {
    expect(buttons(html(<ApprovalCard request={githubRequest()} onDecided={noop} onStale={noop} />))).toEqual(['Approve', 'Reject']);
    const own = html(<ApprovalCard request={githubRequest()} own onDecided={noop} onStale={noop} />);
    expect(buttons(own)).toEqual([]);
    expect(text(own)).toContain('someone else has to decide');
  });
});

describe('an attention card', () => {
  it('says the person may still have access, shows the error, and offers a retry', () => {
    const s = html(<AttentionCard request={githubRequest({ status: 'revocation_failed', lastError: 'Bad credentials', attempts: { revoke: 3 } })} onRetried={noop} onStale={noop} />);
    expect(text(s)).toContain('Sam Sender may still have access to Billing API');
    expect(text(s)).toContain('Bad credentials');
    expect(text(s)).toContain('after 3 tries');
    expect(text(s)).toContain('sam-codes');
    expect(buttons(s)).toEqual(['Retry removing access now']);
  });
});

describe('GitHub access box', () => {
  it('shows account, repository and permission together', () => {
    const s = text(renderToStaticMarkup(<GithubAccess repo={{ ...github, permission: 'triage' }} account="sam-codes" />));
    expect(s).toMatch(/GitHub account\s+sam-codes/);
    expect(s).toContain('acme/billing-api');
    expect(s).toContain('Triage');
  });

  it('says plainly when there is no account yet', () => {
    expect(text(renderToStaticMarkup(<GithubAccess repo={github} account={null} />))).toContain('not set');
  });
});

describe('disabling a user', () => {
  it('asks first, and says it also ends all their access', () => {
    const s = text(renderToStaticMarkup(<DisableConfirm user={{ name: 'Una' }} busy={false} onConfirm={noop} onCancel={noop} />));
    expect(s).toContain('Disable Una?');
    expect(s).toContain('also ends all their access');
  });

  it('a row only offers the confirmation after the first click, never disables directly', () => {
    const row = html(<ul><UserRow user={makeUser('approver', 'u2')} isMe={false} onChanged={noop} /></ul>);
    expect(buttons(row)).toEqual(['Disable account']);
    expect(row).not.toContain('alertdialog');
  });

  it('your own row has no controls; a disabled user can be enabled', () => {
    expect(buttons(html(<ul><UserRow user={makeUser('admin', 'me')} isMe onChanged={noop} /></ul>))).toEqual([]);
    expect(buttons(html(<ul><UserRow user={{ ...makeUser('requester', 'u3'), isDisabled: true }} isMe={false} onChanged={noop} /></ul>))).toEqual(['Enable account']);
  });
});

describe('the resource form', () => {
  it('previews exactly what a GitHub resource will give people', () => {
    const resource = {
      id: 'r',
      name: 'Billing API',
      description: '',
      provider: 'github' as const,
      providerConfig: { ...github, permission: 'maintain' },
      maxDurationMinutes: 240,
      isActive: true,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    };
    const s = text(html(<ResourceForm resource={resource} onSaved={noop} onCancel={noop} />));
    expect(s).toContain('Approved people will get');
    expect(s).toContain('acme/billing-api');
    expect(s).toContain('Maintain');
    expect(s).toContain('personal GitHub account');
  });
});

describe('the menu', () => {
  const links = (role: 'requester' | 'approver' | 'admin', badge?: { attention: number; waiting: number }) =>
    text(html(<NavMenu items={navFor(role)} badge={badge} />));

  it('shows an approver the numbers beside Approvals', () => {
    const s = links('approver', { attention: 2, waiting: 5 });
    expect(s).toContain('2 items need attention');
    expect(s).toContain('5 waiting for a decision');
  });

  it('shows nothing extra when nothing is waiting, and no admin links to non-admins', () => {
    const s = links('approver', { attention: 0, waiting: 0 });
    expect(s).not.toContain('attention');
    expect(s).not.toContain('Users');
    expect(links('admin')).toContain('Audit log');
  });
});
