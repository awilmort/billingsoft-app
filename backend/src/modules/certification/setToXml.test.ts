import { describe, expect, it } from 'vitest';
import { dgiiSchemaText, dgiiXsdErrors } from '../../../test/dgiiXsd';
import { readSchemaTree } from './schemaTree';
import { rowToXml, xmlLeafLines } from './setToXml';

const schema = readSchemaTree(dgiiSchemaText('31'));

/** A type 31 case as DGII's set writes it: only some columns hold a value, the rest say `#e`. */
const CASE: Record<string, string> = {
  CasoPrueba: '131918794E310000000001',
  Version: '1.0',
  TipoeCF: '31',
  ENCF: 'E310000000001',
  FechaVencimientoSecuencia: '31-12-2028',
  IndicadorEnvioDiferido: '#e',
  TipoIngresos: '01',
  TipoPago: '1',
  'FormaPago[1]': '1',
  'MontoPago[1]': '7080.00',
  'FormaPago[2]': '#e',
  'MontoPago[2]': '#e',
  RNCEmisor: '131918794',
  RazonSocialEmisor: 'WILMORT SRL',
  DireccionEmisor: 'Calle 1',
  FechaEmision: '01-04-2020',
  RNCComprador: '131880681',
  RazonSocialComprador: 'COMPRADOR',
  MontoGravadoTotal: '6000.00',
  MontoGravadoI1: '6000.00',
  ITBIS1: '18',
  TotalITBIS: '1080.00',
  TotalITBIS1: '1080.00',
  MontoTotal: '7080.00',
  'NumeroLinea[1]': '1',
  'IndicadorFacturacion[1]': '1',
  'NombreItem[1]': 'Silla',
  'IndicadorBienoServicio[1]': '1',
  'CantidadItem[1]': '1.00',
  'PrecioUnitarioItem[1]': '6000.00',
  'MontoItem[1]': '6000.00',
  FechaHoraFirma: '28-10-2026 20:00:00',
};

const toXml = (overrides: Record<string, string> = {}) =>
  rowToXml(schema, { ...CASE, ...overrides });

