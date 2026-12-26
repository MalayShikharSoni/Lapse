import { model, Schema, type InferSchemaType } from 'mongoose';

/**
 * The "outside world" of the simulated provider: who currently has access to what.
 * Kept in the database, not in memory, so it survives a restart of the server just
 * like real access in GitHub would. Lapse itself never reads this collection; only
 * the simulated provider does.
 */
const simulatedGrantSchema = new Schema(
  {
    targetKey: { type: String, required: true, unique: true },
    state: { type: String, enum: ['active', 'invited'], required: true },
    ref: { type: String, required: true },
  },
  { timestamps: true },
);

export type SimulatedGrantAttrs = InferSchemaType<typeof simulatedGrantSchema>;
export const SimulatedGrant = model('SimulatedGrant', simulatedGrantSchema);
