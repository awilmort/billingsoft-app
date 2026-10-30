import { describe, expect, it } from 'vitest';
import { templateSheets } from './testSets';

const TEMPLATE_RNC = '000000000';
const RNC = '101000002';
const NOW = new Date('2026-10-28T20:00:00Z');

const cells = (sheets: ReturnType<typeof templateSheets>) =>
  Object.values(sheets).flatMap((rows) => rows.flatMap((row) => Object.entries(row)));

describe('templateSheets', () => {
  it('has DGII’s data set: its e-CFs and the summaries of the small consumer invoices', () => {
    const { ECF, RFCE } = templateSheets('data', RNC, NOW);

    expect(ECF).toHaveLength(25);
    expect(RFCE).toHaveLength(4);
    expect(new Set(ECF!.map((row) => row.TipoeCF))).toEqual(
      new Set(['31', '32', '33', '34', '41', '43', '44', '45', '46', '47']),
    );
  });

  it('has DGII’s approvals set, one approval for each e-CF', () => {
    const sheets = templateSheets('approvals', RNC, NOW);

    expect(Object.keys(sheets)).toEqual(['ACEECF_Generadas']);
    expect(sheets.ACEECF_Generadas).toHaveLength(11);
  });

  it('puts the Organization’s RNC where the data set names the applicant, and nowhere else', () => {
    const { ECF, RFCE } = templateSheets('data', RNC, NOW);

    for (const row of [...ECF!, ...RFCE!]) {
      expect(row.RNCEmisor).toBe(RNC);
      expect(row.CasoPrueba).toBe(`${RNC}${row.ENCF}`);
    }
    expect(ECF!.map((row) => row.ENCF)).toEqual(
      templateSheets('data', TEMPLATE_RNC, NOW).ECF!.map((row) => row.ENCF),
    );
  });

  it('changes nothing but the columns that name the applicant', () => {
    for (const set of ['data', 'approvals'] as const) {
      const template = templateSheets(set, TEMPLATE_RNC, NOW);
      const made = templateSheets(set, RNC, NOW);
      for (const [name, rows] of Object.entries(made)) {
        rows.forEach((row, index) => {
          const differing = Object.keys(row).filter((c) => row[c] !== template[name]![index]![c]);
          expect(
            differing.every((c) => ['RNCEmisor', 'CasoPrueba', 'RNCComprador'].includes(c)),
          ).toBe(true);
        });
      }
    }
  });

  it('puts it where the approvals set names the buyer who approves, dated when they are made', () => {
    const rows = templateSheets('approvals', RNC, NOW).ACEECF_Generadas!;

    for (const row of rows) {
      expect(row.RNCComprador).toBe(RNC);
      expect(row.RNCEmisor).not.toBe(RNC);
      expect(row.FechaHoraAprobacionComercial).toBe('28-10-2026 16:00:00');
    }
  });

  it('keeps DGII’s own counterparty, which is not the applicant', () => {
    const { ECF } = templateSheets('data', RNC, NOW);
    const { ACEECF_Generadas } = templateSheets('approvals', RNC, NOW);

    expect(new Set(ECF!.map((row) => row.RNCComprador).filter(Boolean))).toEqual(
      new Set(['131880681']),
    );
    expect(new Set(ACEECF_Generadas!.map((row) => row.RNCEmisor))).toEqual(new Set(['131880681']));
  });

  it('holds only cells with something to say', () => {
    for (const set of ['data', 'approvals'] as const) {
      for (const [column, value] of cells(templateSheets(set, RNC, NOW))) {
        expect(value.trim(), column).not.toBe('');
        expect(value, column).not.toBe('#e');
      }
    }
  });

  it('gives each Organization its own copy, never changing the templates', () => {
    const first = templateSheets('data', '101000002', NOW);
    templateSheets('data', '101000003', NOW);

    expect(first.ECF![0]!.RNCEmisor).toBe('101000002');
    expect(templateSheets('data', TEMPLATE_RNC, NOW).ECF![0]!.RNCEmisor).toBe(TEMPLATE_RNC);
  });
});
