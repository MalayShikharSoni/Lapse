import { AccessRequest, AuditEvent, Resource, SimulatedGrant, User } from '../models';

const MODELS = [User, Resource, AccessRequest, AuditEvent, SimulatedGrant];

export const ONE_OPEN_REQUEST_INDEX = 'one_open_request_per_target';

/**
 * Builds every index and waits for it. The "one open request per target" rule
 * depends on a unique partial index, so the server must not take requests until
 * it exists. Rejects (and the server refuses to start) if any index cannot be
 * built, for example because existing data already breaks the rule, or an
 * index with the same name but different options is already there.
 */
export async function ensureIndexes(): Promise<void> {
  for (const model of MODELS) {
    await model.createIndexes();
  }
  await assertOneOpenRequestIndex();
}

/** Trust but verify: the index must exist AND have the options the rule needs. */
async function assertOneOpenRequestIndex(): Promise<void> {
  const indexes = await AccessRequest.collection.indexes();
  const index = indexes.find((i) => i.name === ONE_OPEN_REQUEST_INDEX);
  const partial = index?.partialFilterExpression as { isOpen?: unknown } | undefined;
  if (!index || index.unique !== true || partial?.isOpen !== true) {
    throw new Error(
      `Index "${ONE_OPEN_REQUEST_INDEX}" is missing or has the wrong options; ` +
        'refusing to start because one-open-request-per-target would not be enforced.',
    );
  }
}
