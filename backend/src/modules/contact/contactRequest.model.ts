import { LOCALES } from '@billingsoft/shared';
import { model, Schema, type InferSchemaType } from 'mongoose';

/**
 * A demo or information request from the marketing site's contact form. Global: it comes from a
 * visitor, before any Organization exists for them — and it never creates one (Locked-in
 * Decision #8); BillingSoft follows up by hand.
 */
const contactRequestSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, lowercase: true, trim: true },
    company: { type: String, trim: true },
    phone: { type: String, trim: true },
    message: { type: String, required: true },
    /** The language the visitor wrote in, so the reply can match it. */
    locale: { type: String, enum: LOCALES, required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

export type ContactRequestAttributes = InferSchemaType<typeof contactRequestSchema>;

export const ContactRequest = model('ContactRequest', contactRequestSchema);
