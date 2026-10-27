/** @vitest-environment jsdom */
import { fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sentBody, stubApi } from '@/test/api-stub';
import { renderWithProviders } from '@/test/render';
import { ForgotPasswordForm } from './forgot-password-form';
import { LoginForm } from './login-form';
import { SetPasswordForm } from './set-password-form';
import { VerifyEmail } from './verify-email';

const replace = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace }) }));

beforeEach(() => {
  replace.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('LoginForm', () => {
  function fillAndSubmit(email: string, password: string) {
    fireEvent.change(screen.getByLabelText('Correo'), { target: { value: email } });
    fireEvent.change(screen.getByLabelText('Contraseña'), { target: { value: password } });
    fireEvent.click(screen.getByRole('button', { name: 'Iniciar sesión' }));
  }

  it('signs in and goes to the dashboard', async () => {
    const fetchMock = stubApi({ 'POST /api/auth/login': { status: 204 } });
    renderWithProviders(<LoginForm surface="tenant" />);

    fillAndSubmit('ana@example.com', 'una contraseña larga');

    await vi.waitFor(() => expect(replace).toHaveBeenCalledWith('/'));
    expect(sentBody(fetchMock)).toEqual({
      email: 'ana@example.com',
      password: 'una contraseña larga',
    });
  });

  it('returns to the page that asked for the login', async () => {
    stubApi({ 'POST /api/auth/login': { status: 204 } });
    renderWithProviders(<LoginForm surface="tenant" next="/roles?x=1" />);

    fillAndSubmit('ana@example.com', 'una contraseña larga');

    await vi.waitFor(() => expect(replace).toHaveBeenCalledWith('/roles?x=1'));
  });

  it('never returns to another site', async () => {
    stubApi({ 'POST /api/auth/login': { status: 204 } });
    renderWithProviders(<LoginForm surface="tenant" next="//evil.example/phish" />);

    fillAndSubmit('ana@example.com', 'una contraseña larga');

    await vi.waitFor(() => expect(replace).toHaveBeenCalledWith('/'));
  });

  it("shows the API's message and stays on the page when credentials are wrong", async () => {
    stubApi({
      'POST /api/auth/login': {
        status: 401,
        body: { error: { code: 'UNAUTHENTICATED', message: 'Correo o contraseña incorrectos.' } },
      },
    });
    renderWithProviders(<LoginForm surface="tenant" />);

    fillAndSubmit('ana@example.com', 'wrong');

    expect((await screen.findByRole('alert')).textContent).toBe('Correo o contraseña incorrectos.');
    expect(replace).not.toHaveBeenCalled();
  });

  it('shows field errors next to their fields', async () => {
    stubApi({
      'POST /api/auth/login': {
        status: 400,
        body: {
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Revise los datos ingresados.',
            fields: { email: 'Ingrese un correo válido.' },
          },
        },
      },
    });
    renderWithProviders(<LoginForm surface="tenant" />);

    fillAndSubmit('ana', 'x');

    expect(await screen.findByText('Ingrese un correo válido.')).toBeDefined();
    expect(screen.getByLabelText('Correo').getAttribute('aria-invalid')).toBe('true');
  });

  it('falls back to a translated generic message when the API is unreachable', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    renderWithProviders(<LoginForm surface="tenant" />, { locale: 'en' });

    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'a@example.com' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));

    expect((await screen.findByRole('alert')).textContent).toBe(
      'Something went wrong. Please try again.',
    );
  });
});

