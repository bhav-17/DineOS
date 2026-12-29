// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import CustomerOrdersPage from '@/app/customer/orders/page';
import { LocaleProvider } from '@/contexts/LocaleContext';

vi.mock('@/hooks/useRestaurantRealtime', () => ({
  useRestaurantRealtime: () => ({ connectionMode: 'polling' }),
}));

function makeClientOrder(num: number, status = 'PLACED') {
  const minute = Math.floor(num / 60);
  const second = num % 60;
  return {
    id: `00000000-0000-4000-8000-${String(num).padStart(12, '0')}`,
    restaurantName: 'Test Restaurant',
    tableNumber: '1',
    tableSessionId: 's1',
    orderNumber: num,
    status,
    totalAmountPaise: 15000,
    paymentStatus: 'PENDING',
    createdAt: `2026-06-01T10:${String(minute).padStart(2, '0')}:${String(second).padStart(2, '0')}.000Z`,
    items: [{ id: `item-${num}`, itemNameSnapshot: `Dish ${num}`, quantity: 1 }],
  };
}

const okJson = (body: unknown) => ({ ok: true, json: async () => body });

function renderPage() {
  return render(
    <LocaleProvider>
      <CustomerOrdersPage />
    </LocaleProvider>
  );
}

describe('customer orders page pagination', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('appends older orders without dropping or duplicating already loaded orders', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        okJson({
          orders: [makeClientOrder(3), makeClientOrder(2)],
          activeSessionId: 's1',
          nextCursor: 'cursor-page-2',
          hasMore: true,
        })
      )
      .mockResolvedValueOnce(
        okJson({
          // Include overlapping order #2 to confirm client-side deduplication.
          orders: [makeClientOrder(2), makeClientOrder(1)],
          activeSessionId: 's1',
          nextCursor: null,
          hasMore: false,
        })
      );
    vi.stubGlobal('fetch', fetchMock);

    renderPage();

    expect(await screen.findByText('Order #3')).toBeTruthy();
    expect(screen.getByText('Order #2')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Load older orders' }));

    expect(await screen.findByText('Order #1')).toBeTruthy();
    expect(screen.getAllByText('Order #2')).toHaveLength(1);
    expect(screen.getByText('Order #3')).toBeTruthy();
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      '/api/customer/orders?cursor=cursor-page-2',
      { cache: 'no-store' }
    );
    expect(screen.queryByRole('button', { name: 'Load older orders' })).toBeNull();
    expect(
      screen.getByText('You have reached the beginning of your order history.')
    ).toBeTruthy();
  });

  it('preserves loaded orders and allows retry when loading older orders fails', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        okJson({
          orders: [makeClientOrder(2)],
          activeSessionId: 's1',
          nextCursor: 'cursor-2',
          hasMore: true,
        })
      )
      .mockResolvedValueOnce({ ok: false, json: async () => ({ error: 'Boom' }) })
      .mockResolvedValueOnce(
        okJson({
          orders: [makeClientOrder(1)],
          activeSessionId: 's1',
          nextCursor: null,
          hasMore: false,
        })
      );
    vi.stubGlobal('fetch', fetchMock);

    renderPage();
    expect(await screen.findByText('Order #2')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Load older orders' }));

    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByText('Order #2')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Order #1')).toBeTruthy();
    expect(screen.getByText('Order #2')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('rebuilds all loaded pages on refresh so expanded history is preserved', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        okJson({
          orders: [makeClientOrder(2, 'PLACED')],
          activeSessionId: 's1',
          nextCursor: 'c-1',
          hasMore: true,
        })
      )
      .mockResolvedValueOnce(
        okJson({
          orders: [makeClientOrder(1, 'SERVED')],
          activeSessionId: 's1',
          nextCursor: null,
          hasMore: false,
        })
      )
      // Refresh replays page 1 then page 2 using fresh cursor c-1-fresh
      .mockResolvedValueOnce(
        okJson({
          orders: [makeClientOrder(2, 'PREPARING')],
          activeSessionId: 's1',
          nextCursor: 'c-1-fresh',
          hasMore: true,
        })
      )
      .mockResolvedValueOnce(
        okJson({
          orders: [makeClientOrder(1, 'SERVED')],
          activeSessionId: 's1',
          nextCursor: null,
          hasMore: false,
        })
      );
    vi.stubGlobal('fetch', fetchMock);

    renderPage();
    expect(await screen.findByText('Order #2')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Load older orders' }));
    expect(await screen.findByText('Order #1')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(4));
    expect(fetchMock).toHaveBeenNthCalledWith(3, '/api/customer/orders', { cache: 'no-store' });
    expect(fetchMock).toHaveBeenNthCalledWith(
      4,
      '/api/customer/orders?cursor=c-1-fresh',
      { cache: 'no-store' }
    );
    expect(screen.getByText('Order #2')).toBeTruthy();
    expect(screen.getByText('Order #1')).toBeTruthy();
    expect(screen.getByText('Preparing')).toBeTruthy();
  });
});
