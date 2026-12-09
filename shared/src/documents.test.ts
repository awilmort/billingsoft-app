import { describe, expect, it } from 'vitest';
import { ECF_TYPES } from './dgii';
import {
  documentFiltersSchema,
  INVOICE_TYPES,
  isModifiable,
  issueInvoiceRequestSchema,
  linesWithTip,
  issueNoteRequestSchema,
  NOTE_MODIFICATIONS,
  NOTE_TYPES,
} from './documents';
import { ECF_TYPE_RULES } from './ecfTypes';

const line = {
  name: 'Suscripción mensual',
  kind: 'service',
  quantity: '1',
  unitPrice: '2500',
  tax: 'itbis18',
};

const valid = {
  type: '31',
  customerId: '0123456789abcdef01234567',
  incomeType: '01',
  payment: { type: 'credit', dueOn: '2026-11-30' },
  lines: [line],
};

/** The paths of what `schema` refuses in `input`. */
const refusedPaths = (
  schema: typeof issueInvoiceRequestSchema | typeof issueNoteRequestSchema,
  input: unknown,
) => schema.safeParse(input).error?.issues.map((issue) => issue.path.join('.'));

describe('the types the dashboard issues', () => {
  it('issues every type but the notes as a new document, and the notes on a document', () => {
    const notes = ECF_TYPES.filter(
      (type) => ECF_TYPE_RULES[type].reference.presence === 'required',
    );
    expect(NOTE_TYPES).toEqual(notes);
    expect(INVOICE_TYPES).toEqual(ECF_TYPES.filter((type) => !notes.includes(type)));
  });

  it('states only the reasons both notes admit', () => {
    for (const type of NOTE_TYPES) {
      expect(ECF_TYPE_RULES[type].reference.modifications).toEqual(
        expect.arrayContaining([...NOTE_MODIFICATIONS]),
      );
    }
  });

  it('modifies only documents that reached DGII and took effect', () => {
    expect(isModifiable('accepted')).toBe(true);
    expect(isModifiable('in_process')).toBe(true);
    expect(isModifiable('signed')).toBe(false);
    expect(isModifiable('rejected')).toBe(false);
    expect(isModifiable('annulled')).toBe(false);
  });
});

