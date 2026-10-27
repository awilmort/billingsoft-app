import { describe, expect, it } from 'vitest';
import { fileToBase64 } from './files';

describe('fileToBase64', () => {
  it('encodes every byte value, not just text', async () => {
    const bytes = Uint8Array.from({ length: 256 }, (_, n) => n);

    const encoded = await fileToBase64(new Blob([bytes]));

    expect(Buffer.from(encoded, 'base64')).toEqual(Buffer.from(bytes));
  });

  it('encodes an empty file as an empty string', async () => {
    expect(await fileToBase64(new Blob([]))).toBe('');
  });
});
