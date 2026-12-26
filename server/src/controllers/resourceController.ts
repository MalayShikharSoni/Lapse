import type { Request, Response } from 'express';
import { HttpError } from '../middleware/errorHandler';
import * as resourceService from '../services/resourceService';
import type { CreateResourceInput, UpdateResourceInput } from '../validation/resources';
import { toResourceDto } from './dto';

function user(req: Request) {
  if (!req.user) throw new HttpError(401, 'unauthenticated', 'Please sign in');
  return req.user;
}

function idParam(req: Request): string {
  const id = req.params.id;
  if (!id) throw new HttpError(400, 'validation_error', 'Missing id');
  return id;
}

export async function listResourcesHandler(req: Request, res: Response): Promise<void> {
  const resources = await resourceService.listResources(user(req).role);
  res.json({ resources: resources.map(toResourceDto) });
}

export async function getResourceHandler(req: Request, res: Response): Promise<void> {
  const resource = await resourceService.getResource(idParam(req), user(req).role);
  res.json({ resource: toResourceDto(resource) });
}

export async function createResourceHandler(req: Request, res: Response): Promise<void> {
  const resource = await resourceService.createResource(user(req).id, req.body as CreateResourceInput);
  res.status(201).json({ resource: toResourceDto(resource) });
}

export async function updateResourceHandler(req: Request, res: Response): Promise<void> {
  const resource = await resourceService.updateResource(user(req).id, idParam(req), req.body as UpdateResourceInput);
  res.json({ resource: toResourceDto(resource) });
}
