/** @vitest-environment jsdom */
import { fireEvent, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { TotpCalls } from '@/lib/api';
import { ApiError } from '@/lib/api';
import { renderWithProviders } from '@/test/render';
import { SecurityPage } from './two-factor-settings';

const SETUP = {
  secret: 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP',
  uri: 'otpauth://totp/BillingSoft%3Aana%40example.com?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP',
};

function fakeCalls(overrides: Partial<TotpCalls> = {}): TotpCalls {
  return {
    begin: vi.fn().mockResolvedValue(SETUP),
    confirm: vi.fn().mockResolvedValue(undefined),
    disable: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

const wrongCode = new ApiError(400, 'VALIDATION_ERROR', 'Revise los datos ingresados.', {
  code: 'El código no es correcto. Use el que muestra su aplicación ahora.',
});

describe('two-step verification settings', () => {
  it('shows it is optional and off, offering to turn it on', () => {
    renderWithProviders(
      <SecurityPage enabled={false} calls={fakeCalls()} onChanged={() => Promise.resolve()} />,
    );

    expect(screen.getByRole('heading', { name: 'Seguridad' })).toBeDefined();
    expect(screen.getByText('Desactivada')).toBeDefined();
    expect(screen.getByText(/^Opcional/)).toBeDefined();
    expect(screen.getByRole('button', { name: 'Activar' })).toBeDefined();
  });

  it('turns on by scanning the QR code (or typing the key) and confirming one code', async () => {
    const calls = fakeCalls({
      confirm: vi.fn().mockRejectedValueOnce(wrongCode).mockResolvedValueOnce(undefined),
    });
    const onChanged = vi.fn().mockResolvedValue(undefined);
    renderWithProviders(<SecurityPage enabled={false} calls={calls} onChanged={onChanged} />);

    fireEvent.click(screen.getByRole('button', { name: 'Activar' }));

    const qr = await screen.findByRole('img', {
      name: 'Código QR para su aplicación de autenticación',
    });
    expect(qr.getAttribute('src')).toMatch(/^data:image\/svg\+xml/);
    expect(screen.getByText(SETUP.secret)).toBeDefined();

    const code = screen.getByLabelText('2. Código de 6 dígitos que muestra la aplicación');
    fireEvent.change(code, { target: { value: '000000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar y activar' }));
    expect(
      await screen.findByText('El código no es correcto. Use el que muestra su aplicación ahora.'),
    ).toBeDefined();
    expect(onChanged).not.toHaveBeenCalled();

    fireEvent.change(code, { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar y activar' }));

    expect((await screen.findByRole('status')).textContent).toMatch(/quedó activada/);
    expect(calls.confirm).toHaveBeenLastCalledWith('123456');
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it('can be cancelled before confirming, changing nothing', async () => {
    const onChanged = vi.fn();
    renderWithProviders(<SecurityPage enabled={false} calls={fakeCalls()} onChanged={onChanged} />);

    fireEvent.click(screen.getByRole('button', { name: 'Activar' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cancelar' }));

    expect(screen.getByRole('button', { name: 'Activar' })).toBeDefined();
    expect(onChanged).not.toHaveBeenCalled();
  });

  it('turns off with the current password', async () => {
    const calls = fakeCalls();
    const onChanged = vi.fn().mockResolvedValue(undefined);
    renderWithProviders(<SecurityPage enabled calls={calls} onChanged={onChanged} />);

    expect(screen.getByText('Activada')).toBeDefined();
    fireEvent.change(screen.getByLabelText('Contraseña actual'), {
      target: { value: 'la contraseña' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Desactivar' }));

    expect((await screen.findByRole('status')).textContent).toMatch(/quedó desactivada/);
    expect(calls.disable).toHaveBeenCalledWith('la contraseña');
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it('stays on when the password is wrong', async () => {
    const onChanged = vi.fn();
    renderWithProviders(
      <SecurityPage
        enabled
        calls={fakeCalls({
          disable: vi.fn().mockRejectedValue(
            new ApiError(400, 'VALIDATION_ERROR', 'Revise los datos ingresados.', {
              password: 'La contraseña no es correcta.',
            }),
          ),
        })}
        onChanged={onChanged}
      />,
    );

    fireEvent.change(screen.getByLabelText('Contraseña actual'), {
      target: { value: 'incorrecta' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Desactivar' }));

    expect(await screen.findByText('La contraseña no es correcta.')).toBeDefined();
    expect(onChanged).not.toHaveBeenCalled();
  });

  it('asks for the password itself, without calling the API, when it is empty', async () => {
    const disable = vi.fn();
    renderWithProviders(
      <SecurityPage enabled calls={fakeCalls({ disable })} onChanged={vi.fn()} />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Desactivar' }));

    expect(await screen.findByText('Ingrese su contraseña.')).toBeDefined();
    expect(disable).not.toHaveBeenCalled();
  });
});
