import { api } from '../api/client';
import type { RequestList } from '../api/types';
import { useLiveData } from './useLiveData';

export interface QueueBadge {
  /** Failed set-ups and removals: someone may need to act, or may still have access. */
  attention: number;
  /** Requests from other people waiting for a decision. */
  waiting: number;
}

/** The two numbers shown beside "Approvals" in the menu. Cheap, and refreshed every 20 seconds. */
export function useQueueBadge(userId: string, enabled: boolean): QueueBadge | undefined {
  const live = useLiveData<QueueBadge | null>(
    async (signal) => {
      if (!enabled) return null;
      const [pending, removing, setup] = await Promise.all([
        api<RequestList>('/requests?scope=all&status=pending&limit=100', { signal }),
        api<RequestList>('/requests?scope=all&status=revocation_failed&limit=1', { signal }),
        api<RequestList>('/requests?scope=all&status=grant_failed&limit=1', { signal }),
      ]);
      return {
        attention: removing.total + setup.total,
        waiting: pending.requests.filter((r) => r.requester?.id !== userId).length,
      };
    },
    () => (enabled ? 20_000 : null),
    `${userId}|${enabled}`,
  );
  return live.data ?? undefined;
}
