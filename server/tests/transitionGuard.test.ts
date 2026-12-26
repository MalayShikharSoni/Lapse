import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AccessRequest, AuditEvent, User, runAsTransition } from '../src/models';
import { transitionRequest } from '../src/services/requestTransition';
import { clearTestDb, startTestDb, stopTestDb } from './helpers/db';
import { makeRequest, makeUser } from './helpers/factories';

const REFUSAL = /only be changed through transitionRequest/;

describe('status changes happen only in transitionRequest', () => {
  beforeAll(async () => {
    await startTestDb();
    await Promise.all([User.init(), AccessRequest.init(), AuditEvent.init()]);
  });
  afterAll(stopTestDb);
  beforeEach(clearTestDb);

  describe('the database layer refuses everything else', () => {
    async function pendingRequest() {
      const owner = await makeUser();
      return makeRequest(owner._id, { status: 'pending' });
    }

    it.each([
      ['findOneAndUpdate with $set status', (id: unknown) => AccessRequest.findOneAndUpdate({ _id: id }, { $set: { status: 'active' } })],
      ['findOneAndUpdate with a bare status', (id: unknown) => AccessRequest.findOneAndUpdate({ _id: id }, { status: 'active' })],
      ['findByIdAndUpdate', (id: unknown) => AccessRequest.findByIdAndUpdate(id, { $set: { status: 'active' } })],
      ['updateOne', (id: unknown) => AccessRequest.updateOne({ _id: id }, { $set: { status: 'active' } })],
      ['updateMany', (id: unknown) => AccessRequest.updateMany({ _id: id }, { $set: { status: 'active' } })],
      ['replaceOne', (id: unknown) => AccessRequest.replaceOne({ _id: id }, { status: 'active', requester: id })],
      ['$set isOpen on its own', (id: unknown) => AccessRequest.updateOne({ _id: id }, { $set: { isOpen: false } })],
      ['$unset status', (id: unknown) => AccessRequest.updateOne({ _id: id }, { $unset: { status: '' } })],
      ['an update pipeline', (id: unknown) => AccessRequest.updateOne({ _id: id }, [{ $set: { status: 'active' } }])],
    ])('refuses %s', async (_label, run) => {
      const doc = await pendingRequest();
      await expect(Promise.resolve(run(doc._id))).rejects.toThrow(REFUSAL);
      const stored = await AccessRequest.findById(doc._id);
      expect(stored).toMatchObject({ status: 'pending', isOpen: true });
    });

    it('refuses saving a changed status on an existing document', async () => {
      const doc = await pendingRequest();
      doc.status = 'active';
      await expect(doc.save()).rejects.toThrow(REFUSAL);
      expect((await AccessRequest.findById(doc._id))?.status).toBe('pending');
    });

    it('refuses bulkWrite', async () => {
      const doc = await pendingRequest();
      await expect(
        AccessRequest.bulkWrite([{ updateOne: { filter: { _id: doc._id }, update: { $set: { status: 'active' } } } }]),
      ).rejects.toThrow();
      expect((await AccessRequest.findById(doc._id))?.status).toBe('pending');
    });

    it('still allows the worker bookkeeping that is not a status change', async () => {
      const doc = await pendingRequest();
      await AccessRequest.updateOne({ _id: doc._id }, { $set: { needsAttention: true, 'attempts.revoke': 2 } });
      await AccessRequest.findOneAndUpdate({ _id: doc._id }, { $set: { lockedUntil: new Date() } });
      await AccessRequest.updateOne({ _id: doc._id }, { $push: { events: { action: 'note', actor: { kind: 'system' } } } });
      const stored = await AccessRequest.findById(doc._id);
      expect(stored).toMatchObject({ status: 'pending', needsAttention: true });
      expect(stored?.attempts?.revoke).toBe(2);
    });

    it('allows creating a request, which is not a status change', async () => {
      await expect(pendingRequest()).resolves.toBeDefined();
    });

    it('allows a status change inside the transition context, and only there', async () => {
      const doc = await pendingRequest();
      await runAsTransition(() => AccessRequest.updateOne({ _id: doc._id }, { $set: { status: 'rejected', isOpen: false } }));
      expect((await AccessRequest.findById(doc._id))?.status).toBe('rejected');
      await expect(AccessRequest.updateOne({ _id: doc._id }, { $set: { status: 'active' } })).rejects.toThrow(REFUSAL);
    });
  });

  describe('transitionRequest itself', () => {
    it('does not let `set` override what the state machine decided', async () => {
      const owner = await makeUser();
      const doc = await makeRequest(owner._id, { status: 'active' });
      for (const key of ['status', 'isOpen', 'events', 'revokeIntent', 'endedAt', 'events.0']) {
        await expect(
          transitionRequest({
            requestId: doc.id,
            action: 'expire',
            actor: { kind: 'system' },
            set: { [key]: 'x' },
          }),
        ).rejects.toThrow(/may not contain/);
      }
      expect((await AccessRequest.findById(doc._id))?.status).toBe('active');
    });

    it('writes status, isOpen, intent, end time and the history event in one update', async () => {
      const owner = await makeUser();
      const doc = await makeRequest(owner._id, { status: 'active' });
      const updated = await transitionRequest({
        requestId: doc.id,
        action: 'expire',
        actor: { kind: 'system' },
        meta: { why: 'time is up' },
      });
      expect(updated).toMatchObject({ status: 'revoking', isOpen: true, revokeIntent: 'expiry' });
      expect(updated.events).toHaveLength(1);
      expect(updated.events[0]).toMatchObject({
        action: 'expire',
        fromStatus: 'active',
        toStatus: 'revoking',
        actor: { kind: 'system' },
        meta: { why: 'time is up' },
      });
    });

    it('sets the end time and closes the request on a terminal status', async () => {
      const owner = await makeUser();
      const doc = await makeRequest(owner._id, { status: 'revoking', revokeIntent: 'expiry' });
      const updated = await transitionRequest({ requestId: doc.id, action: 'revoke_completed', actor: { kind: 'system' } });
      expect(updated).toMatchObject({ status: 'expired', isOpen: false });
      expect(updated.endedAt).toBeInstanceOf(Date);
    });

    it('refuses a move the state machine does not allow, and writes nothing', async () => {
      const owner = await makeUser();
      const doc = await makeRequest(owner._id, { status: 'grant_failed' });
      await expect(
        transitionRequest({ requestId: doc.id, action: 'revoke_completed', actor: { kind: 'system' } }),
      ).rejects.toMatchObject({ status: 409, code: 'invalid_transition' });
      const stored = await AccessRequest.findById(doc._id);
      expect(stored?.status).toBe('grant_failed');
      expect(stored?.events).toHaveLength(0);
    });

    it('reports state_changed when the request moved between the read and the write', async () => {
      const owner = await makeUser();
      const doc = await makeRequest(owner._id, { status: 'active' });
      // Two expiries at once: one wins, the other must not apply a second time.
      const results = await Promise.allSettled([
        transitionRequest({ requestId: doc.id, action: 'expire', actor: { kind: 'system' } }),
        transitionRequest({ requestId: doc.id, action: 'expire', actor: { kind: 'system' } }),
      ]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect((await AccessRequest.findById(doc._id))?.events).toHaveLength(1);
    });
  });

  describe('the source code keeps to the rule', () => {
    const srcRoot = join(__dirname, '..', 'src');

    function sourceFiles(dir: string): string[] {
      return readdirSync(dir).flatMap((name) => {
        const full = join(dir, name);
        return statSync(full).isDirectory() ? sourceFiles(full) : full.endsWith('.ts') ? [full] : [];
      });
    }
    const files = sourceFiles(srcRoot).map((file) => ({
      path: relative(srcRoot, file).split(sep).join('/'),
      text: readFileSync(file, 'utf8'),
    }));
    const offenders = (pattern: RegExp, allowed: string[]) =>
      files.filter((f) => pattern.test(f.text) && !allowed.includes(f.path)).map((f) => f.path);

    it('only transitionRequest (and the model that defines it) uses runAsTransition', () => {
      expect(
        offenders(/runAsTransition/, ['models/AccessRequest.ts', 'models/index.ts', 'services/requestTransition.ts']),
      ).toEqual([]);
    });

    it('no other file updates, replaces or bulk-writes AccessRequest documents', () => {
      const writes = /AccessRequest\s*\.\s*(findOneAndUpdate|findByIdAndUpdate|updateOne|updateMany|replaceOne|findOneAndReplace|findByIdAndDelete|bulkWrite|insertMany)\b/;
      // requestBookkeeping.ts holds the worker's lease and grant-attempt writes. None of them
      // may touch status (checked just below, and refused at runtime by the model).
      expect(offenders(writes, ['services/requestTransition.ts', 'services/requestBookkeeping.ts'])).toEqual([]);
    });

    it('the bookkeeping file never writes status or isOpen', () => {
      const text = files.find((f) => f.path === 'services/requestBookkeeping.ts')?.text ?? '';
      expect(text).not.toBe('');
      const updateDocs = [...text.matchAll(/\$(?:set|min|max|inc|unset|push)\s*:\s*\{([^}]*)\}/g)].map((m) => m[1] ?? '');
      expect(updateDocs.length).toBeGreaterThan(0);
      for (const doc of updateDocs) expect(doc).not.toMatch(/\b(status|isOpen)\b/);
    });

    it('no file reaches around Mongoose to the raw AccessRequest collection', () => {
      const raw = /AccessRequest\s*\.\s*(collection|db)\s*\.\s*(update|replace|bulk|insert|delete|find(One)?And)/;
      expect(offenders(raw, [])).toEqual([]);
    });

    it('no file assigns a request status directly', () => {
      expect(offenders(/\b(request|doc|req|current|updated)\.(status|isOpen)\s*=[^=]/, [])).toEqual([]);
    });

    it('requests are created in exactly one place', () => {
      expect(offenders(/AccessRequest\s*\.\s*create\s*\(/, ['services/requestService.ts'])).toEqual([]);
    });
  });
});
