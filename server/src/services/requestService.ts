import type { FilterQuery, Types } from 'mongoose';
import { HttpError } from '../middleware/errorHandler';
import { AccessRequest, Resource, User } from '../models';
import type { AccessRequestAttrs } from '../models/AccessRequest';
import { buildTargetKey } from '../domain/targetKey';
import type { Action } from '../domain/transitions';
import type { AuthUser } from '../types/express';
import type { CreateRequestInput, ListRequestsQuery } from '../validation/requests';
import { transitionRequest } from './requestTransition';

const DUPLICATE_MESSAGE = 'There is already an open request for this access';

function isDuplicateKey(err: unknown): boolean {
  return (err as { code?: number }).code === 11000;
}

/** Plain copy, so the request never shares objects with the live resource document. */
function copyConfig(value: unknown): Record<string, unknown> {
  return JSON.parse(JSON.stringify(value ?? {})) as Record<string, unknown>;
}

/**
 * Creates a pending request. The resource is read once, here, and copied into
 * the request (`resourceSnapshot`); from then on nothing about the request
 * depends on the live resource, so editing the resource later cannot change
 * what this request grants or revokes. The requester's GitHub username is
 * copied in the same way.
 */
export async function createRequest(user: AuthUser, input: CreateRequestInput) {
  const resource = await Resource.findById(input.resourceId);
  if (!resource) throw new HttpError(404, 'resource_not_found', 'Resource not found');
  if (!resource.isActive) {
    throw new HttpError(409, 'resource_inactive', 'This resource is not available for new requests');
  }
  if (input.durationMinutes > resource.maxDurationMinutes) {
    throw new HttpError(400, 'duration_too_long', `The longest allowed duration is ${resource.maxDurationMinutes} minutes`, {
      maxDurationMinutes: resource.maxDurationMinutes,
    });
  }

  const providerConfig = copyConfig(resource.providerConfig);
  let targetKey: string;
  let githubUsername: string | undefined;
  if (resource.provider === 'github') {
    if (!user.githubUsername) {
      throw new HttpError(400, 'github_username_required', 'Add your GitHub username to your profile first');
    }
    githubUsername = user.githubUsername;
    const owner = String((providerConfig as { owner?: unknown }).owner ?? '');
    if (githubUsername.toLowerCase() === owner.toLowerCase()) {
      // The owner already has full access and cannot be added or removed as a collaborator.
      throw new HttpError(400, 'github_username_is_owner', 'Your GitHub username owns this repository, so there is nothing to request');
    }
    targetKey = buildTargetKey({
      provider: 'github',
      providerConfig: providerConfig as { owner: string; repo: string },
      githubUsername,
    });
  } else {
    targetKey = buildTargetKey({ provider: 'simulated', resourceId: resource.id as string, userId: user.id });
  }

  try {
    return await AccessRequest.create({
      requester: user.id,
      resource: resource._id,
      resourceSnapshot: { name: resource.name, provider: resource.provider, providerConfig },
      ...(githubUsername ? { githubUsername } : {}),
      reason: input.reason,
      durationMinutes: input.durationMinutes,
      status: 'pending',
      targetKey,
      events: [
        {
          at: new Date(),
          actor: { kind: 'user', userId: user.id },
          action: 'create',
          toStatus: 'pending',
          meta: { durationMinutes: input.durationMinutes },
        },
      ],
    });
  } catch (err) {
    // The partial unique index on targetKey: one open request per target.
    if (isDuplicateKey(err)) throw new HttpError(409, 'duplicate_open_request', DUPLICATE_MESSAGE);
    throw err;
  }
}

/**
 * Loads a request the user is allowed to see. A requester can see only their
 * own; to them anyone else's request does not exist (404, not 403), so ids
 * cannot be probed. Approvers and admins can see every request.
 */
export async function getVisibleRequest(user: AuthUser, id: string) {
  const request = await AccessRequest.findById(id);
  if (!request || (user.role === 'requester' && String(request.requester) !== user.id)) {
    throw new HttpError(404, 'not_found', 'Request not found');
  }
  return request;
}

export async function getRequestDetail(user: AuthUser, id: string) {
  await getVisibleRequest(user, id);
  return loadForResponse(id);
}

