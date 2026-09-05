import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import App from './App';

describe('App', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('shows a loading state and then the backend status on success', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          status: 'ok',
          service: 'billingsoft-backend',
          environment: 'test',
          timestamp: '2026-09-05T00:00:00.000Z',
        }),
      }),
    );

    render(<App />);

    expect(screen.getByText(/checking backend status/i)).toBeInTheDocument();
    expect(await screen.findByText(/backend status:/i)).toBeInTheDocument();
    expect(screen.getByText('ok')).toBeInTheDocument();
  });

  it('shows an error state when the backend is unreachable', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Failed to fetch')));

    render(<App />);

    expect(await screen.findByRole('alert')).toHaveTextContent('Failed to fetch');
  });
});