describe('rowToXml', () => {
  it('turns a case into a document valid against its type’s official XSD', async () => {
    expect(await dgiiXsdErrors('31', toXml())).toEqual([]);
  });

  it('puts every value where the schema has it, in the schema’s order', () => {
    expect(xmlLeafLines(toXml())).toEqual([
      'ECF/Encabezado/Version=1.0',
      'ECF/Encabezado/IdDoc/TipoeCF=31',
      'ECF/Encabezado/IdDoc/eNCF=E310000000001',
      'ECF/Encabezado/IdDoc/FechaVencimientoSecuencia=31-12-2028',
      'ECF/Encabezado/IdDoc/TipoIngresos=01',
      'ECF/Encabezado/IdDoc/TipoPago=1',
      'ECF/Encabezado/IdDoc/TablaFormasPago/FormaDePago/FormaPago=1',
      'ECF/Encabezado/IdDoc/TablaFormasPago/FormaDePago/MontoPago=7080.00',
      'ECF/Encabezado/Emisor/RNCEmisor=131918794',
      'ECF/Encabezado/Emisor/RazonSocialEmisor=WILMORT SRL',
      'ECF/Encabezado/Emisor/DireccionEmisor=Calle 1',
      'ECF/Encabezado/Emisor/FechaEmision=01-04-2020',
      'ECF/Encabezado/Comprador/RNCComprador=131880681',
      'ECF/Encabezado/Comprador/RazonSocialComprador=COMPRADOR',
      'ECF/Encabezado/Totales/MontoGravadoTotal=6000.00',
      'ECF/Encabezado/Totales/MontoGravadoI1=6000.00',
      'ECF/Encabezado/Totales/ITBIS1=18',
      'ECF/Encabezado/Totales/TotalITBIS=1080.00',
      'ECF/Encabezado/Totales/TotalITBIS1=1080.00',
      'ECF/Encabezado/Totales/MontoTotal=7080.00',
      'ECF/DetallesItems/Item/NumeroLinea=1',
      'ECF/DetallesItems/Item/IndicadorFacturacion=1',
      'ECF/DetallesItems/Item/NombreItem=Silla',
      'ECF/DetallesItems/Item/IndicadorBienoServicio=1',
      'ECF/DetallesItems/Item/CantidadItem=1.00',
      'ECF/DetallesItems/Item/PrecioUnitarioItem=6000.00',
      'ECF/DetallesItems/Item/MontoItem=6000.00',
      'ECF/FechaHoraFirma=28-10-2026 20:00:00',
    ]);
  });

  it('leaves out what the row says is empty (#e), blank cells, and containers left with nothing', () => {
    const xml = toXml({ WebSite: '', 'TelefonoEmisor[1]': '#e', 'FormaPago[2]': '  ' });

    expect(xml).not.toContain('WebSite');
    expect(xml).not.toContain('TablaTelefonoEmisor');
    expect(xml.match(/<FormaDePago>/g)).toHaveLength(1);
    expect(xml).not.toContain('#e');
    expect(xml).not.toContain('CasoPrueba');
  });

  it('writes the lines in order whatever the order of the columns', () => {
    const second = {
      'NumeroLinea[2]': '2',
      'IndicadorFacturacion[2]': '4',
      'NombreItem[2]': 'Mesa',
      'IndicadorBienoServicio[2]': '1',
      'CantidadItem[2]': '1.00',
      'PrecioUnitarioItem[2]': '100.00',
      'MontoItem[2]': '100.00',
    };
    // Line 2's columns come before line 1's in the row.
    const xml = rowToXml(schema, { ...second, ...CASE });

    expect(xmlLeafLines(xml).filter((line) => line.includes('NombreItem'))).toEqual([
      'ECF/DetallesItems/Item/NombreItem=Silla',
      'ECF/DetallesItems/Item/NombreItem=Mesa',
    ]);
  });

  it('matches column names to the schema’s without regard to case', () => {
    // The set writes ENCF for eNCF, and MontosubRecargo for MontoSubRecargo.
    expect(toXml()).toContain('<eNCF>E310000000001</eNCF>');
  });

  it('places a nested repetition by both indices, outermost first', () => {
    const xml = toXml({
      'TipoCodigo[1][1]': 'EAN',
      'CodigoItem[1][1]': '111',
      'TipoCodigo[1][2]': 'INT',
      'CodigoItem[1][2]': '222',
    });

    expect(xmlLeafLines(xml).filter((line) => line.includes('CodigosItem'))).toEqual([
      'ECF/DetallesItems/Item/TablaCodigosItem/CodigosItem/TipoCodigo=EAN',
      'ECF/DetallesItems/Item/TablaCodigosItem/CodigosItem/CodigoItem=111',
      'ECF/DetallesItems/Item/TablaCodigosItem/CodigosItem/TipoCodigo=INT',
      'ECF/DetallesItems/Item/TablaCodigosItem/CodigosItem/CodigoItem=222',
    ]);
  });

  it('tells a line’s number from a discount’s, which the schema both calls NumeroLinea', () => {
    const xml = toXml({ 'NumeroLineaDoR[1]': '1', 'TipoAjuste[1]': 'D' });

    expect(xmlLeafLines(xml)).toEqual(
      expect.arrayContaining([
        'ECF/DetallesItems/Item/NumeroLinea=1',
        'ECF/DescuentosORecargos/DescuentoORecargo/NumeroLinea=1',
        'ECF/DescuentosORecargos/DescuentoORecargo/TipoAjuste=D',
      ]),
    );
  });

  it('escapes what XML reserves', () => {
    const xml = toXml({ 'NombreItem[1]': 'Plan "Pro" & <extras>' });

    expect(xml).toContain('<NombreItem>Plan &quot;Pro&quot; &amp; &lt;extras&gt;</NombreItem>');
  });

  it.each([
    ['a column the schema has no place for', { Inventada: 'x' }, 'Column Inventada has no place'],
    [
      'a repetition column without its index',
      { NombreItem: 'x' },
      'Column NombreItem has no place',
    ],
    [
      'an index on a column that does not repeat',
      { 'RNCEmisor[1]': '1' },
      'Column RNCEmisor[1] has no place',
    ],
    [
      'an index past what the schema allows',
      { 'FormaPago[8]': '1' },
      'Column FormaPago[8]: FormaDePago allows 1 to 7',
    ],
    ['an index of zero', { 'NombreItem[0]': 'x' }, 'Item allows 1 to 1000'],
  ])('refuses %s, instead of dropping what the row says', (_case, overrides, message) => {
    expect(() => toXml(overrides)).toThrow(message);
  });

  it('accepts a column the schema has no place for when it holds nothing', () => {
    expect(() => toXml({ Inventada: '#e' })).not.toThrow();
  });
});

describe('xmlLeafLines', () => {
  it('lists each value with where it is, skipping elements that only hold others', () => {
    expect(xmlLeafLines('<A><B><C>1</C><D/></B><E>2</E></A>')).toEqual([
      'A/B/C=1',
      'A/B/D=',
      'A/E=2',
    ]);
  });
});
