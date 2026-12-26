import type { Request, Response } from 'express';
import { HttpError } from '../middleware/errorHandler';
import * as requestService from '../services/requestService';
import { listAudit } from '../services/auditQueryService';
import type { AuditQuery, CreateRequestInput, ListRequestsQuery } from '../validation/requests';
import { toAuditEventDto, toRequestDto } from './dto';

function user(req: Request) {
  if (!req.user) throw new HttpError(401, 'unauthenticated', 'Please sign in');
  return req.user;
}

function idParam(req: Request): string {
  const id = req.params.id;
  if (!id) throw new HttpError(400, 'validation_error', 'Missing id');
  return id;
}

type RequestDoc = Awaited<ReturnType<typeof requestService.loadForResponse>>;

function detail(req: Request, doc: RequestDoc) {
  return { request: toRequestDto(doc, user(req).role, { includeEvents: true }) };
}

export async function createRequestHandler(req: Request, res: Response): Promise<void> {
  const created = await requestService.createRequest(user(req), req.body as CreateRequestInput);
  res.status(201).json(detail(req, await requestService.loadForResponse(created._id)));
}

export async function listRequestsHandler(req: Request, res: Response): Promise<void> {
  const { requests, total, page, limit } = await requestService.listRequests(
    user(req),
    req.query as unknown as ListRequestsQuery,
  );
  res.json({ requests: requests.map((r) => toRequestDto(r, user(req).role)), total, page, limit });
}

export async function getRequestHandler(req: Request, res: Response): Promise<void> {
  res.json(detail(req, await requestService.getRequestDetail(user(req), idParam(req))));
}

export async function approveHandler(req: Request, res: Response): Promise<void> {
  const { note } = req.body as { note?: string };
  res.json(detail(req, await requestService.approveRequest(user(req), idParam(req), note)));
}

export async function rejectHandler(req: Request, res: Response): Promise<void> {
  const { note } = req.body as { note: string };
  res.json(detail(req, await requestService.rejectRequest(user(req), idParam(req), note)));
}

export async function cancelHandler(req: Request, res: Response): Promise<void> {
  res.json(detail(req, await requestService.cancelRequest(user(req), idParam(req))));
}

export async function revokeHandler(req: Request, res: Response): Promise<void> {
  const { reason } = req.body as { reason: string };
  res.json(detail(req, await requestService.revokeRequest(user(req), idParam(req), reason)));
}

export async function retryHandler(req: Request, res: Response): Promise<void> {
  res.json(detail(req, await requestService.retryRequest(user(req), idParam(req))));
}

export async function listAuditHandler(req: Request, res: Response): Promise<void> {
  const { events, total, page, limit, names } = await listAudit(req.query as unknown as AuditQuery);
  res.json({ events: events.map((event) => toAuditEventDto(event, names)), total, page, limit });
}
