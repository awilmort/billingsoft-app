import type { CertificationSet } from '@billingsoft/shared';
import { dgiiDateTime } from '../ecf/ecfXml';
import approvalSet from './templates/approvalSet.json';
import dataSet from './templates/dataSet.json';
import type { SheetRow } from './workbook';

/**
 * DGII's two test sets as BillingSoft keeps them, so the automated certification needs no Excel
 * from the Organization or the portal. DGII's sets are the same for every applicant (its own
 * fictitious issuers, buyers and amounts) but for the applicant's RNC, so a set DGII gave one
 * applicant serves as the template for all: the applicant's RNC in it is `TEMPLATE_RNC`, a
 * placeholder, and `templateSheets` puts the Organization's RNC there. Nothing else changes.
 *
 * The templates hold the cells DGII fills in; the ones it leaves empty or `#e` (thousands in the
 * data set: 5,000 columns by row, which an Excel reader holds in hundreds of megabytes) are left
 * out, which reads the same (setToXml.ts).
 */

/** What the templates say where the applicant's RNC goes. */
const TEMPLATE_RNC = '000000000';

/** The columns that begin with the applicant's RNC (`CasoPrueba`: the RNC, then the e-NCF). */
const RNC_COLUMNS: Record<CertificationSet, string[]> = {
  data: ['RNCEmisor', 'CasoPrueba'],
  approvals: ['RNCComprador'],
};

// Every cell is text (testSets.test.ts); the type TypeScript infers from the rows is a union of
// their different columns, which `SheetRow` says better.
const TEMPLATES = {
  data: dataSet as unknown as Record<string, SheetRow[]>,
  approvals: approvalSet,
} satisfies Record<CertificationSet, Record<string, SheetRow[]>>;

/**
 * The sheets of `set` for the applicant `rnc`, as DGII's Excel would hold them. An approval is
 * dated when it is made (`approvedAt`), not when the template was.
 */
export function templateSheets(
  set: CertificationSet,
  rnc: string,
  approvedAt: Date,
): Record<string, SheetRow[]> {
  return Object.fromEntries(
    Object.entries(TEMPLATES[set]).map(([name, rows]) => [
      name,
      rows.map((row) => {
        const filled = { ...row };
        for (const column of RNC_COLUMNS[set]) {
          const value = filled[column];
          // Only the beginning: an e-NCF can hold the placeholder's digits too.
          if (value?.startsWith(TEMPLATE_RNC))
            filled[column] = rnc + value.slice(TEMPLATE_RNC.length);
        }
        return set === 'approvals'
          ? { ...filled, FechaHoraAprobacionComercial: dgiiDateTime(approvedAt) }
          : filled;
      }),
    ]),
  );
}
