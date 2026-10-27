import type { DgiiEnvironment } from '@billingsoft/shared';
import QRCode, { type QRCode as QrMatrix } from 'qrcode';

/**
 * The timbre of a printed e-CF (implementation plan 6.2): the URL its QR code holds, at which anyone
 * can ask DGII whether the document is valid ("Informe Técnico e-CF" §18.2.3; "Descripción Técnica
 * Servicios DGII", Consulta timbre and Consulta timbre FC). A type 32 under DOP 250,000, which DGII
 * received as its summary (RFCE), is checked at the consumer-invoice host with fewer parameters.
 */

/** What the timbre says, as the signed XML has it. */
export interface TimbreFacts {
  issuerRnc: string;
  buyerRnc?: string;
  encf: string;
  /** `FechaEmision`, `dd-MM-yyyy`. */
  issuedOn: string;
  /** `MontoTotal`, two decimals. */
  total: string;
  /** `FechaHoraFirma`, `dd-MM-yyyy HH:mm:ss`. */
  signedAt: string;
  securityCode: string;
  /** DGII received the document as its summary (RFCE): a type 32 under DOP 250,000. */
  summarized: boolean;
}

/**
 * The characters DGII lists as reserved in a URL, which a security code (taken from a base64
 * signature) must carry as `%XX` ("Descripción Técnica Servicios Emisores Electrónicos").
 */
const RESERVED = /[ !#$&'()*+,/:;=?@[\]"\-.<>]/g;

const hex = (character: string) =>
  `%${character.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`;

/** The security code as the URL carries it. */
export const encodeSecurityCode = (code: string) => code.replace(RESERVED, hex);

/** The URL the QR code of a printed document holds, in `environment`. */
export function timbreUrl(environment: DgiiEnvironment, facts: TimbreFacts): string {
  const securityCode = encodeSecurityCode(facts.securityCode);
  if (facts.summarized) {
    return (
      `https://fc.dgii.gov.do/${environment}/ConsultaTimbreFC?RncEmisor=${facts.issuerRnc}` +
      `&ENCF=${facts.encf}&MontoTotal=${facts.total}&CodigoSeguridad=${securityCode}`
    );
  }
  return (
    `https://ecf.dgii.gov.do/${environment}/ConsultaTimbre?RncEmisor=${facts.issuerRnc}` +
    (facts.buyerRnc ? `&RncComprador=${facts.buyerRnc}` : '') +
    `&ENCF=${facts.encf}&FechaEmision=${facts.issuedOn}&MontoTotal=${facts.total}` +
    // DGII's own examples write the space of the signing time as %20 and keep its colons.
    `&FechaFirma=${facts.signedAt.replace(' ', '%20')}&CodigoSeguridad=${securityCode}`
  );
}

/** DGII's QR version for printed documents. */
export const TIMBRE_QR_VERSION = 8;

/**
 * The QR code of `url`: DGII's version 8 where the URL fits in it, otherwise the smallest version
 * that holds it. An e-CF's URL (some 200 characters, DGII's own example included) never fits
 * version 8, which holds at most 192 bytes; an RFCE's does. Error correction M, as printed codes
 * need.
 */
export function timbreQr(url: string): QrMatrix {
  const smallest = QRCode.create(url, { errorCorrectionLevel: 'M' });
  return smallest.version >= TIMBRE_QR_VERSION
    ? smallest
    : QRCode.create(url, { version: TIMBRE_QR_VERSION, errorCorrectionLevel: 'M' });
}
