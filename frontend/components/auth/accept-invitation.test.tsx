/** @vitest-environment jsdom */
import { fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { meBody } from '@/test/fixtures';
import { requestsMade, sentBody, stubApi, UNAUTHENTICATED } from '@/test/api-stub';
import { renderWithProviders } from '@/test/render';
import { AcceptInvitation } from './accept-invitation';

afterEach(() => {
  vi.unstubAllGlobals();
});

const preview = (needsPassword: boolean, email = 'luis@example.com') => ({
  status: 200,
  body: { organizationName: 'Hotel Ejemplo SRL', email, needsPassword },
});
const INVITATION = '/api/auth/invitation?token=abc';
const ACCEPT = 'POST /api/auth/invitation/accept';

describe('AcceptInvitation', () => {
  it('says which organization invited them, and asks a new person to choose a password', async () => {
    const fetchMock = stubApi({
      [INVITATION]: preview(true),
      '/api/me': UNAUTHENTICATED,
      [ACCEPT]: { status: 204 },
    });
    renderWithProviders(<AcceptInvitation token="abc" />);

    expect(
      await screen.findByText(/luis@example.com fue invitado a unirse a Hotel Ejemplo SRL/),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Crear mi cuenta y aceptar' }));
    expect(await screen.findByText(/al menos 12 caracteres/)).toBeTruthy(); // and no request for it
    expect(requestsMade(fetchMock)).not.toContain(ACCEPT);

    fireEvent.change(screen.getByLabelText('Contraseña'), {
      target: { value: 'una contraseña bien larga' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Crear mi cuenta y aceptar' }));

    expect((await screen.findByRole('status')).textContent).toMatch(/su cuenta está creada/);
    expect(sentBody(fetchMock, requestsMade(fetchMock).indexOf(ACCEPT))).toEqual({
      token: 'abc',
      newPassword: 'una contraseña bien larga',
    });
  });

  it('does not attach an existing account on the link alone: it asks them to sign in', async () => {
    const fetchMock = stubApi({ [INVITATION]: preview(false), '/api/me': UNAUTHENTICATED });
    renderWithProviders(<AcceptInvitation token="abc" />);

    expect(await screen.findByText(/Ya tiene una cuenta con este correo/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Iniciar sesión para aceptar' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Aceptar la invitación' })).toBeNull();
    expect(requestsMade(fetchMock)).not.toContain(ACCEPT);
  });

  it('lets the signed-in account the invitation names accept it', async () => {
    const me = meBody({});
    const fetchMock = stubApi({
      [INVITATION]: preview(false, me.user.email),
      '/api/me': { status: 200, body: me },
      [ACCEPT]: { status: 204 },
    });
    renderWithProviders(<AcceptInvitation token="abc" />);

    fireEvent.click(await screen.findByRole('button', { name: 'Aceptar la invitación' }));

    expect((await screen.findByRole('status')).textContent).toMatch(
      /ya pertenece a la organización/,
    );
    expect(sentBody(fetchMock, requestsMade(fetchMock).indexOf(ACCEPT))).toEqual({ token: 'abc' });
  });

  it('refuses another signed-in account’s attempt before asking the API', async () => {
    stubApi({
      [INVITATION]: preview(false, 'luis@example.com'),
      '/api/me': { status: 200, body: meBody({}) },
    });
    renderWithProviders(<AcceptInvitation token="abc" />);

    expect((await screen.findByRole('alert')).textContent).toMatch(
      /Cierre sesión e inicie con luis@example.com/,
    );
    expect(screen.queryByRole('button', { name: 'Aceptar la invitación' })).toBeNull();
  });

  it('says so when the invitation is not valid any more', async () => {
    stubApi({
      [INVITATION]: {
        status: 400,
        body: {
          error: { code: 'VALIDATION_ERROR', message: 'La invitación no es válida o ya venció.' },
        },
      },
      '/api/me': UNAUTHENTICATED,
    });
    renderWithProviders(<AcceptInvitation token="abc" />);

    expect(await screen.findByText(/no es válida o ya venció/)).toBeTruthy();
  });
});
