import type { HydratedDocument } from 'mongoose';
import type { UserAttrs } from '../models/User';

/** The only shape in which a user leaves the server. Never includes the password hash. */
export function toUserDto(user: HydratedDocument<UserAttrs>) {
  return {
    id: user.id as string,
    email: user.email,
    name: user.name,
    role: user.role,
    githubUsername: user.githubUsername ?? null,
    isDisabled: user.isDisabled,
    createdAt: user.createdAt,
  };
}
