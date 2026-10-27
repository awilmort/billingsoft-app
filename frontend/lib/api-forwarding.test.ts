import { describe, expect, it } from 'vitest';
import {
  apiForwardingRequest,
  CLIENT_IP_HEADER,
  EDGE_SECRET_HEADER,
  loadApiForwardingConfig,
} from './api-forwarding';

const SECRET = 'a-shared-secret-of-at-least-32-characters';
const config = { apiOrigin: 'https://billingsoft-api.onrender.com', edgeSecret: SECRET };

describe('loadApiForwardingConfig', () => {
  it('reads and normalizes the API origin and secret', () => {
    expect(
      loadApiForwardingConfig({
        API_ORIGIN: 'https://billingsoft-api.onrender.com/',
        EDGE_SECRET: SECRET,
      }),
    ).toEqual(config);
  });

  it('refuses to start without them, without echoing a value', () => {
    let message = '';
    try {
      loadApiForwardingConfig({ EDGE_SECRET: 'short-secret-value' });
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toMatch(/API_ORIGIN[\s\S]*EDGE_SECRET/);
    expect(message).not.toContain('short-secret-value');
  });
});

describe('apiForwardingRequest', () => {
  it('keeps the path and query, on the API origin', () => {
    const { url } = apiForwardingRequest(
      new URL('https://app.billingsoft.net/api/documents/42?include=xml'),
      new Headers(),
      config,
    );
    expect(url.href).toBe('https://billingsoft-api.onrender.com/api/documents/42?include=xml');
  });

  it("adds the edge secret and the browser's IP, keeping the browser's own headers", () => {
    const { headers } = apiForwardingRequest(
      new URL('https://app.billingsoft.net/api/auth/login'),
      new Headers({
        origin: 'https://app.billingsoft.net',
        cookie: '__Host-bs_session=abc',
        'x-forwarded-for': '203.0.113.9, 10.0.0.1',
      }),
      config,
    );

    expect(headers.get(EDGE_SECRET_HEADER)).toBe(SECRET);
    expect(headers.get(CLIENT_IP_HEADER)).toBe('203.0.113.9');
    expect(headers.get('origin')).toBe('https://app.billingsoft.net');
    expect(headers.get('cookie')).toBe('__Host-bs_session=abc');
  });

  it('replaces whatever the browser sent in the headers only this app may set', () => {
    const { headers } = apiForwardingRequest(
      new URL('https://app.billingsoft.net/api/me'),
      new Headers({ [EDGE_SECRET_HEADER]: 'forged', [CLIENT_IP_HEADER]: '1.2.3.4' }),
      config,
    );

    expect(headers.get(EDGE_SECRET_HEADER)).toBe(SECRET);
    expect(headers.get(CLIENT_IP_HEADER)).toBeNull();
  });
});
