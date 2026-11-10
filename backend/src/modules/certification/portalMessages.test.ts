import { describe, expect, it } from 'vitest';
import { meaningOf } from './portalMessages';

describe('meaningOf', () => {
  it.each([
    'Error en estructura XML falta la etiqueta (RazonSocialProveedor) y su valor correspondiente',
    'Error en la estructura del XML: valor no válido',
  ])('knows a malformed file is BillingSoft’s to fix: %s', (message) => {
    expect(meaningOf(message)).toEqual({ kind: 'fixable' });
  });

  it.each([
    ['Error: el representante no corresponde al registrado', 'representative'],
    [
      'El representante RNC/Cédula 40223194610 debe activar su Oficina Virtual (OFV). Para obtener acceso a la OFV, su representante debe ingresar a www.dgii.gov.do sección "Oficina Virtual" y seleccionar la opción "Solicitar Clave"',
      'representative_ofv',
    ],
    ['La firma digital no es válida', 'certificate'],
    ['Certificado digital rechazado: vencido', 'certificate'],
    ['Error: el contribuyente no está al día con sus obligaciones tributarias', 'rnc_status'],
    ['Error desconocido 500 al procesar', 'unknown'],
  ] as const)('says what the Organization can do about “%s”', (message, hint) => {
    expect(meaningOf(message)).toEqual({ kind: 'needs_organization', hint });
  });

  it.each([
    'Archivo de postulación recibido',
    'Postulación firmada por el representante',
    'Certificado verificado correctamente',
  ])('reads a message without an error as information: %s', (message) => {
    expect(meaningOf(message)).toEqual({ kind: 'info' });
  });
});
