import type { AuditEvent } from '../api/types';
import { formatMinutes } from './errors';

export const AUDIT_ACTIONS: Array<{ value: string; label: string }> = [
  { value: 'role_changed', label: 'Role changes' },
  { value: 'user_disabled', label: 'Accounts disabled' },
  { value: 'user_enabled', label: 'Accounts enabled' },
  { value: 'resource_created', label: 'Resources created' },
  { value: 'resource_updated', label: 'Resources edited' },
  { value: 'resource_activated', label: 'Resources turned on' },
  { value: 'resource_deactivated', label: 'Resources turned off' },
  { value: 'admin_restored', label: 'Admin restored' },
];

const FIELD_WORDS: Record<string, string> = {
  name: 'the name',
  description: 'the description',
  maxDurationMinutes: 'the longest time allowed',
  providerConfig: 'the GitHub settings',
};

export interface AuditLine {
  /** One sentence, starting with who did it. */
  sentence: string;
  /** Extra specifics, if there are any. */
  detail?: string | undefined;
}

/** Plain-language version of one audit entry. Unknown entries still read sensibly. */
export function describeAudit(event: AuditEvent, viewerId: string): AuditLine {
  const who = event.actor.kind === 'system' ? 'Lapse' : event.actor.userId === viewerId ? 'You' : (event.actor.name ?? 'Someone');
  const target = event.entityName ? `“${event.entityName}”` : event.entityType === 'user' ? 'a user' : event.entityType === 'resource' ? 'a resource' : 'something';
  const possessive = event.entityName ? `${event.entityName}’s` : 'a user’s';
  const meta = event.meta ?? {};

  switch (event.action) {
    case 'role_changed':
      return { sentence: `${who} changed ${possessive} role`, detail: `From ${String(meta.from ?? '?')} to ${String(meta.to ?? '?')}.` };
    case 'user_disabled':
      return { sentence: `${who} disabled ${possessive} account`, detail: 'Their pending requests were cancelled and all their access was ended.' };
    case 'user_enabled':
      return { sentence: `${who} enabled ${possessive} account`, detail: 'Access that was ended is not restored.' };
    case 'resource_created':
      return { sentence: `${who} created the resource ${target}`, detail: meta.provider === 'github' ? 'A GitHub repository.' : undefined };
    case 'resource_activated':
      return { sentence: `${who} turned on the resource ${target}`, detail: 'People can ask for it again.' };
    case 'resource_deactivated':
      return { sentence: `${who} turned off the resource ${target}`, detail: 'No new requests. Existing access carries on.' };
    case 'resource_updated': {
      const changes = (meta.changes ?? {}) as Record<string, { from?: unknown; to?: unknown }>;
      const fields = Object.keys(changes);
      const parts = fields.map((field) => {
        const change = changes[field];
        if (field === 'maxDurationMinutes' && typeof change?.from === 'number' && typeof change.to === 'number') {
          return `longest time: ${formatMinutes(change.from)} → ${formatMinutes(change.to)}`;
        }
        return FIELD_WORDS[field] ?? field;
      });
      return {
        sentence: `${who} edited the resource ${target}`,
        detail: fields.length ? `Changed ${parts.join(', ')}. Requests already made keep their original settings.` : undefined,
      };
    }
    case 'admin_restored':
      return { sentence: `${who} made ${event.entityName ?? 'an account'} an admin again`, detail: 'There was no enabled admin left.' };
    default:
      return { sentence: `${who}: ${event.action.replace(/_/g, ' ')}` };
  }
}
