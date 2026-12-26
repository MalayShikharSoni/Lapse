import { HttpError } from '../middleware/errorHandler';
import { User } from '../models';
import type { Role } from '../domain/roles';
import type { UpdateMeInput } from '../validation/users';
import { recordAudit } from './auditService';
import { cleanupDisabledUserRequests } from './disabledUserCleanup';

export async function listUsers() {
  return User.find().sort({ createdAt: 1 });
}

export async function getUser(id: string) {
  const user = await User.findById(id);
  if (!user) throw new HttpError(404, 'not_found', 'User not found');
  return user;
}

const isEnabledAdmin = (user: { role: string; isDisabled: boolean }) =>
  user.role === 'admin' && !user.isDisabled;

/**
 * Changes a user's role or disabled flag without ever leaving zero enabled admins.
 *
 * With a standalone MongoDB there are no transactions, so there are two checks:
 *
 * 1. Before writing: if this user is an enabled admin and the change would stop
 *    them being one, and no OTHER enabled admin exists, refuse without touching
 *    anything. A crash can therefore never leave the system with no admin.
 * 2. After writing: count the enabled admins again and undo the change if none
 *    remain. This only matters when two admins remove each other at the same
 *    moment (both pass check 1); at worst both are undone (a spurious 409), an
 *    admin is never lost. A crash inside this narrow race is repaired by
 *    `seed:admin`, which restores the ADMIN_EMAIL account.
 */
async function updateWithAdminGuard(
  id: string,
  change: { role?: Role; isDisabled?: boolean },
): Promise<{ before: { role: string; isDisabled: boolean }; after: Awaited<ReturnType<typeof getUser>> }> {
  const target = await getUser(id);
  const planned = {
    role: change.role ?? target.role,
    isDisabled: change.isDisabled ?? target.isDisabled,
  };
  if (isEnabledAdmin(target) && !isEnabledAdmin(planned)) {
    const others = await User.countDocuments({ _id: { $ne: target._id }, role: 'admin', isDisabled: false });
    if (others === 0) {
      throw new HttpError(409, 'last_admin', 'There must always be at least one enabled admin');
    }
  }

  const before = await User.findByIdAndUpdate(id, { $set: change }, { new: false });
  if (!before) throw new HttpError(404, 'not_found', 'User not found');

  const after = {
    role: change.role ?? before.role,
    isDisabled: change.isDisabled ?? before.isDisabled,
  };

  if (isEnabledAdmin(before) && !isEnabledAdmin(after)) {
    const remaining = await User.countDocuments({ role: 'admin', isDisabled: false });
    if (remaining === 0) {
      // Undo only if the user is still in the state we put them in.
      await User.updateOne(
        { _id: id, role: after.role, isDisabled: after.isDisabled },
        { $set: { role: before.role, isDisabled: before.isDisabled } },
      );
      throw new HttpError(409, 'last_admin', 'There must always be at least one enabled admin');
    }
  }
  return { before, after: await getUser(id) };
}

export async function changeRole(actorId: string, targetId: string, role: Role) {
  const existing = await getUser(targetId);
  if (existing.role === role) return existing;

  const { before, after } = await updateWithAdminGuard(targetId, { role });
  await recordAudit({
    actor: { kind: 'user', userId: actorId },
    action: 'role_changed',
    entityType: 'user',
    entityId: targetId,
    meta: { from: before.role, to: role },
  });
  return after;
}

/**
 * Disables or re-enables a user.
 *
 * Disabling: refuse if this is the last enabled admin; set the flag (login and
 * existing cookies stop working at once); then cancel their pending requests and
 * start revoking their other open ones. Disabling an already disabled user runs
 * the cleanup again, which is harmless and finishes interrupted work.
 */
export async function setDisabled(actorId: string, targetId: string, isDisabled: boolean) {
  const existing = await getUser(targetId);

  if (existing.isDisabled === isDisabled) {
    if (isDisabled) await cleanupDisabledUserRequests(existing._id);
    return existing;
  }

  const { after } = await updateWithAdminGuard(targetId, { isDisabled });
  await recordAudit({
    actor: { kind: 'user', userId: actorId },
    action: isDisabled ? 'user_disabled' : 'user_enabled',
    entityType: 'user',
    entityId: targetId,
  });
  if (isDisabled) await cleanupDisabledUserRequests(after._id);
  return after;
}

export async function updateMe(userId: string, input: UpdateMeInput) {
  const $set: Record<string, unknown> = {};
  const $unset: Record<string, ''> = {};
  if (input.name !== undefined) $set.name = input.name;
  if (input.githubUsername === null) $unset.githubUsername = '';
  else if (input.githubUsername !== undefined) $set.githubUsername = input.githubUsername;

  const user = await User.findByIdAndUpdate(
    userId,
    { ...(Object.keys($set).length ? { $set } : {}), ...(Object.keys($unset).length ? { $unset } : {}) },
    { new: true },
  );
  if (!user) throw new HttpError(404, 'not_found', 'User not found');
  return user;
}