describe('LoginForm with two-step verification', () => {
  const TOTP_REQUIRED = {
    status: 401,
    body: {
      error: {
        code: 'TOTP_REQUIRED',
        message: 'Ingrese el código de su aplicación de autenticación.',
      },
    },
  };

  function signIn() {
    fireEvent.change(screen.getByLabelText('Correo'), { target: { value: 'ana@example.com' } });
    fireEvent.change(screen.getByLabelText('Contraseña'), { target: { value: 'la contraseña' } });
    fireEvent.click(screen.getByRole('button', { name: 'Iniciar sesión' }));
  }

  it('asks for no code until the account needs one', () => {
    renderWithProviders(<LoginForm surface="tenant" />);

    expect(screen.queryByLabelText('Código de verificación')).toBeNull();
  });

  it('asks for the code once the API says the account needs it, then sends it', async () => {
    let attempts = 0;
    const fetchMock = stubApi({
      'POST /api/auth/login': () => (++attempts === 1 ? TOTP_REQUIRED : { status: 204 }),
    });
    renderWithProviders(<LoginForm surface="tenant" next="/roles" />);

    signIn();
    const code = await screen.findByLabelText('Código de verificación');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(replace).not.toHaveBeenCalled();

    fireEvent.change(code, { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Iniciar sesión' }));

    await vi.waitFor(() => expect(replace).toHaveBeenCalledWith('/roles'));
    expect(sentBody(fetchMock, 0)).toEqual({ email: 'ana@example.com', password: 'la contraseña' });
    expect(sentBody(fetchMock, 1)).toEqual({
      email: 'ana@example.com',
      password: 'la contraseña',
      totpCode: '123456',
    });
  });

  it('clears a refused code, since each code works once', async () => {
    let attempts = 0;
    stubApi({
      'POST /api/auth/login': () =>
        ++attempts === 1
          ? TOTP_REQUIRED
          : {
              status: 401,
              body: {
                error: {
                  code: 'UNAUTHENTICATED',
                  message: 'El código de verificación no es correcto.',
                },
              },
            },
    });
    renderWithProviders(<LoginForm surface="tenant" />);

    signIn();
    fireEvent.change(await screen.findByLabelText('Código de verificación'), {
      target: { value: '000000' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Iniciar sesión' }));

    expect((await screen.findByRole('alert')).textContent).toBe(
      'El código de verificación no es correcto.',
    );
    expect((screen.getByLabelText('Código de verificación') as HTMLInputElement).value).toBe('');
  });

  it("signs operators in through the console's API, with no password-reset link", async () => {
    const fetchMock = stubApi({ 'POST /api/platform/auth/login': { status: 204 } });
    renderWithProviders(<LoginForm surface="platform" />);

    expect(screen.queryByRole('link', { name: '¿Olvidó su contraseña?' })).toBeNull();
    signIn();

    await vi.waitFor(() => expect(replace).toHaveBeenCalledWith('/'));
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/platform/auth/login');
  });
});

describe('ForgotPasswordForm', () => {
  it('confirms with the same wording whatever the address', async () => {
    const fetchMock = stubApi({ 'POST /api/auth/password-reset': { status: 204 } });
    renderWithProviders(<ForgotPasswordForm />);

    fireEvent.change(screen.getByLabelText('Correo'), { target: { value: 'ana@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar enlace' }));

    expect((await screen.findByRole('status')).textContent).toMatch(/Si existe una cuenta/);
    expect(sentBody(fetchMock)).toEqual({ email: 'ana@example.com' });
  });
});

describe('SetPasswordForm', () => {
  function choosePassword() {
    fireEvent.change(screen.getByLabelText('Nueva contraseña'), {
      target: { value: 'una contraseña nueva y larga' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar contraseña' }));
  }

  it("resets the password with the link's token", async () => {
    const fetchMock = stubApi({ 'POST /api/auth/password-reset/confirm': { status: 204 } });
    renderWithProviders(<SetPasswordForm token="tok_123" purpose="reset" />);

    choosePassword();

    expect((await screen.findByRole('status')).textContent).toMatch(/fue cambiada/);
    expect(sentBody(fetchMock)).toEqual({
      token: 'tok_123',
      newPassword: 'una contraseña nueva y larga',
    });
  });

  it("sets a provisioned user's first password from their invitation", async () => {
    const fetchMock = stubApi({ 'POST /api/auth/account-setup/confirm': { status: 204 } });
    renderWithProviders(<SetPasswordForm token="tok_789" purpose="setup" />);

    choosePassword();

    expect((await screen.findByRole('status')).textContent).toMatch(/Su cuenta está lista/);
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/auth/account-setup/confirm');
    expect(screen.getByRole('link', { name: 'Iniciar sesión' }).getAttribute('href')).toBe(
      '/login',
    );
  });

  it('shows the password policy as a hint', () => {
    renderWithProviders(<SetPasswordForm token="t" purpose="setup" />);

    expect(screen.getByText('Al menos 12 caracteres.')).toBeDefined();
  });
});

describe('VerifyEmail', () => {
  it('confirms the token once, on opening', async () => {
    const fetchMock = stubApi({ 'POST /api/auth/email-verification/confirm': { status: 204 } });
    renderWithProviders(<VerifyEmail token="tok_456" />);

    expect((await screen.findByRole('status')).textContent).toMatch(/quedó verificado/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sentBody(fetchMock)).toEqual({ token: 'tok_456' });
  });

  it('explains an expired or used link', async () => {
    stubApi({
      'POST /api/auth/email-verification/confirm': {
        status: 400,
        body: {
          error: { code: 'VALIDATION_ERROR', message: 'El enlace no es válido o ya venció.' },
        },
      },
    });
    renderWithProviders(<VerifyEmail token="old" />);

    expect((await screen.findByRole('alert')).textContent).toBe(
      'El enlace no es válido o ya venció.',
    );
  });
});
