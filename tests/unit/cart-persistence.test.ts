// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearStoredCart,
  readStoredCart,
  storageKeyForScope,
  writeStoredCart,
  type CartItem,
} from '@/contexts/CartContext';
import { buildCartScopeKey, revalidateCartItems, type LiveMenuItem } from '@/lib/cart-revalidation';

function sampleItem(overrides: Partial<CartItem> = {}): CartItem {
  return {
    id: 'item-1::opt-1::',
    menuItem: {
      id: 'item-1',
      categoryId: 'cat-1',
      name: 'Masala Chai',
      pricePaise: 5000,
      dietaryType: 'VEG',
      prepTimeMinutes: 5,
    },
    customizations: [
      {
        id: 'opt-1',
        groupName: 'Size',
        optionType: 'VARIANT',
        name: 'Large',
        priceDeltaPaise: 2000,
      },
    ],
    quantity: 2,
    ...overrides,
  };
}

describe('cart persistence and revalidation', () => {
  afterEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    vi.restoreAllMocks();
  });

  it('scopes stored carts strictly by restaurant, table, session, and account', () => {
    const scopeA = buildCartScopeKey({ restaurantId: 'r1', tableId: 't1', sessionId: 's1', userId: 'u1' });
    const scopeDiffTable = buildCartScopeKey({ restaurantId: 'r1', tableId: 't2', sessionId: 's1', userId: 'u1' });
    const scopeDiffRest = buildCartScopeKey({ restaurantId: 'r2', tableId: 't1', sessionId: 's1', userId: 'u1' });
    const scopeGuest = buildCartScopeKey({ restaurantId: 'r1', tableId: 't1', sessionId: 's1', userId: null });

    writeStoredCart(scopeA, [sampleItem()]);

    expect(readStoredCart(scopeA)).toHaveLength(1);
    expect(readStoredCart(scopeDiffTable)).toEqual([]);
    expect(readStoredCart(scopeDiffRest)).toEqual([]);
    expect(readStoredCart(scopeGuest)).toEqual([]);
  });

  it('clears expired carts and never stores payment or personal fields', () => {
    const scope = buildCartScopeKey({ restaurantId: 'r1', tableId: 't1', sessionId: 's1', userId: 'u1' });
    const now = 1_700_000_000_000;
    writeStoredCart(scope, [sampleItem()], now);

    const raw = window.localStorage.getItem(storageKeyForScope(scope)) ?? '';
    expect(raw).not.toContain('card');
    expect(raw).not.toContain('email');
    expect(raw).not.toContain('phone');

    expect(readStoredCart(scope, now + 1000)).toHaveLength(1);
    expect(readStoredCart(scope, now + 25 * 60 * 60 * 1000)).toEqual([]);
    expect(window.localStorage.getItem(storageKeyForScope(scope))).toBeNull();
  });

  it('clears stored cart explicitly and handles blocked storage gracefully', () => {
    const scope = buildCartScopeKey({ restaurantId: 'r1', tableId: 't1', sessionId: 's1' });
    writeStoredCart(scope, [sampleItem()]);
    clearStoredCart(scope);
    expect(readStoredCart(scope)).toEqual([]);

    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Blocked', 'SecurityError');
    });
    expect(writeStoredCart(scope, [sampleItem()])).toBe(false);
    expect(() => readStoredCart(scope)).not.toThrow();
  });

  it('detects price changes, unavailable items, and unavailable customization options', () => {
    const catalog: LiveMenuItem[] = [
      {
        id: 'item-1',
        name: 'Masala Chai',
        pricePaise: 6000, // increased from 5000
        dietaryType: 'VEG',
        prepTimeMinutes: 5,
        isAvailable: true,
        customizations: [
          {
            id: 'opt-1',
            groupName: 'Size',
            optionType: 'VARIANT',
            name: 'Large',
            priceDeltaPaise: 2000,
            isAvailable: true,
          },
        ],
      },
      {
        id: 'item-2',
        name: 'Sold Out Samosa',
        pricePaise: 3000,
        dietaryType: 'VEG',
        prepTimeMinutes: 5,
        isAvailable: false,
        customizations: [],
      },
    ];

    const cart = [
      sampleItem(),
      sampleItem({
        id: 'item-2::::',
        menuItem: {
          id: 'item-2',
          name: 'Sold Out Samosa',
          pricePaise: 3000,
          dietaryType: 'VEG',
          prepTimeMinutes: 5,
        },
        customizations: [],
        quantity: 1,
      }),
    ];

    const res = revalidateCartItems(cart, catalog);
    expect(res.hasChanges).toBe(true);
    expect(res.removedItems).toEqual([
      { cartItemId: 'item-2::::', name: 'Sold Out Samosa', reason: 'unavailable' },
    ]);
    expect(res.priceChanges).toEqual([
      { cartItemId: 'item-1::opt-1::', name: 'Masala Chai', oldUnitPaise: 7000, newUnitPaise: 8000 },
    ]);
    expect(res.updatedItems).toHaveLength(1);
    expect(res.updatedItems[0].menuItem.pricePaise).toBe(6000);
  });

  it('handles a throwing localStorage getter and falls back to sessionStorage', () => {
    const scope = buildCartScopeKey({ restaurantId: 'r1', tableId: 't1', sessionId: 's1' });
    const originalDescriptor = Object.getOwnPropertyDescriptor(window, 'localStorage');
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      get() {
        throw new DOMException('Blocked', 'SecurityError');
      },
    });
    try {
      expect(writeStoredCart(scope, [sampleItem()])).toBe(true);
      expect(readStoredCart(scope)).toHaveLength(1);
      expect(() => clearStoredCart(scope)).not.toThrow();
      expect(readStoredCart(scope)).toEqual([]);
    } finally {
      if (originalDescriptor) {
        Object.defineProperty(window, 'localStorage', originalDescriptor);
      } else {
        delete (window as unknown as { localStorage?: Storage }).localStorage;
      }
    }
  });

  it('falls back to sessionStorage when localStorage passes probe but fails on actual cart write', () => {
    const scope = buildCartScopeKey({ restaurantId: 'r1', tableId: 't1', sessionId: 's1' });
    const key = storageKeyForScope(scope);
    const protoSetItem = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, k: string, v: string) {
      if (this === window.localStorage && k === key) {
        throw new DOMException('Quota exceeded', 'QuotaExceededError');
      }
      return protoSetItem.call(this, k, v);
    });

    expect(writeStoredCart(scope, [sampleItem()])).toBe(true);
    expect(window.sessionStorage.getItem(key)).not.toBeNull();
    expect(readStoredCart(scope)).toHaveLength(1);
  });
});
