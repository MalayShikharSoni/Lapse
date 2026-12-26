import { describe, expect, it } from 'vitest';
import { STATUSES, type Role, type Status } from '../api/types';
import { makeRequest, makeUser } from '../test/fixtures';
import { availableActions, hasAnyAction } from './permissions';

const ROLES: Role[] = ['requester', 'approver', 'admin'];
const mine = (status: Status) => makeRequest({ status }); // requester is u-me
const theirs = (status: Status) => makeRequest({ status, requester: { id: 'someone-else', name: 'Sam' } });

describe('which buttons a person is shown', () => {
  it('the owner can cancel only while it is pending', () => {
    for (const status of STATUSES) {
      expect(availableActions(makeUser('requester'), mine(status)).cancel).toBe(status === 'pending');
    }
  });

  it('nobody else can cancel it, not even an admin', () => {
    for (const role of ['approver', 'admin'] as const) {
      expect(availableActions(makeUser(role, 'staff'), theirs('pending')).cancel).toBe(false);
    }
  });

  it('only an approver or admin can decide, and never on their own request', () => {
    expect(availableActions(makeUser('requester'), theirs('pending')).decide).toBe(false);
    expect(availableActions(makeUser('requester'), mine('pending')).decide).toBe(false);
    for (const role of ['approver', 'admin'] as const) {
      expect(availableActions(makeUser(role, 'staff'), theirs('pending')).decide).toBe(true);
      expect(availableActions(makeUser(role, 'u-me'), mine('pending')).decide).toBe(false); // no self-approval
    }
  });

  it('deciding is only offered on pending requests', () => {
    for (const status of STATUSES.filter((s) => s !== 'pending')) {
      expect(availableActions(makeUser('approver', 'staff'), theirs(status)).decide).toBe(false);
    }
  });

  it('ending access is offered to the owner and to staff, only while access exists or is being set up', () => {
    const endable: Status[] = ['active', 'provisioning', 'awaiting_acceptance', 'grant_failed'];
    for (const status of STATUSES) {
      const expected = endable.includes(status);
      expect(availableActions(makeUser('requester'), mine(status)).end).toBe(expected);
      expect(availableActions(makeUser('approver', 'staff'), theirs(status)).end).toBe(expected);
      expect(availableActions(makeUser('admin', 'staff'), theirs(status)).end).toBe(expected);
    }
  });

  it('a requester cannot end someone else\'s access', () => {
    expect(availableActions(makeUser('requester', 'stranger'), theirs('active')).end).toBe(false);
  });

  it('only staff can retry, and only a failed grant or a failed removal', () => {
    for (const status of STATUSES) {
      const expected = status === 'grant_failed' || status === 'revocation_failed';
      expect(availableActions(makeUser('requester'), mine(status)).retry).toBe(false);
      expect(availableActions(makeUser('approver', 'staff'), theirs(status)).retry).toBe(expected);
    }
  });

  it('finished requests offer nobody anything', () => {
    for (const status of ['rejected', 'cancelled', 'expired', 'revoked'] as const) {
      for (const role of ROLES) {
        expect(hasAnyAction(availableActions(makeUser(role, role === 'requester' ? 'u-me' : 'staff'), theirs(status)))).toBe(false);
      }
    }
  });

  it('a request that is revoking or whose removal is failing cannot be ended again', () => {
    expect(availableActions(makeUser('approver', 'staff'), theirs('revoking')).end).toBe(false);
    expect(availableActions(makeUser('approver', 'staff'), theirs('revocation_failed')).end).toBe(false);
  });
});