describe('issueInvoiceRequestSchema', () => {
  it('accepts an invoice the engine can issue', () => {
    expect(issueInvoiceRequestSchema.parse(valid)).toEqual(valid);
  });

  it('reads a line’s blank withholding as none, and keeps what it states', () => {
    const parsed = issueInvoiceRequestSchema.parse({
      ...valid,
      lines: [
        { ...line, withholding: { itbis: '', isr: ' ' } },
        { ...line, withholding: { itbis: '450.00', isr: '' } },
      ],
    });
    expect(parsed.lines.map((l) => l.withholding)).toEqual([undefined, { itbis: '450.00' }]);
  });

  it.each([
    ['a note’s type', { type: '34' }, 'type'],
    ['no lines', { lines: [] }, 'lines'],
    ['credit without a due date', { payment: { type: 'credit' } }, 'payment.dueOn'],
    ['a zero quantity', { lines: [{ ...line, quantity: '0.00' }] }, 'lines.0.quantity'],
    [
      'a price with 5 decimals',
      { lines: [{ ...line, unitPrice: '1.23456' }] },
      'lines.0.unitPrice',
    ],
    ['a negative price', { lines: [{ ...line, unitPrice: '-1' }] }, 'lines.0.unitPrice'],
    [
      'a name DGII cannot take (over 80)',
      { lines: [{ ...line, name: 'x'.repeat(81) }] },
      'lines.0.name',
    ],
    [
      'a withheld amount with 3 decimals',
      { lines: [{ ...line, withholding: { itbis: '1.005' } }] },
      'lines.0.withholding.itbis',
    ],
    ['a credit-fiscal invoice without a customer', { customerId: '' }, 'customerId'],
    ['no income type where the type requires it', { incomeType: undefined }, 'incomeType'],
  ])('refuses %s', (_case, change, path) => {
    expect(refusedPaths(issueInvoiceRequestSchema, { ...valid, ...change })).toEqual([path]);
  });

  describe('by the rules of its type', () => {
    const minorExpense = {
      type: '43',
      payment: { type: 'cash' },
      lines: [{ ...line, tax: 'exempt' }],
    };
    const paymentAbroad = {
      type: '47',
      payment: { type: 'cash' },
      lines: [{ ...line, tax: 'exempt', withholding: { isr: '675.00' } }],
    };
    const purchase = {
      type: '41',
      customerId: valid.customerId,
      payment: { type: 'cash' },
      lines: [{ ...line, withholding: { itbis: '450.00', isr: '250.00' } }],
    };

    it('accepts a minor expense without a customer, and a payment abroad with or without one', () => {
      expect(issueInvoiceRequestSchema.safeParse(minorExpense).success).toBe(true);
      expect(issueInvoiceRequestSchema.safeParse(paymentAbroad).success).toBe(true);
      expect(
        issueInvoiceRequestSchema.safeParse({ ...paymentAbroad, customerId: valid.customerId })
          .success,
      ).toBe(true);
      expect(issueInvoiceRequestSchema.safeParse(purchase).success).toBe(true);
    });

    it.each([
      [
        'a customer on a minor expense',
        { ...minorExpense, customerId: valid.customerId },
        ['customerId'],
      ],
      ['an income type on a minor expense', { ...minorExpense, incomeType: '01' }, ['incomeType']],
      [
        'credit on a minor expense',
        { ...minorExpense, payment: { type: 'credit', dueOn: '2026-11-30' } },
        ['payment.type'],
      ],
      ['a taxed line on a minor expense', { ...minorExpense, lines: [line] }, ['lines.0.tax']],
      [
        'a good on a payment abroad',
        {
          ...paymentAbroad,
          lines: [{ ...paymentAbroad.lines[0], kind: 'good' }],
        },
        ['lines.0.kind'],
      ],
      [
        'a payment abroad withholding no income tax',
        {
          ...paymentAbroad,
          lines: [{ ...paymentAbroad.lines[0], withholding: undefined }],
        },
        ['lines.0.withholding'],
      ],
      [
        'withheld ITBIS on a payment abroad',
        {
          ...paymentAbroad,
          lines: [{ ...paymentAbroad.lines[0], withholding: { itbis: '0', isr: '675.00' } }],
        },
        ['lines.0.withholding.itbis'],
      ],
      [
        'a purchase withholding nothing',
        {
          ...purchase,
          lines: [{ ...line, withholding: { itbis: '', isr: '' } }],
        },
        ['lines.0.withholding'],
      ],
      [
        'withholding on a consumer invoice',
        {
          ...valid,
          type: '32',
          lines: [{ ...line, withholding: { itbis: '450.00' } }],
        },
        ['lines.0.withholding'],
      ],
      [
        'an exempt line withholding ITBIS',
        {
          ...valid,
          lines: [{ ...line, tax: 'exempt', withholding: { itbis: '1.00' } }],
        },
        ['lines.0.withholding.itbis'],
      ],
      [
        'a line taxed at 18% on an export',
        {
          ...valid,
          type: '46',
        },
        ['lines.0.tax'],
      ],
    ])('refuses %s', (_case, input, paths) => {
      expect(refusedPaths(issueInvoiceRequestSchema, input)).toEqual(paths);
    });

    it('accepts an exempt line stating its withheld ITBIS as 0', () => {
      const input = { ...valid, lines: [{ ...line, tax: 'exempt', withholding: { itbis: '0' } }] };
      expect(issueInvoiceRequestSchema.safeParse(input).success).toBe(true);
    });
  });
});

describe('issueNoteRequestSchema', () => {
  const note = {
    type: '34',
    modification: 'correctsAmounts',
    reason: ' Descuento por pronto pago ',
    incomeType: '01',
    payment: { type: 'cash' },
    lines: [line],
  };

  it('accepts a credit or debit note, trimming its reason', () => {
    expect(issueNoteRequestSchema.parse(note)).toEqual({
      ...note,
      reason: 'Descuento por pronto pago',
    });
    expect(issueNoteRequestSchema.safeParse({ ...note, type: '33', reason: '' }).success).toBe(
      true,
    );
  });

  it.each([
    ['an invoice type', { type: '31' }, 'type'],
    ['replacing a contingency document', { modification: 'replacesContingency' }, 'modification'],
    ['a reason over 90 characters', { reason: 'x'.repeat(91) }, 'reason'],
    ['no income type, which notes require', { incomeType: undefined }, 'incomeType'],
  ])('refuses %s', (_case, change, path) => {
    expect(refusedPaths(issueNoteRequestSchema, { ...note, ...change })).toEqual([path]);
  });

  it('admits withholding, as the notes do', () => {
    const input = { ...note, lines: [{ ...line, withholding: { itbis: '450.00' } }] };
    expect(issueNoteRequestSchema.safeParse(input).success).toBe(true);
  });
});

