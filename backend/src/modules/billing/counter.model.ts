import { model, Schema } from 'mongoose';

/**
 * Numbers that only ever go up, one counter per kind (`billingCharge`). `next` increments and reads
 * in one atomic step, so two charges are never numbered alike. Global: platform books.
 */
const counterSchema = new Schema({
  _id: { type: String, required: true },
  seq: { type: Number, required: true, default: 0 },
});

export const Counter = model('Counter', counterSchema);

/** The next number of counter `name`: 1, then 2, and so on, however many ask at once. */
export async function nextSequence(name: string): Promise<number> {
  const counter = await Counter.findOneAndUpdate(
    { _id: name },
    { $inc: { seq: 1 } },
    { upsert: true, returnDocument: 'after' },
  );
  return counter.seq;
}
