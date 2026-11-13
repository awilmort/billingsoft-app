import { PRICED_PLAN_IDS } from '@billingsoft/shared';
import { model, Schema, type InferSchemaType } from 'mongoose';

/**
 * One plan of the price list (BILLINGSOFT_ARCHITECTURE.md §4.6): what it costs per month in pesos
 * before ITBIS, and every change made to that. A plan with no row costs what `PLAN_TERMS` says, so
 * the list needs no seeding. Global: the price list belongs to the platform.
 */
const planPriceSchema = new Schema(
  {
    plan: { type: String, enum: PRICED_PLAN_IDS, required: true, unique: true },
    monthlyPrice: { type: Number, required: true, min: 0 },
    history: {
      type: [
        new Schema(
          {
            previous: { type: Number, default: null },
            price: { type: Number, required: true },
            changedAt: { type: Date, required: true },
            /** An operator's email. */
            changedBy: { type: String, required: true, trim: true },
          },
          { _id: false },
        ),
      ],
      default: [],
    },
  },
  { timestamps: true },
);

export type PlanPriceAttributes = InferSchemaType<typeof planPriceSchema>;

export const PlanPrice = model('PlanPrice', planPriceSchema);
