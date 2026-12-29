// @vitest-environment jsdom
import React, { useEffect } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import CustomerCartPage from '@/app/customer/cart/page';
import { CartProvider, useCart, writeStoredCart } from '@/contexts/CartContext';
import { LocaleProvider } from '@/contexts/LocaleContext';
import { ToastProvider } from '@/components/ui/Toast';
import { buildCartScopeKey } from '@/lib/cart-revalidation';

const pushMock = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: pushMock }),
}));

const SCOPE = buildCartScopeKey({ restaurantId: 'r1', tableId: 't1', sessionId: 's1', userId: 'u1' })!;

function ScopeBootstrapper({ scope }: { scope: string | null }) {
  const { setSessionScope } = useCart();
  useEffect(() => {
    setSessionScope(scope);
  }, [scope, setSessionScope]);
  return null;
}

const CONTEXT_BODY = {
  user: { id: 'u1', email: null, phone: null, fullName: null },
  dining: {
    restaurant: {
      id: 'r1',
      slug: 'spice',
      name: 'Spice House',
      address: 'Mumbai',
      phone: '9999999999',
      currency: 'INR',
      isOpen: true,
      taxConfig: { taxRatePercent: 5, serviceChargePercent: 0 },
      paymentConfig: { allowCash: true, allowOnline: false },
      orderingPreferences: { allowGuestOrders: true, enableGames: false },
    },
    table: { id: 't1', tableNumber: '4', section: 'Main' },
    session: { id: 's1', openedAt: '2026-12-29T00:00:00Z', status: 'OPEN' },
  },
  openRequests: [],
};

describe('CustomerCartPage persistence and revalidation', () => {
  afterEach(() => {
    cleanup();
    window.localStorage.clear();
    window.sessionStorage.clear();
    vi.unstubAllGlobals();
    pushMock.mockReset();
  });

  it('restores persisted cart, requires confirmation on price change, and clears on order', async () => {
    writeStoredCart(SCOPE, [
      {
        id: 'm1::::',
        menuItem: {
          id: 'm1',
          name: 'Paneer Tikka',
          pricePaise: 20000,
          dietaryType: 'VEG',
          prepTimeMinutes: 10,
        },
        customizations: [],
        quantity: 1,
      },
    ]);

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/customer/context')) {
        return { ok: true, json: async () => CONTEXT_BODY } as Response;
      }
      if (url.includes('/api/customer/menu')) {
        return {
          ok: true,
          json: async () => ({
            items: [
              {
                id: 'm1',
                name: 'Paneer Tikka',
                pricePaise: 25000,
                dietaryType: 'VEG',
                prepTimeMinutes: 10,
                isAvailable: true,
                customizations: [],
              },
            ],
          }),
        } as Response;
      }
      if (url.includes('/api/customer/orders')) {
        return {
          ok: true,
          json: async () => ({ order: { id: 'ord-1', orderNumber: 12 } }),
        } as Response;
      }
      return { ok: false, json: async () => ({}) } as Response;
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <LocaleProvider>
        <ToastProvider>
          <CartProvider>
            <ScopeBootstrapper scope={SCOPE} />
            <CustomerCartPage />
          </CartProvider>
        </ToastProvider>
      </LocaleProvider>
    );

    expect((await screen.findAllByText('Paneer Tikka')).length).toBeGreaterThan(0);
    expect(await screen.findByText(/Your cart was updated to match the live menu/i)).toBeTruthy();

    const submitBtn = screen.getByRole('button', { name: /Place Order/i }) as HTMLButtonElement;
    expect(submitBtn.disabled).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: /Confirm Updated Cart/i }));
    expect(submitBtn.disabled).toBe(false);

    fireEvent.click(submitBtn);
    await waitFor(() => {
      expect(pushMock).toHaveBeenCalledWith('/customer/orders/ord-1');
    });
    expect(window.localStorage.getItem(`restroos_cart_${SCOPE}`)).toBeNull();
  });
});
