'use client';

import type { MenuTranslations } from '@/lib/i18n/locales';
import React, { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react';

export interface CartCustomization {
  translations?: MenuTranslations;
  id: string;
  groupName: string;
  optionType: 'VARIANT' | 'ADDON';
  name: string;
  priceDeltaPaise: number;
}

export interface CartMenuItem {
  translations?: MenuTranslations;
  id: string;
  categoryId?: string;
  name: string;
  pricePaise: number;
  dietaryType: 'VEG' | 'NON_VEG' | 'EGG' | 'VEGAN';
  imageUrl?: string | null;
  prepTimeMinutes: number;
}

export interface CartItem {
  id: string;
  menuItem: CartMenuItem;
  customizations: CartCustomization[];
  quantity: number;
  notes?: string;
}

interface CartContextType {
  items: CartItem[];
  sessionScopeKey: string | null;
  storageAvailable: boolean;
  setSessionScope: (sessionId: string | null) => void;
  addItem: (item: Omit<CartItem, 'id'>) => void;
  removeItem: (cartItemId: string) => void;
  updateQuantity: (cartItemId: string, quantity: number) => void;
  updateItemNotes: (cartItemId: string, notes: string) => void;
  clearCart: () => void;
  replaceItems: (items: Omit<CartItem, 'id'>[]) => void;
  applyValidatedItems: (items: CartItem[]) => void;
  subtotalPaise: number;
  itemCount: number;
}

const CartContext = createContext<CartContextType | undefined>(undefined);

const CART_STORAGE_PREFIX = 'restroos_cart_';
const CART_TTL_MS = 24 * 60 * 60 * 1000;

interface StoredCartEnvelope {
  version: 1;
  scope: string;
  updatedAt: number;
  expiresAt: number;
  items: CartItem[];
}

export function storageKeyForScope(scope: string | null): string {
  return `${CART_STORAGE_PREFIX}${scope || 'default'}`;
}

function getAvailableStorages(): Storage[] {
  if (typeof window === 'undefined') return [];
  const available: Storage[] = [];
  const getters: Array<() => Storage> = [() => window.localStorage, () => window.sessionStorage];
  for (const getCandidate of getters) {
    try {
      const candidate = getCandidate();
      if (!candidate) continue;
      const probeKey = `${CART_STORAGE_PREFIX}__probe__`;
      candidate.setItem(probeKey, '1');
      candidate.removeItem(probeKey);
      available.push(candidate);
    } catch {
      // Storage blocked (e.g. private browsing, restricted iframe, or throwing getter)
    }
  }
  return available;
}

function getStorageBackend(): { storage: Storage | null; available: boolean } {
  const storages = getAvailableStorages();
  return storages.length > 0 ? { storage: storages[0], available: true } : { storage: null, available: false };
}

function sanitizePersistedItem(raw: unknown): CartItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const item = raw as Partial<CartItem>;
  if (
    typeof item.id !== 'string' ||
    !item.menuItem ||
    typeof item.menuItem.id !== 'string' ||
    typeof item.menuItem.name !== 'string' ||
    typeof item.menuItem.pricePaise !== 'number' ||
    typeof item.quantity !== 'number' ||
    item.quantity <= 0
  ) {
    return null;
  }
  return {
    id: item.id,
    menuItem: {
      id: item.menuItem.id,
      categoryId: item.menuItem.categoryId,
      name: item.menuItem.name,
      pricePaise: item.menuItem.pricePaise,
      dietaryType: item.menuItem.dietaryType ?? 'VEG',
      imageUrl: item.menuItem.imageUrl ?? null,
      prepTimeMinutes: item.menuItem.prepTimeMinutes ?? 0,
      translations: item.menuItem.translations,
    },
    customizations: Array.isArray(item.customizations)
      ? item.customizations.map((c) => ({
          id: c.id,
          groupName: c.groupName,
          optionType: c.optionType,
          name: c.name,
          priceDeltaPaise: c.priceDeltaPaise,
          translations: c.translations,
        }))
      : [],
    quantity: item.quantity,
    notes: typeof item.notes === 'string' ? item.notes : undefined,
  };
}

export function clearStoredCart(scope: string | null): void {
  if (typeof window === 'undefined' || !scope) return;
  const key = storageKeyForScope(scope);
  const getters: Array<() => Storage> = [() => window.localStorage, () => window.sessionStorage];
  for (const getCandidate of getters) {
    try {
      getCandidate()?.removeItem(key);
    } catch {
      // Ignore storage removal errors (including throwing storage getters)
    }
  }
}

export function readStoredCart(scope: string | null, now = Date.now()): CartItem[] {
  if (!scope) return [];
  const storages = getAvailableStorages();
  if (storages.length === 0) return [];
  for (const storage of storages) {
    try {
      const raw = storage.getItem(storageKeyForScope(scope));
      if (!raw) continue;
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) {
        return parsed.map(sanitizePersistedItem).filter((x): x is CartItem => x !== null);
      }
      if (parsed && typeof parsed === 'object') {
        const env = parsed as Partial<StoredCartEnvelope>;
        if (env.scope && env.scope !== scope) {
          continue;
        }
        if (typeof env.expiresAt === 'number' && now > env.expiresAt) {
          clearStoredCart(scope);
          return [];
        }
        if (Array.isArray(env.items)) {
          return env.items.map(sanitizePersistedItem).filter((x): x is CartItem => x !== null);
        }
      }
    } catch {
      // Try next storage backend
    }
  }
  return [];
}

