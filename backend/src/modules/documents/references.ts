import {
  ECF_TYPE_RULES,
  ECF_TYPES,
  isModifiable,
  type DocumentStatus,
  type UnmodifiableStatus,
} from '@billingsoft/shared';
import Big from 'big.js';
import type { ClientSession } from 'mongoose';
import { EcfInvoiceError, type EcfInvoice } from '../ecf/ecfInvoice';
import { computeTotals } from '../ecf/totals';
import { EcfDocument } from './ecfDocument.model';

/**
 * Checks a document's reference (`InformacionReferencia`) against the document it references, when
 * that is one the current tenant issued through BillingSoft (implementation plan 5.1): what DGII
 * would otherwise refuse only once the new document is numbered, signed and sent. A reference to a
 * document issued elsewhere (on paper, before the Organization used BillingSoft, or by another RNC)
 * is DGII's alone to check.
 *
 * The credit cap is checked against the notes stored when the check runs: two credit notes on one
 * document issued at the same instant could each pass it, and DGII refuses whichever exceeds it.
 */

/** Why a document cannot be modified, by its status. */
const UNMODIFIABLE: Record<UnmodifiableStatus, string> = {
  signed: 'has not been sent to DGII: send it, or cancel its e-NCF (ANECF) instead',
  rejected: 'was rejected by DGII and has no fiscal effect to modify',
  annulled: 'had its e-NCF cancelled at DGII',
};

/** The types whose documents credit the one they reference. */
const CREDIT_NOTE_TYPES = ECF_TYPES.filter((type) => ECF_TYPE_RULES[type].creditNote);

/** Statuses of documents that never took effect, which credit nothing. */
const WITHOUT_EFFECT: DocumentStatus[] = ['rejected', 'annulled'];

const dop = (value: Big) => `DOP ${value.toFixed(2)}`;

/**
 * What the current tenant's credit notes in effect (neither rejected nor cancelled) have credited
 * on the document numbered `ncf`, read inside `session` when given.
 */
export async function creditedOn(ncf: string, session?: ClientSession): Promise<Big> {
  const notes = await EcfDocument.find({
    referencedNcf: ncf,
    documentType: { $in: CREDIT_NOTE_TYPES },
    status: { $nin: WITHOUT_EFFECT },
  })
    .select('total')
    .session(session ?? null);
  return notes.reduce((sum, note) => sum.plus(note.total.toString()), new Big(0));
}

/** What credit notes may still credit on `document`: its total less those in effect, at least 0. */
export async function creditableOn(document: {
  encf: string;
  total: { toString(): string };
}): Promise<Big> {
  const left = new Big(document.total.toString()).minus(await creditedOn(document.encf));
  return left.gt(0) ? left : new Big(0);
}

/**
 * Throws `EcfInvoiceError` when `invoice` references one of the tenant's documents in a way DGII
 * refuses: one never sent or without effect, under another issue date, a high-value consumer
 * invoice without identifying its buyer, or, for a credit note, crediting more than its total.
 * Reads inside `session`, the transaction that issues `invoice`; a preview, which issues nothing,
 * reads outside of one.
 */
export async function checkReference(invoice: EcfInvoice, session?: ClientSession): Promise<void> {
  const { reference } = invoice;
  if (!reference || reference.otherTaxpayerRnc) return;
  const referenced = await EcfDocument.findOne({ encf: reference.ncf }).session(session ?? null);
  if (!referenced) return;

  const issues: { path: string; message: string }[] = [];
  if (!isModifiable(referenced.status)) {
    const problem = UNMODIFIABLE[referenced.status as UnmodifiableStatus];
    issues.push({ path: 'reference.ncf', message: problem });
  }
  if (reference.issuedOn !== referenced.issuedOn) {
    issues.push({
      path: 'reference.issuedOn',
      message: `is not the issue date of ${reference.ncf} (${referenced.issuedOn})`,
    });
  }

  // DGII: a note on a consumer invoice that had to identify its buyer identifies the same way.
  const referencedTotal = new Big(referenced.total.toString());
  const { identifiedFrom } = ECF_TYPE_RULES[referenced.documentType].buyer;
  if (identifiedFrom !== undefined && referencedTotal.gte(identifiedFrom)) {
    const because = `${reference.ncf} is of DOP ${identifiedFrom.toLocaleString('en-US')} or more`;
    if (!invoice.buyer?.rnc && !invoice.buyer?.foreignId) {
      issues.push({ path: 'buyer.rnc', message: `is required: ${because}` });
    }
    if (!invoice.buyer?.razonSocial) {
      issues.push({ path: 'buyer.razonSocial', message: `is required: ${because}` });
    }
  }

  if (ECF_TYPE_RULES[invoice.type].creditNote) {
    const credited = (await creditedOn(reference.ncf, session)).plus(
      computeTotals(invoice.lines, invoice).total,
    );
    if (credited.gt(referencedTotal)) {
      issues.push({
        path: 'lines',
        message: `would credit ${dop(credited)} in all on ${reference.ncf}, more than its total of ${dop(referencedTotal)}`,
      });
    }
  }

  if (issues.length > 0) throw new EcfInvoiceError(issues);
}
