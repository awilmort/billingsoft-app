import { LINE_TAXES } from '@billingsoft/shared';
import { model, Schema, type InferSchemaType } from 'mongoose';

/**
 * Transactions an Organization is buying: the quote it was shown and the card payment it was sent
 * to. Nothing is owed until the payment arrives, and only then is the charge made and the pack
 * granted (so an abandoned purchase leaves no debt behind). Global, like BillingSoft's other books.
 */
const packOrderSchema = new Schema(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    quantity: { type: Number, required: true, min: 1 },
    unitPrice: { type: Number, required: true, min: 0 },
    tax: { type: String, enum: LINE_TAXES, required: true },
    lines: {
      type: [
        new Schema(
          {
            kind: { type: String, enum: ['pack', 'fee'], required: true },
            description: { type: String, required: true },
            amount: { type: Number, required: true, min: 0 },
          },
          { _id: false },
        ),
      ],
      required: true,
    },
    subtotal: { type: Number, required: true },
    itbis: { type: Number, required: true },
    total: { type: Number, required: true },
    checkoutSessionId: { type: String, required: true },
    status: { type: String, enum: ['pending', 'paid'], required: true, default: 'pending' },
    paidAt: { type: Date },
    createdBy: { type: String, required: true },
  },
  { timestamps: true },
);

packOrderSchema.index({ checkoutSessionId: 1 }, { unique: true });
packOrderSchema.index({ organizationId: 1, createdAt: -1 });

export type PackOrderAttributes = InferSchemaType<typeof packOrderSchema>;
export const PackOrder = model('PackOrder', packOrderSchema);
