// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ServiceRecoveryBoard } from '@/components/admin/ServiceRecoveryBoard';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('sends rupees as paise and reuses the same key when a failed save is sent again', async () => {
  const sent: Array<{ headers: Record<string, string>; body: Record<string, unknown> }> = [];
  vi.stubGlobal('fetch', vi.fn(async (_path: string, init: RequestInit) => {
    if (init.method !== 'POST') return Response.json({ records: [], hasMore: false });
    sent.push({ headers: init.headers as Record<string, string>, body: JSON.parse(String(init.body)) });
    if (sent.length === 1) throw new Error('offline');
    return Response.json({ id: 'r1', status: 'ACTIVE', replayed: true });
  }));
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ServiceRecoveryBoard memberId="member-1" />
    </QueryClientProvider>
  );
  expect(screen.getByText('A record does not refund or pay anything.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'New record' }));
  fireEvent.change(screen.getByLabelText('Order number'), { target: { value: '12' } });
  fireEvent.click(screen.getByLabelText(/Link this order/));
  fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Late' } });
  fireEvent.change(screen.getByLabelText('Details'), { target: { value: 'Free tea' } });
  fireEvent.change(screen.getByLabelText(/Value in/), { target: { value: '19.99' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save record' }));
  expect((await screen.findByRole('alert')).textContent).toContain('Connection interrupted');
  fireEvent.click(screen.getByRole('button', { name: 'Save record' }));
  await screen.findByText('Record saved.');

  expect(sent[0].headers['X-Recovery-Member']).toBe('member-1');
  expect(sent[0].body).toEqual({
    orderNumber: 12, linkFeedback: true, category: 'COMPLIMENTARY_ITEM', reason: 'Late', details: 'Free tea',
    valuePaise: 1999, idempotencyKey: expect.stringMatching(/^rec-/),
  });
  expect(sent[1].body).toEqual(sent[0].body);
});
