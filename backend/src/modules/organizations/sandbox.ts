import { randomInt } from 'node:crypto';
import { Organization } from './organization.model';

/**
 * The RNC of a customer for testing: BillingSoft chooses it, in the range no taxpayer has (DGII
 * assigns none that starts with `000`), so a test customer can never hold the RNC a real company
 * will register with, nor make its registration a duplicate.
 */
export async function sandboxRnc(): Promise<string> {
  for (;;) {
    const rnc = `000${String(randomInt(0, 1_000_000)).padStart(6, '0')}`;
    if (!(await Organization.exists({ rnc }))) return rnc;
  }
}
