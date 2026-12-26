import { randomUUID } from 'node:crypto';
import { SimulatedGrant } from '../models';
import type { AccessState, GrantProvider, GrantTarget } from './GrantProvider';

type Operation = 'check' | 'grant' | 'revoke';

export interface SimulatedProviderOptions {
  /** DEVELOPMENT ONLY: every revoke fails. */
  revokeFails?: boolean;
  /** Grants create an invitation that must be accepted (see `acceptInvitation`). */
  inviteOnGrant?: boolean;
}

/**
 * A stand-in for a real system, used in development and in tests. Its "access" lives
 * in the SimulatedGrant collection, so it outlives a server restart like the real
 * thing would. It can be told to fail, and it counts the calls made to it.
 */
export class SimulatedProvider implements GrantProvider {
  readonly calls: Record<Operation, number> = { check: 0, grant: 0, revoke: 0 };
  /** The target of every grant/revoke call, in order. */
  readonly callLog: Array<{ operation: Operation; targetKey: string }> = [];

  private readonly failuresLeft: Record<Operation, number> = { check: 0, grant: 0, revoke: 0 };
  private readonly alwaysFail: Record<Operation, boolean> = { check: false, grant: false, revoke: false };
  inviteOnGrant: boolean;

  constructor(options: SimulatedProviderOptions = {}) {
    this.alwaysFail.revoke = options.revokeFails ?? false;
    this.inviteOnGrant = options.inviteOnGrant ?? false;
  }

  // --- Controls ---

  /** Make the next `times` calls to `operation` throw, before doing anything. */
  failNext(operation: Operation, times = 1): this {
    this.failuresLeft[operation] += times;
    return this;
  }

  /** Make every call to `operation` throw until turned off. */
  failAlways(operation: Operation, on = true): this {
    this.alwaysFail[operation] = on;
    return this;
  }

  /** Someone already has access that Lapse did not give. */
  async seedExistingAccess(targetKey: string, state: 'active' | 'invited' = 'active'): Promise<void> {
    await SimulatedGrant.updateOne(
      { targetKey },
      { $setOnInsert: { targetKey, state, ref: `pre-existing-${randomUUID()}` } },
      { upsert: true },
    );
  }

  /** The invited person accepts: an invitation becomes working access. */
  async acceptInvitation(targetKey: string): Promise<void> {
    await SimulatedGrant.updateOne({ targetKey, state: 'invited' }, { $set: { state: 'active' } });
  }

  async stateOf(targetKey: string): Promise<AccessState> {
    const row = await SimulatedGrant.findOne({ targetKey });
    return row ? { state: row.state, ref: row.ref } : { state: 'none' };
  }

  async hasAccess(targetKey: string): Promise<boolean> {
    return (await this.stateOf(targetKey)).state !== 'none';
  }

  // --- GrantProvider ---

  async check(target: GrantTarget): Promise<AccessState> {
    this.begin('check', target);
    return this.stateOf(target.targetKey);
  }

  async grant(target: GrantTarget): Promise<Exclude<AccessState, { state: 'none' }>> {
    this.begin('grant', target);
    const existing = await this.stateOf(target.targetKey);
    if (existing.state !== 'none') return existing; // idempotent: already there
    const state = this.inviteOnGrant ? 'invited' : 'active';
    const ref = `simulated-${randomUUID()}`;
    await SimulatedGrant.updateOne({ targetKey: target.targetKey }, { $setOnInsert: { state, ref } }, { upsert: true });
    return { state, ref };
  }

  async revoke(target: GrantTarget): Promise<void> {
    this.begin('revoke', target);
    await SimulatedGrant.deleteOne({ targetKey: target.targetKey }); // already gone is fine
  }

  private begin(operation: Operation, target: GrantTarget): void {
    this.calls[operation] += 1;
    this.callLog.push({ operation, targetKey: target.targetKey });
    if (this.alwaysFail[operation]) {
      throw new Error(`Simulated ${operation} failure`);
    }
    if (this.failuresLeft[operation] > 0) {
      this.failuresLeft[operation] -= 1;
      throw new Error(`Simulated ${operation} failure`);
    }
  }
}
