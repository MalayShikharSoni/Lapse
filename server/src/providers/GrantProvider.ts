/**
 * How Lapse gives and takes away access in an outside system.
 *
 * Both write operations MUST be idempotent, because the worker may repeat them
 * after a crash or a timeout:
 *  - grant: if access (or an invitation) already exists, succeed and report it.
 *  - revoke: if the access (or invitation) is already gone, that is success.
 */
export type ProviderName = 'simulated' | 'github';

/** What the outside system says about one target right now. */
export type AccessState =
  | { state: 'none' }
  /** An invitation was sent but not accepted yet; access does not work until it is. */
  | { state: 'invited'; ref: string }
  | { state: 'active'; ref: string };

/** Everything a provider needs to know, copied from the request, never from the live resource. */
export interface GrantTarget {
  requestId: string;
  /** Identifies the access: the same key the one-open-request rule uses. */
  targetKey: string;
  provider: ProviderName;
  providerConfig: Record<string, unknown>;
  githubUsername?: string;
  /** Durable account id, once known. Takes precedence over the username. */
  githubAccountId?: number;
}

export interface GrantProvider {
  /** Read-only: does this target have access, and in what form? */
  check(target: GrantTarget): Promise<AccessState>;
  /**
   * Optional. Called just before the worker records that a grant is being attempted. Throw to
   * refuse: nothing has been changed in the outside system, so the request is not marked as
   * attempted and a later close will not call revoke.
   */
  preflight?(target: GrantTarget): Promise<{ accountId?: number } | void>;
  /** Idempotent. Resolves to the state after granting: `active`, or `invited`. */
  grant(target: GrantTarget): Promise<Exclude<AccessState, { state: 'none' }>>;
  /** Idempotent. Resolves when the target no longer has access or an invitation. */
  revoke(target: GrantTarget): Promise<void>;
}

/** The parts of a request a target is built from. */
interface TargetSource {
  id?: string | undefined;
  targetKey: string;
  githubUsername?: string | null | undefined;
  githubAccountId?: number | null | undefined;
  resourceSnapshot?: {
    provider: string;
    providerConfig?: unknown;
  } | null;
}

/** Builds the target from the request's own snapshot, so editing the resource changes nothing. */
export function targetFromRequest(request: TargetSource): GrantTarget {
  const snapshot = request.resourceSnapshot;
  if (!snapshot || !request.id) throw new Error(`Request ${request.id ?? '(unsaved)'} has no resource snapshot`);
  return {
    requestId: request.id,
    targetKey: request.targetKey,
    provider: snapshot.provider as ProviderName,
    providerConfig: JSON.parse(JSON.stringify(snapshot.providerConfig ?? {})) as Record<string, unknown>,
    ...(request.githubUsername ? { githubUsername: request.githubUsername } : {}),
    ...(request.githubAccountId ? { githubAccountId: request.githubAccountId } : {}),
  };
}
