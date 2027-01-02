import { localizedField, type Locale, type MenuTranslations } from '@/lib/i18n/locales';
import { toPaise } from '@/lib/utils';
import type { DietaryType } from '@/types/database';

export type AvailabilityFilter = 'ALL' | 'AVAILABLE' | 'UNAVAILABLE';
export type TagFilter = 'ALL' | 'POPULAR' | 'RECOMMENDED';
export type DietaryFilter = 'ALL' | DietaryType;

export interface MenuPricePreset {
  id: string;
  label: string;
  minRupees: string;
  maxRupees: string;
}

export const MENU_PRICE_PRESETS: readonly MenuPricePreset[] = [
  { id: 'under-200', label: 'Under ₹200', minRupees: '', maxRupees: '199.99' },
  { id: '200-400', label: '₹200 – ₹399.99', minRupees: '200', maxRupees: '399.99' },
  { id: '400-plus', label: '₹400+', minRupees: '400', maxRupees: '' },
];

export const DIETARY_FILTER_OPTIONS: ReadonlyArray<{
  key: DietaryFilter;
  label: string;
}> = [
  { key: 'ALL', label: 'All diets' },
  { key: 'VEG', label: 'Veg' },
  { key: 'NON_VEG', label: 'Non-Veg' },
  { key: 'EGG', label: 'Egg' },
  { key: 'VEGAN', label: 'Vegan' },
];

export const AVAILABILITY_FILTER_OPTIONS: ReadonlyArray<{
  key: AvailabilityFilter;
  label: string;
}> = [
  { key: 'ALL', label: 'All' },
  { key: 'AVAILABLE', label: 'Available' },
  { key: 'UNAVAILABLE', label: 'Out of stock' },
];

export interface MenuFilterableItem {
  id: string;
  restaurantId?: string;
  categoryId: string;
  name: string;
  description: string | null;
  translations?: MenuTranslations;
  pricePaise: number;
  dietaryType: DietaryType;
  isAvailable: boolean;
  isPopular: boolean;
  isRecommended: boolean;
  isArchived?: boolean;
  allergens?: readonly string[] | null;
}

export interface MenuFilterState {
  search: string;
  categoryId: string;
  dietaryType: DietaryFilter;
  availability: AvailabilityFilter;
  tag: TagFilter;
  minPriceRupees: string;
  maxPriceRupees: string;
}

export const DEFAULT_MENU_FILTERS: MenuFilterState = {
  search: '',
  categoryId: 'ALL',
  dietaryType: 'ALL',
  availability: 'ALL',
  tag: 'ALL',
  minPriceRupees: '',
  maxPriceRupees: '',
};

export interface FilterMenuOptions {
  /** When set, only items matching this exact restaurantId are returned. */
  restaurantId?: string;
  /** When set, search also matches localized name and description for this locale. */
  locale?: Locale;
  /** Saved customer dietary tags used when applySavedPreferences is true. */
  preferredDietaryTypes?: readonly DietaryType[];
  /** Allows customers to temporarily disable saved preference filtering. */
  applySavedPreferences?: boolean;
}

export interface AllergenSafetyAssessment {
  status: 'MISSING' | 'DECLARED';
  isVerifiedSafe: false;
  declaredAllergens: string[];
  notice: string;
}

export function matchesDietaryPreferences(
  item: Pick<MenuFilterableItem, 'dietaryType'>,
  preferredDietaryTypes: readonly DietaryType[]
): boolean {
  if (preferredDietaryTypes.length === 0) return true;
  return preferredDietaryTypes.includes(item.dietaryType);
}

export function evaluateItemAllergenSafety(
  item: Pick<MenuFilterableItem, 'allergens'>
): AllergenSafetyAssessment {
  if (!Array.isArray(item.allergens)) {
    return {
      status: 'MISSING',
      isVerifiedSafe: false,
      declaredAllergens: [],
      notice: 'Allergen information not provided. Confirm with staff before ordering.',
    };
  }
  const declared = item.allergens.map((a) => a.trim()).filter(Boolean);
  return {
    status: 'DECLARED',
    isVerifiedSafe: false,
    declaredAllergens: declared,
    notice:
      declared.length > 0
        ? `Declared allergens: ${declared.join(', ')}. Preference match is not an allergen-safety guarantee.`
        : 'Dietary preference match only — confirm with staff for severe allergies.',
  };
}

export interface ResolvedPriceRange {
  minPaise: number | null;
  maxPaise: number | null;
  error: string | null;
}

function parseRupeesBound(raw: string): {
  paise: number | null;
  error: string | null;
} {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { paise: null, error: null };
  }
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num < 0) {
    return { paise: null, error: 'Enter a valid non-negative price.' };
  }
  return { paise: toPaise(num), error: null };
}

