/**
 * Every status an access request can be in.
 *
 * The first seven are the original ones; `cancelled`, `provisioning`,
 * `awaiting_acceptance` and `grant_failed` cover the cases around granting
 * access (see the plan).
 */
export const STATUSES = [
  'pending',
  'rejected',
  'cancelled',
  'provisioning',
  'awaiting_acceptance',
  'grant_failed',
  'active',
  'revoking',
  'revocation_failed',
  'expired',
  'revoked',
] as const;

export type Status = (typeof STATUSES)[number];

/** Final states: nothing leaves them and Lapse no longer holds any access. */
export const TERMINAL_STATUSES = ['rejected', 'cancelled', 'expired', 'revoked'] as const;

export type TerminalStatus = (typeof TERMINAL_STATUSES)[number];

export function isTerminal(status: Status): status is TerminalStatus {
  return (TERMINAL_STATUSES as readonly Status[]).includes(status);
}

/**
 * A request is "open" in every status except the terminal ones. The partial
 * unique index on targetKey only covers open requests, so a target becomes
 * reusable only once its request is terminal.
 */
export function isOpenStatus(status: Status): boolean {
  return !isTerminal(status);
}
