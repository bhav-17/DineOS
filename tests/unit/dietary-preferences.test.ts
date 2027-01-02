import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MENU_FILTERS,
  evaluateItemAllergenSafety,
  filterMenuItems,
  matchesDietaryPreferences,
  type MenuFilterableItem,
} from '@/components/customer/menu-filters';
import { normalizeDietaryTags } from '@/services/preferences/logic';

const ITEMS: MenuFilterableItem[] = [
  {
    id: '1',
    restaurantId: 'r1',
    categoryId: 'c1',
    name: 'Paneer Tikka',
    description: 'Grilled cottage cheese',
    pricePaise: 25000,
    dietaryType: 'VEG',
    isAvailable: true,
    isPopular: true,
    isRecommended: false,
  },
  {
    id: '2',
    restaurantId: 'r1',
    categoryId: 'c1',
    name: 'Vegan Buddha Bowl',
    description: 'Quinoa and greens',
    pricePaise: 32000,
    dietaryType: 'VEGAN',
    isAvailable: true,
    isPopular: false,
    isRecommended: true,
    allergens: ['sesame'],
  },
  {
    id: '3',
    restaurantId: 'r1',
    categoryId: 'c1',
    name: 'Butter Chicken',
    description: 'Creamy tomato curry',
    pricePaise: 38000,
    dietaryType: 'NON_VEG',
    isAvailable: true,
    isPopular: true,
    isRecommended: false,
  },
];

describe('customer dietary preferences & filtering', () => {
  it('normalizes structured dietary tags and ignores unknown tags', () => {
    expect(normalizeDietaryTags(['VEG', 'UNKNOWN', 'VEGAN', 'VEG'])).toEqual(['VEG', 'VEGAN']);
  });

  it('filters items by saved preferences when enabled and allows temporary disabling', () => {
    const filtered = filterMenuItems(ITEMS, DEFAULT_MENU_FILTERS, {
      restaurantId: 'r1',
      preferredDietaryTypes: ['VEG', 'VEGAN'],
      applySavedPreferences: true,
    });
    expect(filtered.map((i) => i.id)).toEqual(['1', '2']);

    const disabled = filterMenuItems(ITEMS, DEFAULT_MENU_FILTERS, {
      restaurantId: 'r1',
      preferredDietaryTypes: ['VEG', 'VEGAN'],
      applySavedPreferences: false,
    });
    expect(disabled.map((i) => i.id)).toEqual(['1', '2', '3']);
  });

  it('never classifies items with missing allergen information as verified safe', () => {
    const missing = evaluateItemAllergenSafety(ITEMS[0]);
    expect(missing.status).toBe('MISSING');
    expect(missing.isVerifiedSafe).toBe(false);
    expect(missing.notice).toContain('Allergen information not provided');

    const declared = evaluateItemAllergenSafety(ITEMS[1]);
    expect(declared.status).toBe('DECLARED');
    expect(declared.isVerifiedSafe).toBe(false);
    expect(declared.declaredAllergens).toEqual(['sesame']);
  });

  it('matches all items when no dietary preferences are saved', () => {
    expect(matchesDietaryPreferences(ITEMS[2], [])).toBe(true);
  });
});
