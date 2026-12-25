import { model, Schema, type InferSchemaType } from 'mongoose';

export const PROVIDERS = ['simulated', 'github'] as const;
export type ProviderName = (typeof PROVIDERS)[number];

const resourceSchema = new Schema(
  {
    name: { type: String, required: true, unique: true, trim: true },
    description: { type: String, default: '' },
    maxDurationMinutes: { type: Number, required: true, min: 1 },
    provider: { type: String, enum: PROVIDERS, required: true },
    // Shape depends on the provider (github: owner, repo, permission). Validated
    // with Zod in the resource step. Never holds tokens: those come from env.
    providerConfig: { type: Schema.Types.Mixed, default: {} },
    isActive: { type: Boolean, default: true, required: true },
  },
  { timestamps: true, minimize: false },
);

export type ResourceAttrs = InferSchemaType<typeof resourceSchema>;
export const Resource = model('Resource', resourceSchema);
