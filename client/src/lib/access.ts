import type { Role } from '../api/types';

export interface NavItem {
  to: string;
  label: string;
  /** Matches only this exact path, so "My requests" is not lit up on "New request". */
  end?: boolean;
  badge?: 'approvals';
}

export const isStaffRole = (role: Role): boolean => role === 'approver' || role === 'admin';

/** Where someone lands after signing in: approvers and admins see the queue first. */
export function homeFor(role: Role): string {
  return isStaffRole(role) ? '/approvals' : '/requests';
}

/** The menu: each role sees only the pages it can use. */
export function navFor(role: Role): NavItem[] {
  const items: NavItem[] = [];
  if (isStaffRole(role)) items.push({ to: '/approvals', label: 'Approvals', badge: 'approvals' });
  items.push({ to: '/requests', label: 'My requests', end: true }, { to: '/requests/new', label: 'New request' });
  if (role === 'admin') {
    items.push({ to: '/admin/resources', label: 'Resources' }, { to: '/admin/users', label: 'Users' }, { to: '/admin/audit', label: 'Audit log' });
  }
  return items;
}
