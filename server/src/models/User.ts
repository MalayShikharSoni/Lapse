import { model, Schema, type InferSchemaType } from 'mongoose';
import { ROLES } from '../domain/roles';

const userSchema = new Schema(
  {
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    passwordHash: { type: String, required: true },
    name: { type: String, required: true, trim: true },
    role: { type: String, enum: ROLES, default: 'requester', required: true },
    githubUsername: { type: String, trim: true },
    isDisabled: { type: Boolean, default: false, required: true },
  },
  {
    timestamps: true,
    toJSON: {
      transform: (_doc, ret: Record<string, unknown>) => {
        delete ret.passwordHash;
        return ret;
      },
    },
  },
);

export type UserAttrs = InferSchemaType<typeof userSchema>;
export const User = model('User', userSchema);
