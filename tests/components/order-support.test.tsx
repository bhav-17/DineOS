// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OrderSupportCard } from '@/components/customer/OrderSupportCard';
import { SupportRequestsBoard } from '@/components/staff/SupportRequestsBoard';
import { LocaleProvider } from '@/contexts/LocaleContext';

const toast = vi.hoisted(() => vi.fn());
vi.mock('@/components/ui/Toast', () => ({ useToast: () => ({ toast }) }));
vi.mock('@/hooks/useRestaurantRealtime', () => ({ useRestaurantRealtime: () => ({ connectionMode: 'POLLING' }) }));

const reply = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body });

/** Answers GET with `workspace` and each write with the next entry of `writes`. */
function stubFetch(workspace: unknown, writes: Array<ReturnType<typeof reply> | Error>) {
  const sent: Array<Record<string, unknown>> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init?: RequestInit) => {
      if (!init?.method) return reply(workspace);
      sent.push(JSON.parse(String(init.body)));
      const next = writes.shift();
      if (next instanceof Error) throw next;
      return next;
    })
  );
  return sent;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('customer report form', () => {
  it('reuses the key when the same report is sent again after a network error, but not for a new report', async () => {
    const sent = stubFetch({ requests: [], reportableCategories: ['DELAY', 'OTHER'] }, [
      new Error('offline'),
      reply({}, 500),
      reply({}, 201),
    ]);
    render(
      <LocaleProvider>
        <OrderSupportCard orderId="o1" orderStatus="PREPARING" />
      </LocaleProvider>
    );
    const box = (await screen.findByLabelText('Describe the problem')) as HTMLTextAreaElement;
    const send = async (expected: number) => {
      await waitFor(() => expect((screen.getByRole('button', { name: 'Send report' }) as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(screen.getByRole('button', { name: 'Send report' }));
      await waitFor(() => expect(sent).toHaveLength(expected));
    };

    fireEvent.change(box, { target: { value: 'Still waiting' } });
    await send(1);
    await send(2);
    fireEvent.change(box, { target: { value: 'Waiting an hour' } });
    await send(3);

    expect(sent[0]).toMatchObject({ category: 'DELAY', description: 'Still waiting' });
    expect(sent[1].idempotencyKey).toBe(sent[0].idempotencyKey);
    expect(sent[2].idempotencyKey).not.toBe(sent[0].idempotencyKey);
    // Cleared only after success.
    await waitFor(() => expect(box.value).toBe(''));
  });
});

describe('staff board', () => {
  const request = {
    id: 'r1', category: 'DELAY', description: 'Still waiting', status: 'OPEN', version: 4,
    createdAt: '2026-01-01T10:00:00.000Z', resolvedAt: null, assignedTo: null, assignedToName: null,
    order: { orderNumber: 7, status: 'PREPARING', paymentStatus: 'PENDING', tableNumber: 'T1' }, events: [],
  };

  it('sends the version it showed and keeps the typed message when the update is refused', async () => {
    const sent = stubFetch(
      { requests: [request], currentUserId: 'me', canAssignOthers: false, assignableStaff: [] },
      [reply({ error: 'This request has changed.' }, 409)]
    );
    render(<SupportRequestsBoard />);
    const box = (await screen.findByLabelText('Message')) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: 'On its way' } });
    fireEvent.click(screen.getByRole('button', { name: 'Reply to customer' }));

    await waitFor(() => expect(toast).toHaveBeenCalledWith({ title: 'This request has changed.', kind: 'error' }));
    expect(sent).toEqual([{ action: 'RESPOND', message: 'On its way', expectedVersion: 4 }]);
    expect(box.value).toBe('On its way');
  });
});
