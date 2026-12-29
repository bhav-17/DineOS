import type { CartCustomization, CartItem } from '@/contexts/CartContext';

export interface LiveCustomizationOption {
  id: string;
  groupName: string;
  optionType: 'VARIANT' | 'ADDON';
  name: string;
  priceDeltaPaise: number;
  isAvailable: boolean;
}

export interface LiveMenuItem {
  id: string;
  categoryId?: string;
  name: string;
  pricePaise: number;
  dietaryType: 'VEG' | 'NON_VEG' | 'EGG' | 'VEGAN';
  imageUrl?: string | null;
  prepTimeMinutes: number;
  isAvailable: boolean;
  isArchived?: boolean;
  customizations: LiveCustomizationOption[];
}

export interface RemovedCartEntry {
  cartItemId: string;
  name: string;
  reason: 'unavailable' | 'option_unavailable';
}

export interface CartPriceChange {
  cartItemId: string;
  name: string;
  oldUnitPaise: number;
  newUnitPaise: number;
}

export interface CartRevalidationResult {
  updatedItems: CartItem[];
  removedItems: RemovedCartEntry[];
  priceChanges: CartPriceChange[];
  totalChanged: boolean;
  hasChanges: boolean;
}

export interface CartScopeInput {
  restaurantId: string;
  tableId: string;
  sessionId: string;
  userId?: string | null;
}

export function buildCartScopeKey(input: CartScopeInput | null): string | null {
  if (!input?.restaurantId || !input?.tableId || !input?.sessionId) {
    return null;
  }
  const actor = input.userId ? input.userId : 'guest';
  return `r:${input.restaurantId}:t:${input.tableId}:s:${input.sessionId}:u:${actor}`;
}

function unitPricePaise(basePaise: number, customizations: Array<{ priceDeltaPaise: number }>): number {
  return basePaise + customizations.reduce((sum, c) => sum + c.priceDeltaPaise, 0);
}

export function revalidateCartItems(
  cartItems: CartItem[],
  liveCatalog: LiveMenuItem[]
): CartRevalidationResult {
  const byId = new Map(liveCatalog.map((item) => [item.id, item]));
  const updatedItems: CartItem[] = [];
  const removedItems: RemovedCartEntry[] = [];
  const priceChanges: CartPriceChange[] = [];

  let oldTotal = 0;
  let newTotal = 0;

  for (const cartItem of cartItems) {
    const oldUnit = unitPricePaise(cartItem.menuItem.pricePaise, cartItem.customizations);
    oldTotal += oldUnit * cartItem.quantity;

    const live = byId.get(cartItem.menuItem.id);
    if (!live || !live.isAvailable || live.isArchived) {
      removedItems.push({
        cartItemId: cartItem.id,
        name: cartItem.menuItem.name,
        reason: 'unavailable',
      });
      continue;
    }

    const liveCustomById = new Map(live.customizations.map((c) => [c.id, c]));
    const updatedCustomizations: CartCustomization[] = [];
    let optionUnavailable = false;

    for (const chosen of cartItem.customizations) {
      const liveOpt = liveCustomById.get(chosen.id);
      if (!liveOpt || !liveOpt.isAvailable) {
        optionUnavailable = true;
        break;
      }
      updatedCustomizations.push({
        ...chosen,
        groupName: liveOpt.groupName,
        optionType: liveOpt.optionType,
        name: liveOpt.name,
        priceDeltaPaise: liveOpt.priceDeltaPaise,
      });
    }

    if (optionUnavailable) {
      removedItems.push({
        cartItemId: cartItem.id,
        name: cartItem.menuItem.name,
        reason: 'option_unavailable',
      });
      continue;
    }

    const newUnit = unitPricePaise(live.pricePaise, updatedCustomizations);
    newTotal += newUnit * cartItem.quantity;

    if (newUnit !== oldUnit) {
      priceChanges.push({
        cartItemId: cartItem.id,
        name: live.name,
        oldUnitPaise: oldUnit,
        newUnitPaise: newUnit,
      });
    }

    updatedItems.push({
      ...cartItem,
      menuItem: {
        ...cartItem.menuItem,
        categoryId: live.categoryId ?? cartItem.menuItem.categoryId,
        name: live.name,
        pricePaise: live.pricePaise,
        dietaryType: live.dietaryType,
        imageUrl: live.imageUrl ?? cartItem.menuItem.imageUrl,
        prepTimeMinutes: live.prepTimeMinutes,
      },
      customizations: updatedCustomizations,
    });
  }

  const totalChanged = oldTotal !== newTotal;
  return {
    updatedItems,
    removedItems,
    priceChanges,
    totalChanged,
    hasChanges: removedItems.length > 0 || priceChanges.length > 0 || totalChanged,
  };
}
