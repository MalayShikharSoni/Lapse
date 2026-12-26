import type { Request, Response } from 'express';
import { HttpError } from '../middleware/errorHandler';
import * as userService from '../services/userService';
import type { Role } from '../domain/roles';
import type { UpdateMeInput } from '../validation/users';
import { toUserDto } from './dto';

function actorId(req: Request): string {
  if (!req.user) throw new HttpError(401, 'unauthenticated', 'Please sign in');
  return req.user.id;
}

function idParam(req: Request): string {
  const id = req.params.id;
  if (!id) throw new HttpError(400, 'validation_error', 'Missing id');
  return id;
}

export async function listUsersHandler(_req: Request, res: Response): Promise<void> {
  const users = await userService.listUsers();
  res.json({ users: users.map(toUserDto) });
}

export async function changeRoleHandler(req: Request, res: Response): Promise<void> {
  const { role } = req.body as { role: Role };
  const user = await userService.changeRole(actorId(req), idParam(req), role);
  res.json({ user: toUserDto(user) });
}

export async function setDisabledHandler(req: Request, res: Response): Promise<void> {
  const { isDisabled } = req.body as { isDisabled: boolean };
  const user = await userService.setDisabled(actorId(req), idParam(req), isDisabled);
  res.json({ user: toUserDto(user) });
}

export async function updateMeHandler(req: Request, res: Response): Promise<void> {
  const user = await userService.updateMe(actorId(req), req.body as UpdateMeInput);
  res.json({ user: toUserDto(user) });
}