describe('documentFiltersSchema', () => {
  it('takes every filter, and nothing as every document', () => {
    expect(documentFiltersSchema.parse({})).toEqual({});
    const filters = {
      type: '34',
      status: 'accepted',
      customerId: '0123456789abcdef01234567',
      from: '2026-10-01',
      to: '2026-10-31',
      q: 'E34',
    };
    expect(documentFiltersSchema.parse(filters)).toEqual(filters);
    expect(documentFiltersSchema.parse({ q: '  ' })).toEqual({});
  });

  it.each([
    ['an unknown type', { type: '30' }, 'type'],
    ['an unknown status', { status: 'lost' }, 'status'],
    ['a malformed customer', { customerId: 'x' }, 'customerId'],
    ['a malformed date', { from: '2026-13-01' }, 'from'],
    ['an end before the start', { from: '2026-10-31', to: '2026-10-01' }, 'to'],
    ['a search longer than an e-NCF', { q: 'E3100000000011' }, 'q'],
  ])('refuses %s', (_case, input, path) => {
    const result = documentFiltersSchema.safeParse(input);
    expect(result.error?.issues.map((issue) => issue.path.join('.'))).toEqual([path]);
  });
});

describe('the legal tip, prices with ITBIS, and discounts and surcharges', () => {
  const sale = { ...valid, type: '32', customerId: undefined, payment: { type: 'cash' } };
  const discount = {
    kind: 'discount',
    description: 'Cortesía',
    tax: 'itbis18',
    mode: 'percent',
    value: '10',
  };

  describe('linesWithTip', () => {
    it('gives each line the document’s answer, unless the line has its own', () => {
      const lines: { legalTip?: boolean }[] = [{}, { legalTip: false }, { legalTip: true }];

      expect(linesWithTip({ legalTip: true, lines }).map((l) => l.legalTip)).toEqual([
        true,
        false,
        true,
      ]);
      expect(linesWithTip({ lines }).map((l) => l.legalTip)).toEqual([false, false, true]);
    });
  });

  it.each([
    ['the tip on the document', { legalTip: true }],
    ['the tip on a line', { lines: [{ ...line, legalTip: true }] }],
    ['prices with ITBIS', { pricesIncludeTax: true }],
    ['a discount and a surcharge', { adjustments: [discount, { ...discount, kind: 'surcharge' }] }],
    ['a fixed amount', { adjustments: [{ ...discount, mode: 'amount', value: '50.5' }] }],
    ['the tip with prices with ITBIS', { legalTip: true, pricesIncludeTax: true }],
  ])('accepts %s', (_case, changes) => {
    expect(issueInvoiceRequestSchema.safeParse({ ...sale, ...changes }).success).toBe(true);
  });

  it.each([
    ['the tip on a type 41', { type: '41', legalTip: true }, 'legalTip'],
    [
      'the tip on a line of a type 46',
      { type: '46', lines: [{ ...line, tax: 'itbis0', legalTip: true }] },
      'lines.0.legalTip',
    ],
    ['the tip on a free document', { legalTip: true, payment: { type: 'free' } }, 'payment.type'],
    [
      'the tip on a line taxed at 16% with prices with ITBIS',
      { pricesIncludeTax: true, lines: [{ ...line, tax: 'itbis16', legalTip: true }] },
      'lines.0.legalTip',
    ],
    ['prices with ITBIS on a type 44', { type: '44', pricesIncludeTax: true }, 'pricesIncludeTax'],
    ['discounts on a type 47', { type: '47', adjustments: [discount] }, 'adjustments'],
    [
      'a discount on a tax no line has',
      { adjustments: [{ ...discount, tax: 'exempt' }] },
      'adjustments.0.tax',
    ],
    [
      'a discount over 100%',
      { adjustments: [{ ...discount, value: '100.5' }] },
      'adjustments.0.value',
    ],
    [
      'a fixed amount with lines of several taxes',
      {
        lines: [line, { ...line, tax: 'exempt' }],
        adjustments: [{ ...discount, mode: 'amount' }],
      },
      'adjustments.0.mode',
    ],
    [
      'the tip with a discount and lines of several taxes',
      { legalTip: true, lines: [line, { ...line, tax: 'exempt' }], adjustments: [discount] },
      'adjustments',
    ],
    ['a zero value', { adjustments: [{ ...discount, value: '0' }] }, 'adjustments.0.value'],
    [
      'a description over 45 characters',
      { adjustments: [{ ...discount, description: 'x'.repeat(46) }] },
      'adjustments.0.description',
    ],
  ])('refuses %s', (_case, changes, path) => {
    expect(refusedPaths(issueInvoiceRequestSchema, { ...sale, ...changes })).toContain(path);
  });

  it('applies the same rules to a note', () => {
    const note = {
      type: '34',
      modification: 'void',
      incomeType: '01',
      payment: { type: 'cash' },
      lines: [line],
    };

    expect(issueNoteRequestSchema.safeParse({ ...note, legalTip: true }).success).toBe(true);
    expect(
      refusedPaths(issueNoteRequestSchema, { ...note, legalTip: true, payment: { type: 'free' } }),
    ).toContain('payment.type');
  });
});

