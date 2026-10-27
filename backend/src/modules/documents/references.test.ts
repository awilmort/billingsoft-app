import type { DocumentStatus, EcfType } from '@billingsoft/shared';
import type { Types } from 'mongoose';
import { pino } from 'pino';
import { beforeEach, describe, expect, it } from 'vitest';
import { TestClock } from '../../../test/app';
import { useTestDatabase } from '../../../test/database';
import { LocalDataKeys } from '../../../test/dataKeys';
import { FakeDgii } from '../../../test/fakeDgii';
import { createIssuer } from '../../../test/fixtures';
import { draftFor, issuingServices, lineTotalling, recordRanges } from '../../../test/issuing';
import { runWithTenant } from '../../tenancy/tenantContext';
import { createCertificateCustody } from '../certificates/certificateCustody';
import { EcfInvoiceError, type EcfInvoiceLine } from '../ecf/ecfInvoice';
import { Sequence } from '../sequences/sequence.model';
import { EcfDocument } from './ecfDocument.model';
import type { DocumentDraft, Issuing } from './issuing.service';

useTestDatabase();

const ACTOR = 'user:test';
const RNC = '131000001';

let issuing: Issuing;
let organizationId: Types.ObjectId;

beforeEach(async () => {
  const logger = pino({ level: 'silent' });
  const clock = new TestClock(new Date('2026-10-22T14:05:09Z'));
  const custody = createCertificateCustody({
    dataKeys: new LocalDataKeys(),
    logger,
    now: clock.now,
  });
  const services = issuingServices(custody, logger, clock.now);
  issuing = services.issuing;
  ({ organizationId } = await createIssuer(custody, new FakeDgii(), RNC));
  await recordRanges(services.sequences, organizationId);
});

const inTenant = <T>(fn: () => Promise<T>) => runWithTenant(organizationId, fn);
const issue = (draft: DocumentDraft) => inTenant(() => issuing.issue({ draft, actor: ACTOR }));
const setStatus = (id: Types.ObjectId, status: DocumentStatus) =>
  inTenant(() => EcfDocument.updateOne({ _id: id }, { $set: { status } }));

/** One exempt line of `amount`: a document totalling exactly that. */
const totalling = (amount: string): EcfInvoiceLine[] => [
  { name: 'Ajuste', kind: 'service', quantity: '1', unitPrice: amount, tax: 'exempt' },
];

/** An original of `type` with `lines`, accepted by DGII. */
async function accepted(type: EcfType = '31', lines?: EcfInvoiceLine[]) {
  const document = await issue(draftFor(RNC, type, lines));
  await setStatus(document._id, 'accepted');
  return document;
}

/** A note of `type` on `original`, with `lines`; `changes` replaces whole top-level fields. */
const noteOn = (
  original: { encf: string; issuedOn: string },
  type: '33' | '34' = '34',
  lines?: EcfInvoiceLine[],
  changes: Partial<DocumentDraft> = {},
): DocumentDraft => ({
  ...draftFor(RNC, type, lines),
  reference: { ncf: original.encf, issuedOn: original.issuedOn, modification: 'correctsAmounts' },
  ...changes,
});

/** The field paths issuing refused `draft` for. */
async function refusal(draft: DocumentDraft): Promise<string[]> {
  const error = await issue(draft).catch((err: unknown) => err);
  if (!(error instanceof EcfInvoiceError)) throw new Error(`Not refused: ${String(error)}`);
  return error.issues.map((issue) => issue.path);
}

