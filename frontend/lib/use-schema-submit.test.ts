/** @vitest-environment jsdom */
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { ApiError } from '@/lib/api';
import { useSchemaSubmit } from './use-schema-submit';

const schema = z.object({
  name: z.string().trim().min(1, 'Ingrese el nombre.'),
  nested: z.object({ email: z.email('Ingrese un correo válido.') }),
});

describe('useSchemaSubmit', () => {
  it('names the mistakes on their fields and sends nothing', async () => {
    const action = vi.fn(() => Promise.resolve());
    const { result } = renderHook(() => useSchemaSubmit(schema, action));

    let sent = true;
    await act(async () => {
      sent = await result.current.submit({ name: '  ', nested: { email: 'nope' } });
    });

    expect(sent).toBe(false);
    expect(action).not.toHaveBeenCalled();
    expect(result.current.fieldErrors).toEqual({
      name: 'Ingrese el nombre.',
      'nested.email': 'Ingrese un correo válido.',
    });
  });

  it('hands the action the parsed values, and clears the mistakes once they are fixed', async () => {
    const action = vi.fn(() => Promise.resolve());
    const { result } = renderHook(() => useSchemaSubmit(schema, action));
    await act(async () => {
      await result.current.submit({ name: '', nested: { email: 'a@b.co' } });
    });

    let sent = false;
    await act(async () => {
      sent = await result.current.submit({ name: '  Ana ', nested: { email: 'a@b.co' } });
    });

    expect(sent).toBe(true);
    expect(action).toHaveBeenCalledWith({ name: 'Ana', nested: { email: 'a@b.co' } });
    expect(result.current.fieldErrors).toEqual({});
  });

  it('shows what the API still refuses on the same fields', async () => {
    const refused = new ApiError(400, 'VALIDATION_ERROR', 'Revise.', { name: 'Ya existe.' });
    const { result } = renderHook(() => useSchemaSubmit(schema, () => Promise.reject(refused)));

    await act(async () => {
      await result.current.submit({ name: 'Ana', nested: { email: 'a@b.co' } });
    });

    expect(result.current.error).toBe(refused);
    expect(result.current.fieldErrors).toEqual({ name: 'Ya existe.' });
  });
});

describe('the messages a schema leaves unsaid', () => {
  it('say an empty required field is required, in Spanish', async () => {
    const action = vi.fn(() => Promise.resolve());
    const bare = z.object({ rnc: z.string().min(1), when: z.string() });
    const { result } = renderHook(() => useSchemaSubmit(bare, action));

    await act(async () => {
      await result.current.submit({ rnc: '', when: undefined as unknown as string });
    });

    expect(result.current.fieldErrors).toEqual({
      rnc: 'Este campo es obligatorio.',
      when: 'Este campo es obligatorio.',
    });
  });
});
