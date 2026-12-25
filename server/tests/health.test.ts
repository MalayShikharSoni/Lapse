import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { startTestDb, stopTestDb } from './helpers/db';

describe('test harness', () => {
  beforeAll(startTestDb);
  afterAll(stopTestDb);

  it('serves /api/health', async () => {
    const res = await request(createApp()).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
  });

  it('returns the standard error shape for unknown API routes', async () => {
    const res = await request(createApp()).get('/api/nope');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('not_found');
  });

  it('talks to the in-memory MongoDB', async () => {
    const ping = await mongoose.connection.db?.admin().ping();
    expect(ping?.ok).toBe(1);
  });
});
