import type { Server } from 'node:http';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ONE_OPEN_REQUEST_INDEX, ensureIndexes } from '../src/db/ensureIndexes';
import { AccessRequest } from '../src/models';
import { startServer } from '../src/server';
import { clearTestDb, startTestDb, stopTestDb } from './helpers/db';

const collection = () => AccessRequest.collection;

function rawRequest(targetKey: string) {
  return {
    requester: new mongoose.Types.ObjectId(),
    resource: new mongoose.Types.ObjectId(),
    resourceSnapshot: { name: 'Repo', provider: 'simulated', providerConfig: {} },
    reason: 'x',
    durationMinutes: 60,
    status: 'active',
    isOpen: true,
    targetKey,
  };
}

async function dropRuleIndex() {
  try {
    await collection().dropIndex(ONE_OPEN_REQUEST_INDEX);
  } catch {
    // already gone
  }
}

describe('index guarantee at startup', () => {
  let server: Server | undefined;

  beforeAll(startTestDb);
  afterAll(stopTestDb);
  beforeEach(async () => {
    await clearTestDb();
    await AccessRequest.createCollection().catch(() => undefined);
  });
  afterEach(async () => {
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
    server = undefined;
    await clearTestDb();
    await dropRuleIndex();
  });

  it('builds the unique partial index and verifies its options', async () => {
    await dropRuleIndex();
    await expect(ensureIndexes()).resolves.toBeUndefined();
    const index = (await collection().indexes()).find((i) => i.name === ONE_OPEN_REQUEST_INDEX);
    expect(index?.unique).toBe(true);
    expect(index?.partialFilterExpression).toEqual({ isOpen: true });
  });

  it('can be run again without error', async () => {
    await ensureIndexes();
    await expect(ensureIndexes()).resolves.toBeUndefined();
  });

  it('fails when existing data already breaks the one-open-request rule', async () => {
    await dropRuleIndex();
    await collection().insertMany([rawRequest('simulated:r/u'), rawRequest('simulated:r/u')]);
    await expect(ensureIndexes()).rejects.toThrow();
  });

  it('fails when an index with the same name has different options', async () => {
    await dropRuleIndex();
    await collection().createIndex({ targetKey: 1 }, { name: ONE_OPEN_REQUEST_INDEX });
    await expect(ensureIndexes()).rejects.toThrow();
  });

  it('startServer does not listen when the indexes cannot be built', async () => {
    await dropRuleIndex();
    await collection().insertMany([rawRequest('simulated:r/u'), rawRequest('simulated:r/u')]);
    await expect(startServer(0)).rejects.toThrow();
  });

  it('startServer listens once the indexes exist, and the rule is enforced', async () => {
    await dropRuleIndex();
    server = await startServer(0);
    expect(server.listening).toBe(true);

    const res = await request(server).get('/api/health');
    expect(res.status).toBe(200);

    await AccessRequest.create({ ...rawRequest('simulated:r/u'), isOpen: undefined });
    await expect(AccessRequest.create({ ...rawRequest('simulated:r/u'), isOpen: undefined })).rejects.toMatchObject({
      code: 11000,
    });
  });
});