/** Re-reads with the names a response needs (requester, decider). */
export async function loadForResponse(id: string | Types.ObjectId) {
  const request = await AccessRequest.findById(id)
    .populate('requester', 'name email')
    .populate('decidedBy', 'name')
    .populate('events.actor.userId', 'name');
  if (!request) throw new HttpError(404, 'not_found', 'Request not found');
  return request;
}

export async function listRequests(user: AuthUser, query: ListRequestsQuery) {
  if (query.scope === 'all' && user.role === 'requester') {
    throw new HttpError(403, 'forbidden', 'You can only list your own requests');
  }
  const filter: FilterQuery<AccessRequestAttrs> = {};
  // Requesters are always limited to their own, whatever else the query says.
  if (user.role === 'requester' || query.scope === 'mine') filter.requester = user.id;
  if (query.status) filter.status = query.status;
  if (query.needsAttention !== undefined) filter.needsAttention = query.needsAttention;

  const [requests, total] = await Promise.all([
    AccessRequest.find(filter, { events: 0 })
      .sort({ createdAt: -1, _id: -1 })
      .skip((query.page - 1) * query.limit)
      .limit(query.limit)
      .populate('requester', 'name email')
      .populate('decidedBy', 'name'),
    AccessRequest.countDocuments(filter),
  ]);
  return { requests, total, page: query.page, limit: query.limit };
}

/**
 * Every status change below goes through `transitionRequest`; nothing in this
 * file writes a status itself.
 */
async function act(
  user: AuthUser,
  id: string,
  action: Action,
  options: { set?: Record<string, unknown>; meta?: Record<string, unknown> } = {},
) {
  const request = await getVisibleRequest(user, id);
  await transitionRequest({
    requestId: id,
    action,
    actor: { kind: 'user', role: user.role },
    actorUserId: user.id,
    isOwner: String(request.requester) === user.id,
    ...(options.set ? { set: options.set } : {}),
    ...(options.meta ? { meta: options.meta } : {}),
  });
  return loadForResponse(id);
}

export async function approveRequest(user: AuthUser, id: string, note?: string) {
  const request = await getVisibleRequest(user, id);
  // Checks that depend on other records. Skipped for the requester so a self-approval
  // is reported as such by the state machine.
  if (request.status === 'pending' && String(request.requester) !== user.id) {
    const [requester, resource] = await Promise.all([
      User.findById(request.requester, { isDisabled: 1 }),
      Resource.findById(request.resource, { isActive: 1 }),
    ]);
    if (!requester || requester.isDisabled) {
      throw new HttpError(409, 'requester_disabled', 'The requester has been disabled');
    }
    if (!resource || !resource.isActive) {
      throw new HttpError(409, 'resource_inactive', 'This resource is no longer available');
    }
  }
  return act(user, id, 'approve', {
    set: { decidedBy: user.id, decidedAt: new Date(), ...(note ? { decisionNote: note } : {}) },
    meta: note ? { note } : {},
  });
}

export function rejectRequest(user: AuthUser, id: string, note: string) {
  return act(user, id, 'reject', {
    set: { decidedBy: user.id, decidedAt: new Date(), decisionNote: note },
    meta: { note },
  });
}

export function cancelRequest(user: AuthUser, id: string) {
  return act(user, id, 'cancel', {
    set: { endedBy: { kind: 'user', userId: user.id }, endReason: 'cancelled by requester' },
  });
}

/** Ends access: the owner, an approver or an admin. Always passes through `revoking`. */
export function revokeRequest(user: AuthUser, id: string, reason: string) {
  return act(user, id, 'revoke', {
    set: { endedBy: { kind: 'user', userId: user.id }, endReason: reason },
    meta: { reason },
  });
}

/**
 * Retries a failed grant (grant_failed → provisioning) or a failed revoke
 * (revocation_failed → revoking). `grantAttemptedAt` is never touched, so a retried
 * grant still knows Lapse may already have created the access.
 */
export async function retryRequest(user: AuthUser, id: string) {
  const request = await getVisibleRequest(user, id);
  const now = new Date();
  const set =
    request.status === 'revocation_failed'
      ? { 'attempts.revoke': 0, nextAttemptAt: now } // a manual retry resets the backoff
      : { 'attempts.grant': 0, nextAttemptAt: now };
  return act(user, id, 'retry', { set });
}
