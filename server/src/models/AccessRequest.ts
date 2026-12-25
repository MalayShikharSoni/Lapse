import { model, Schema, type InferSchemaType } from 'mongoose';
import { STATUSES, isOpenStatus, type Status } from '../domain/statuses';
import { PROVIDERS } from './Resource';

/** One entry in a request's history, written in the same update as the status change. */
const eventSchema = new Schema(
  {
    at: { type: Date, default: Date.now, required: true },
    actor: {
      kind: { type: String, enum: ['user', 'system'], required: true },
      userId: { type: Schema.Types.ObjectId, ref: 'User' },
      _id: false,
    },
    action: { type: String, required: true },
    fromStatus: { type: String, enum: STATUSES },
    toStatus: { type: String, enum: STATUSES },
    meta: { type: Schema.Types.Mixed, default: {} },
  },
  { _id: false, minimize: false },
);

const accessRequestSchema = new Schema(
  {
    requester: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    resource: { type: Schema.Types.ObjectId, ref: 'Resource', required: true },
    // Copied at submit so later edits to the resource never change what gets revoked.
    resourceSnapshot: {
      name: { type: String, required: true },
      provider: { type: String, enum: PROVIDERS, required: true },
      providerConfig: { type: Schema.Types.Mixed, default: {} },
      _id: false,
    },
    githubUsername: { type: String },
    reason: { type: String, required: true, trim: true },
    durationMinutes: { type: Number, required: true, min: 1 },

    status: { type: String, enum: STATUSES, default: 'pending', required: true },
    // True in every status except the terminal ones. Always set together with status.
    isOpen: { type: Boolean, default: true, required: true },
    // What access is being asked for. One open request per key (partial unique index below).
    targetKey: { type: String, required: true },

    decidedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    decidedAt: Date,
    decisionNote: String,

    activatedAt: Date,
    expiresAt: Date,
    endedAt: Date,
    endedBy: {
      kind: { type: String, enum: ['user', 'system'] },
      userId: { type: Schema.Types.ObjectId, ref: 'User' },
      _id: false,
    },
    endReason: String,
    // Why the request is being revoked; decides expired vs revoked at the end.
    revokeIntent: { type: String, enum: ['expiry', 'revoke'] },
    providerGrantRef: String,

    // Set (and saved) BEFORE the provider is called. Proof that Lapse may have created access.
    grantAttemptedAt: Date,
    failureReason: String,

    attempts: {
      grant: { type: Number, default: 0 },
      revoke: { type: Number, default: 0 },
      _id: false,
    },
    nextAttemptAt: Date,
    lockedUntil: Date, // worker lease
    needsAttention: { type: Boolean, default: false, required: true },
    lastError: String,

    events: { type: [eventSchema], default: [] },
  },
  { timestamps: true, minimize: false },
);

// At most one OPEN request per target. Terminal requests do not count.
accessRequestSchema.index(
  { targetKey: 1 },
  { unique: true, partialFilterExpression: { isOpen: true }, name: 'one_open_request_per_target' },
);
accessRequestSchema.index({ status: 1, expiresAt: 1 });
accessRequestSchema.index({ status: 1, nextAttemptAt: 1 });
accessRequestSchema.index({ requester: 1, createdAt: -1 });
accessRequestSchema.index({ needsAttention: 1 });

// Keeps isOpen from drifting when a document is created or saved. State changes made
// with findOneAndUpdate bypass hooks and must set isOpen themselves (see transitions.ts).
accessRequestSchema.pre('validate', function (next) {
  this.isOpen = isOpenStatus(this.status as Status);
  next();
});

export type AccessRequestAttrs = InferSchemaType<typeof accessRequestSchema>;
export const AccessRequest = model('AccessRequest', accessRequestSchema);
