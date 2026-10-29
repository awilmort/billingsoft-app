/** @vitest-environment jsdom */
import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { renderWithProviders } from '@/test/render';
import { DocumentStatusBadge } from './document-status-badge';

describe('DocumentStatusBadge', () => {
  it('spins while DGII is still validating the document', () => {
    renderWithProviders(<DocumentStatusBadge status="in_process" />);

    expect(screen.getByText('En proceso').querySelector('.animate-spin')).not.toBeNull();
  });

  it('does not spin once DGII has answered', () => {
    renderWithProviders(<DocumentStatusBadge status="accepted" />);

    expect(screen.getByText('Aceptado').querySelector('.animate-spin')).toBeNull();
  });
});
