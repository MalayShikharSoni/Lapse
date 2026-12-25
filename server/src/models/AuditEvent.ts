import { model, Schema, type InferSchemaType } from 'mongoose';

/**
 * Append-only log for events that are NOT part of a request (role changes,
 * user disable, resource changes). Request history lives inside the request.
 * There are no update or delete routes for this collection.
 */
const auditEventSchema = new Schema(
  {
    at: { type: Date, default: Date.now, required: true },
    actor: {
      kind: { type: String, enum: ['user', 'system'], required: true },
      userId: { type: Schema.Types.ObjectId, ref: 'User' },
      _id: false,
    },
    action: { type: String, required: true },
    entityType: { type: String, required: true },
    entityId: { type: String, required: true },
    meta: { type: Schema.Types.Mixed, default: {} },
  },
  { timestamps: false, minimize: false },
);

auditEventSchema.index({ entityId: 1, at: -1 });
auditEventSchema.index({ action: 1, at: -1 });
auditEventSchema.index({ 'actor.userId': 1, at: -1 });

export type AuditEventAttrs = InferSchemaType<typeof auditEventSchema>;
export const AuditEvent = model('AuditEvent', auditEventSchema);