export function writeStoredCart(scope: string | null, items: CartItem[], now = Date.now()): boolean {
  if (!scope) return false;
  const storages = getAvailableStorages();
  if (storages.length === 0) return false;
  if (items.length === 0) {
    clearStoredCart(scope);
    return true;
  }
  const sanitized = items.map(sanitizePersistedItem).filter((x): x is CartItem => x !== null);
  const envelope: StoredCartEnvelope = {
    version: 1,
    scope,
    updatedAt: now,
    expiresAt: now + CART_TTL_MS,
    items: sanitized,
  };
  const payload = JSON.stringify(envelope);
  const key = storageKeyForScope(scope);
  for (const storage of storages) {
    try {
      storage.setItem(key, payload);
      return true;
    } catch {
      // Fall back to next storage backend (e.g. sessionStorage when localStorage hits quota)
    }
  }
  return false;
}

function generateCartItemId(item: Omit<CartItem, 'id'>): string {
  const customKey = item.customizations
    .map((c) => c.id)
    .sort()
    .join('-');
  const noteKey = (item.notes || '').trim();
  return `${item.menuItem.id}::${customKey}::${noteKey}`;
}

export function CartProvider({ children }: { children: React.ReactNode }) {
  const [sessionScopeKey, setSessionScopeKey] = useState<string | null>(null);
  const [items, setItems] = useState<CartItem[]>([]);
  const [storageAvailable, setStorageAvailable] = useState<boolean>(() => getStorageBackend().available);
  const scopeRef = useRef<string | null>(null);

  const setSessionScope = useCallback((nextScope: string | null) => {
    const prevScope = scopeRef.current;
    if (nextScope === prevScope) return;
    if (prevScope && nextScope === null) {
      clearStoredCart(prevScope);
    }
    scopeRef.current = nextScope;
    setSessionScopeKey(nextScope);
    setStorageAvailable(getStorageBackend().available);
    setItems(readStoredCart(nextScope));
  }, []);

  const updateAndPersist = useCallback((updater: (prev: CartItem[]) => CartItem[]) => {
    setItems((prev) => {
      const next = updater(prev);
      const activeScope = scopeRef.current;
      if (activeScope) {
        const ok = writeStoredCart(activeScope, next);
        setStorageAvailable(ok || getStorageBackend().available);
      }
      return next;
    });
  }, []);

  const addItem = useCallback(
    (newItem: Omit<CartItem, 'id'>) => {
      const id = generateCartItemId(newItem);
      updateAndPersist((prev) => {
        const existing = prev.find((i) => i.id === id);
        if (existing) {
          return prev.map((i) =>
            i.id === id ? { ...i, quantity: i.quantity + newItem.quantity } : i
          );
        }
        return [...prev, { ...newItem, id }];
      });
    },
    [updateAndPersist]
  );

  const removeItem = useCallback(
    (cartItemId: string) => {
      updateAndPersist((prev) => prev.filter((i) => i.id !== cartItemId));
    },
    [updateAndPersist]
  );

  const updateQuantity = useCallback(
    (cartItemId: string, quantity: number) => {
      if (quantity <= 0) {
        updateAndPersist((prev) => prev.filter((i) => i.id !== cartItemId));
        return;
      }
      updateAndPersist((prev) =>
        prev.map((i) => (i.id === cartItemId ? { ...i, quantity } : i))
      );
    },
    [updateAndPersist]
  );

  const updateItemNotes = useCallback(
    (cartItemId: string, notes: string) => {
      updateAndPersist((prev) =>
        prev.map((i) => (i.id === cartItemId ? { ...i, notes } : i))
      );
    },
    [updateAndPersist]
  );

  const replaceItems = useCallback((next: Omit<CartItem,'id'>[]) => {
    updateAndPersist(() => next.map((item,index) => ({...item,id: generateCartItemId(item) + '::reorder-' + index})));
  }, [updateAndPersist]);

  const clearCart = useCallback(() => {
    if (scopeRef.current) {
      clearStoredCart(scopeRef.current);
    }
    setItems([]);
  }, []);

  const applyValidatedItems = useCallback(
    (nextItems: CartItem[]) => {
      updateAndPersist(() => nextItems);
    },
    [updateAndPersist]
  );

  const subtotalPaise = useMemo(() => {
    return items.reduce((sum, item) => {
      const delta = item.customizations.reduce((s, c) => s + c.priceDeltaPaise, 0);
      return sum + (item.menuItem.pricePaise + delta) * item.quantity;
    }, 0);
  }, [items]);

  const itemCount = useMemo(() => items.reduce((sum, i) => sum + i.quantity, 0), [items]);

  return (
    <CartContext.Provider
      value={{
        items,
        sessionScopeKey,
        storageAvailable,
        setSessionScope,
        addItem,
        removeItem,
        updateQuantity,
        updateItemNotes,
        clearCart,
        replaceItems,
        applyValidatedItems,
        subtotalPaise,
        itemCount,
      }}
    >
      {children}
    </CartContext.Provider>
  );
}

export function useCart() {
  const ctx = useContext(CartContext);
  if (!ctx) throw new Error('useCart must be used within CartProvider');
  return ctx;
}