export function resolvePriceRange(
  minPriceRupees: string,
  maxPriceRupees: string
): ResolvedPriceRange {
  const min = parseRupeesBound(minPriceRupees);
  if (min.error) {
    return { minPaise: null, maxPaise: null, error: min.error };
  }
  const max = parseRupeesBound(maxPriceRupees);
  if (max.error) {
    return { minPaise: null, maxPaise: null, error: max.error };
  }
  if (min.paise !== null && max.paise !== null && min.paise > max.paise) {
    return {
      minPaise: min.paise,
      maxPaise: max.paise,
      error: 'Minimum price cannot exceed maximum price.',
    };
  }
  return { minPaise: min.paise, maxPaise: max.paise, error: null };
}

export function scopeMenuItemsToRestaurant<T extends Pick<MenuFilterableItem, 'restaurantId' | 'isArchived'>>(
  items: readonly T[],
  restaurantId?: string
): T[] {
  return items.filter((item) => {
    if (item.isArchived === true) return false;
    if (restaurantId !== undefined && item.restaurantId !== restaurantId) return false;
    return true;
  });
}

export function filterMenuItems<T extends MenuFilterableItem>(
  items: readonly T[],
  filters: MenuFilterState,
  options: FilterMenuOptions = {}
): T[] {
  const scoped = scopeMenuItemsToRestaurant(items, options.restaurantId);
  const priceRange = resolvePriceRange(filters.minPriceRupees, filters.maxPriceRupees);
  if (priceRange.error) {
    return [];
  }

  const query = filters.search.trim().toLowerCase();

  return scoped.filter((item) => {
    if (filters.categoryId !== 'ALL' && item.categoryId !== filters.categoryId) {
      return false;
    }
    if (filters.dietaryType !== 'ALL' && item.dietaryType !== filters.dietaryType) {
      return false;
    }
    if (
      options.applySavedPreferences &&
      options.preferredDietaryTypes &&
      options.preferredDietaryTypes.length > 0 &&
      !matchesDietaryPreferences(item, options.preferredDietaryTypes)
    ) {
      return false;
    }
    if (filters.availability === 'AVAILABLE' && !item.isAvailable) {
      return false;
    }
    if (filters.availability === 'UNAVAILABLE' && item.isAvailable) {
      return false;
    }
    if (filters.tag === 'POPULAR' && !item.isPopular) {
      return false;
    }
    if (filters.tag === 'RECOMMENDED' && !item.isRecommended) {
      return false;
    }
    if (priceRange.minPaise !== null && item.pricePaise < priceRange.minPaise) {
      return false;
    }
    if (priceRange.maxPaise !== null && item.pricePaise > priceRange.maxPaise) {
      return false;
    }
    if (query) {
      const nameMatches = item.name.toLowerCase().includes(query);
      const descriptionMatches = (item.description ?? '').toLowerCase().includes(query);
      const localizedNameMatches = options.locale
        ? localizedField(item.name, item.translations, options.locale, 'name')
            .toLowerCase()
            .includes(query)
        : false;
      const localizedDescriptionMatches = options.locale
        ? localizedField(item.description, item.translations, options.locale, 'description')
            .toLowerCase()
            .includes(query)
        : false;
      if (
        !nameMatches &&
        !descriptionMatches &&
        !localizedNameMatches &&
        !localizedDescriptionMatches
      ) {
        return false;
      }
    }
    return true;
  });
}

export function getCategoryItemCounts(
  items: readonly Pick<MenuFilterableItem, 'categoryId'>[]
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const item of items) {
    counts.set(item.categoryId, (counts.get(item.categoryId) ?? 0) + 1);
  }
  return counts;
}

export function isPricePresetActive(
  filters: Pick<MenuFilterState, 'minPriceRupees' | 'maxPriceRupees'>,
  preset: MenuPricePreset
): boolean {
  return (
    filters.minPriceRupees.trim() === preset.minRupees &&
    filters.maxPriceRupees.trim() === preset.maxRupees
  );
}

export function countActiveMenuFilters(filters: MenuFilterState): number {
  let count = 0;
  if (filters.search.trim().length > 0) count += 1;
  if (filters.categoryId !== 'ALL') count += 1;
  if (filters.dietaryType !== 'ALL') count += 1;
  if (filters.availability !== 'ALL') count += 1;
  if (filters.tag !== 'ALL') count += 1;
  if (filters.minPriceRupees.trim().length > 0 || filters.maxPriceRupees.trim().length > 0) {
    count += 1;
  }
  return count;
}

export function countExtraMenuFilters(filters: MenuFilterState): number {
  let count = 0;
  if (filters.availability !== 'ALL') count += 1;
  if (filters.minPriceRupees.trim().length > 0 || filters.maxPriceRupees.trim().length > 0) {
    count += 1;
  }
  return count;
}
