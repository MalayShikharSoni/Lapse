export const ROLES = ['requester', 'approver', 'admin'] as const;
export type Role = (typeof ROLES)[number];
