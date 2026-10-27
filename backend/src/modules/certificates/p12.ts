import { createPrivateKey, X509Certificate } from 'node:crypto';
import { Worker } from 'node:worker_threads';

/**
 * Reads PKCS#12 (.p12/.pfx) files, which Node's crypto cannot. node-forge does this decoding only,
 * and does it in a worker thread with a time and memory limit (threat T9): a hostile file asking for
 * millions of key-derivation rounds costs the worker's time, not the API's event loop. Everything
 * cryptographic afterwards (key checks, signing, verifying) is Node's own, in the main thread.
 * node-forge is confined to the worker's source below; lint keeps it, and this file, inside the
 * certificate custody module.
 */

/** How long decoding may take before the file is refused: real files take milliseconds. */
export const P12_TIMEOUT_MS = 10_000;
const WORKER_MEMORY_MB = 128;

export type InvalidP12Reason =
  | 'unreadable'
  | 'wrong_password'
  | 'no_private_key'
  | 'several_private_keys'
  | 'no_matching_certificate'
  | 'too_slow';

export class InvalidP12Error extends Error {
  constructor(readonly reason: InvalidP12Reason) {
    super(`Unusable PKCS#12 file: ${reason}`);
    this.name = 'InvalidP12Error';
  }
}

export interface P12Contents {
  /** The private key as PKCS#8 DER. Decrypted key material: zero it (`fill(0)`) once used. */
  privateKeyDer: Buffer;
  /** The certificate of that key. A P12 often carries its issuers' certificates too. */
  certificate: X509Certificate;
}

/** What the worker answers: the DER of every key and certificate in the file, or why not. */
type Decoded = { keys: Uint8Array[]; certificates: Uint8Array[] } | { error: InvalidP12Reason };

/**
 * The worker's whole program (CommonJS, run from a string so it needs no build step of its own;
 * node-forge resolves from the installed dependencies). Not strict when decoding: exports from some
 * tools (Windows' certificate manager) are not strictly DER, and everything extracted is re-checked
 * by Node's crypto anyway. Keys are PKCS#8 (forge decodes RSA ones itself; any other kind is passed
 * on as-is for Node to judge); certificates come back byte for byte as issued, since forge
 * re-encodes a parsed certificate from the original signed TBSCertificate it keeps.
 */
const WORKER_SOURCE = `
const { parentPort, workerData } = require('node:worker_threads');
const forge = require('node-forge');
const { asn1, pki } = forge;
const der = (node) => Uint8Array.from(Buffer.from(asn1.toDer(node).getBytes(), 'binary'));

function decode({ p12, password }) {
  let pfxAsn1;
  try {
    pfxAsn1 = asn1.fromDer(Buffer.from(p12).toString('binary'), false);
  } catch {
    return { error: 'unreadable' };
  }
  let pfx;
  try {
    pfx = forge.pkcs12.pkcs12FromAsn1(pfxAsn1, false, password);
  } catch (err) {
    // Forge's own wording, both for a failed integrity check and an undecryptable key bag.
    return { error: err instanceof Error && /password/i.test(err.message) ? 'wrong_password' : 'unreadable' };
  }
  const bags = (...types) => types.flatMap((type) => pfx.getBags({ bagType: type })[type] ?? []);
  const keys = bags(pki.oids.pkcs8ShroudedKeyBag, pki.oids.keyBag)
    .map((bag) => (bag.key ? der(pki.wrapRsaPrivateKey(pki.privateKeyToAsn1(bag.key))) : bag.asn1 ? der(bag.asn1) : null))
    .filter(Boolean);
  const certificates = bags(pki.oids.certBag)
    .map((bag) => (bag.cert ? der(pki.certificateToAsn1(bag.cert)) : bag.asn1 ? der(bag.asn1) : null))
    .filter(Boolean);
  return { keys, certificates };
}

const result = decode(workerData);
const transfer = 'keys' in result ? [...result.keys, ...result.certificates].map((bytes) => bytes.buffer) : [];
parentPort.postMessage(result, transfer);
`;

/** Decodes the file in a worker thread; refuses it as `too_slow` if the worker overruns its limits. */
function decodeInWorker(p12: Buffer, password: string, timeoutMs: number): Promise<Decoded> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(WORKER_SOURCE, {
      eval: true,
      workerData: { p12: Uint8Array.from(p12), password },
      resourceLimits: { maxOldGenerationSizeMb: WORKER_MEMORY_MB },
    });
    const timer = setTimeout(() => {
      settle(() => resolve({ error: 'too_slow' }));
    }, timeoutMs);
    let settled = false;
    function settle(finish: () => void) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void worker.terminate();
      finish();
    }
    worker.once('message', (decoded: Decoded) => {
      settle(() => resolve(decoded));
    });
    // Out of memory in the worker is a file asking for too much; anything else is a bug.
    worker.once('error', (err: Error & { code?: string }) => {
      settle(() =>
        err.code === 'ERR_WORKER_OUT_OF_MEMORY' ? resolve({ error: 'too_slow' }) : reject(err),
      );
    });
  });
}

/** A buffer of its own (not a view of a shared pool) holding `bytes`, which are then released. */
const own = (bytes: Uint8Array) => Buffer.from(bytes);

/**
 * The one private key in a PKCS#12 file and the certificate it belongs to. Throws
 * `InvalidP12Error` for a file that is not PKCS#12, a wrong password, one that takes too long to
 * decode, or contents that are not exactly one key with its certificate.
 */
export async function readP12(
  p12: Buffer,
  password: string,
  { timeoutMs = P12_TIMEOUT_MS }: { timeoutMs?: number } = {},
): Promise<P12Contents> {
  const decoded = await decodeInWorker(p12, password, timeoutMs);
  if ('error' in decoded) throw new InvalidP12Error(decoded.error);

  const keys = decoded.keys.map(own);
  for (const bytes of decoded.keys) bytes.fill(0);
  if (keys.length === 0) throw new InvalidP12Error('no_private_key');
  if (keys.length > 1) {
    for (const der of keys) der.fill(0);
    throw new InvalidP12Error('several_private_keys');
  }
  const [keyDer] = keys as [Buffer];

  try {
    const privateKey = createPrivateKey({ key: keyDer, format: 'der', type: 'pkcs8' });
    const certificate = decoded.certificates
      .map((der) => new X509Certificate(der))
      .find((candidate) => candidate.checkPrivateKey(privateKey));
    if (!certificate) throw new InvalidP12Error('no_matching_certificate');
    return { privateKeyDer: keyDer, certificate };
  } catch (err) {
    keyDer.fill(0);
    throw err instanceof InvalidP12Error ? err : new InvalidP12Error('unreadable');
  }
}
