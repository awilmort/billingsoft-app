import type { Response } from 'express';

/**
 * Marks the response as a fiscal file (XML, PDF, an export): only for whoever asked, never kept by
 * a cache on the way.
 */
export function setFiscalFileHeaders(res: Response, type: string, disposition: string): void {
  res.set({ 'Content-Disposition': disposition, 'Cache-Control': 'private, no-store' });
  res.type(type);
}

/** Answers a fiscal document's file (XML, PDF) whole. */
export function sendFiscalFile(
  res: Response,
  type: string,
  disposition: string,
  body: string | Buffer,
): void {
  setFiscalFileHeaders(res, type, disposition);
  res.send(body);
}
