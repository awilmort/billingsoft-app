/** @vitest-environment jsdom */
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Dialog, DialogContent } from './dialog';

describe('Dialog', () => {
  it('scrolls inside the screen instead of growing past it, whatever it holds', () => {
    render(
      <Dialog open>
        <DialogContent title="Editar" closeLabel="Cerrar" className="max-w-2xl">
          <p>Contenido</p>
        </DialogContent>
      </Dialog>,
    );

    const { className } = screen.getByRole('dialog');
    expect(className).toContain('max-h-[calc(100dvh-2rem)]');
    expect(className).toContain('overflow-y-auto');
    // A size a dialog asks for is added to this, not instead of it.
    expect(className).toContain('max-w-2xl');
  });
});