describe('a note on one of the Organization’s documents', () => {
  it('is issued, and stored with what it references', async () => {
    const original = await accepted();

    const note = await issue(noteOn(original));

    expect(note.referencedNcf).toBe(original.encf);
    expect(note.xml).toContain(`<NCFModificado>${original.encf}</NCFModificado>`);
  });

  it.each([
    ['signed', false],
    ['rejected', false],
    ['annulled', false],
    ['in_process', true],
    ['accepted', true],
    ['conditionally_accepted', true],
    ['unresolved', true],
  ] as const)('on a document %s: issued %s', async (status, issued) => {
    const original = await issue(draftFor(RNC, '31'));
    await setStatus(original._id, status);

    if (issued) {
      await expect(issue(noteOn(original))).resolves.toBeDefined();
    } else {
      expect(await refusal(noteOn(original))).toEqual(['reference.ncf']);
    }
  });

  it('is refused under another issue date, and consumes no e-NCF', async () => {
    const original = await accepted();

    expect(await refusal(noteOn({ encf: original.encf, issuedOn: '2026-10-21' }))).toEqual([
      'reference.issuedOn',
    ]);
    const [range] = await inTenant(() => Sequence.find({ documentType: '34' }).lean());
    expect(range!.next).toBe(1);
    expect(await inTenant(() => EcfDocument.countDocuments({ documentType: '34' }))).toBe(0);
  });
});

describe('credit notes', () => {
  it('credit at most the total of the document they reference, all together', async () => {
    const original = await accepted('31', totalling('2950'));

    await issue(noteOn(original, '34', totalling('2000')));
    await issue(noteOn(original, '34', totalling('950')));

    expect(await refusal(noteOn(original, '34', totalling('0.01')))).toEqual(['lines']);
  });

  it('do not count notes that never took effect', async () => {
    const original = await accepted('31', totalling('2950'));
    const rejected = await issue(noteOn(original, '34', totalling('2950')));
    await setStatus(rejected._id, 'rejected');

    await expect(issue(noteOn(original, '34', totalling('2950')))).resolves.toBeDefined();
  });

  it('are refused for more than the document’s total on their own', async () => {
    const original = await accepted('31', totalling('100'));

    expect(await refusal(noteOn(original, '34', totalling('100.01')))).toEqual(['lines']);
  });

  it('leave debit notes uncapped', async () => {
    const original = await accepted('31', totalling('100'));

    await expect(issue(noteOn(original, '33', totalling('5000')))).resolves.toBeDefined();
  });
});

describe('a note on a consumer invoice', () => {
  it('of DOP 250,000 or more identifies the buyer as it did', async () => {
    const original = await accepted('32', lineTotalling(250_000));

    expect(await refusal(noteOn(original, '34', totalling('10'), { buyer: undefined }))).toEqual([
      'buyer.rnc',
      'buyer.razonSocial',
    ]);
    await expect(
      issue(
        noteOn(original, '34', totalling('10'), {
          buyer: { foreignId: 'PA-998877', razonSocial: 'John Doe' },
        }),
      ),
    ).resolves.toBeDefined();
  });

  it('under DOP 250,000 may leave the buyer out', async () => {
    const original = await accepted('32');

    await expect(
      issue(noteOn(original, '34', totalling('10'), { buyer: undefined })),
    ).resolves.toBeDefined();
  });
});

describe('a reference to a document issued elsewhere', () => {
  it.each([
    ['a paper NCF', { ncf: 'B0100000123', issuedOn: '2026-01-15' }],
    ['an e-NCF BillingSoft did not issue', { ncf: 'E310000009999', issuedOn: '2026-01-15' }],
  ])('is left to DGII: %s', async (_case, original) => {
    await expect(
      issue(noteOn({ encf: original.ncf, issuedOn: original.issuedOn })),
    ).resolves.toBeDefined();
  });

  it('is left to DGII when another taxpayer issued it, whatever BillingSoft holds', async () => {
    const own = await issue(draftFor(RNC, '31'));
    const note = noteOn(own);

    const issued = await issue({
      ...note,
      reference: { ...note.reference!, issuedOn: '2025-01-01', otherTaxpayerRnc: '101000005' },
    });

    expect(issued.xml).toContain('<RNCOtroContribuyente>101000005</RNCOtroContribuyente>');
  });
});