describe('a line’s own discount and surcharge', () => {
  const sale = { ...valid, type: '32', customerId: undefined, payment: { type: 'cash' } };
  const withLine = (changes: Record<string, unknown>) => ({
    ...sale,
    lines: [{ ...line, ...changes }],
  });

  it('accepts a percentage or an amount, for the discount and for the surcharge', () => {
    const parsed = issueInvoiceRequestSchema.parse(
      withLine({
        discount: { mode: 'percent', value: '10' },
        surcharge: { mode: 'amount', value: '25.5' },
      }),
    );

    expect(parsed.lines[0]).toMatchObject({
      discount: { mode: 'percent', value: '10' },
      surcharge: { mode: 'amount', value: '25.5' },
    });
  });

  it('reads a blank value, as a form leaves it, as none', () => {
    const parsed = issueInvoiceRequestSchema.parse(
      withLine({
        discount: { mode: 'percent', value: '' },
        surcharge: { mode: 'amount', value: ' ' },
      }),
    );

    expect(parsed.lines[0]!.discount).toBeUndefined();
    expect(parsed.lines[0]!.surcharge).toBeUndefined();
  });

  it.each([
    ['a value left out', { discount: { mode: 'percent' } }, 'lines.0.discount.value'],
    ['a value of zero', { discount: { mode: 'amount', value: '0' } }, 'lines.0.discount.value'],
    [
      'three decimals',
      { surcharge: { mode: 'amount', value: '1.005' } },
      'lines.0.surcharge.value',
    ],
    ['an unknown mode', { discount: { mode: 'fixed', value: '5' } }, 'lines.0.discount.mode'],
    [
      'a discount over 100%',
      { discount: { mode: 'percent', value: '100.5' } },
      'lines.0.discount.value',
    ],
    [
      'a surcharge over 999.99%',
      { surcharge: { mode: 'percent', value: '1000' } },
      'lines.0.surcharge.value',
    ],
  ])('refuses %s', (_case, changes, path) => {
    expect(refusedPaths(issueInvoiceRequestSchema, withLine(changes))).toContain(path);
  });

  it('admits a surcharge of up to 999.99%, and a discount of 100%', () => {
    expect(
      issueInvoiceRequestSchema.safeParse(
        withLine({
          discount: { mode: 'percent', value: '100' },
          surcharge: { mode: 'percent', value: '999.99' },
        }),
      ).success,
    ).toBe(true);
  });

  it('refuses it on a type whose format has no discounts', () => {
    expect(
      refusedPaths(issueInvoiceRequestSchema, {
        ...sale,
        type: '47',
        lines: [{ ...line, tax: 'exempt', discount: { mode: 'percent', value: '10' } }],
      }),
    ).toContain('lines.0.discount');
  });

  it('applies to a note, which carries the discount of the line it credits', () => {
    const note = {
      type: '34',
      modification: 'correctsAmounts',
      incomeType: '01',
      payment: { type: 'cash' },
      lines: [{ ...line, discount: { mode: 'percent', value: '10' } }],
    };

    expect(issueNoteRequestSchema.safeParse(note).success).toBe(true);
  });
});
