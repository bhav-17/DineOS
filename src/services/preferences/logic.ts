import type { DietaryType } from '@/types/database';

export const STRUCTURED_DIETARY_TAGS: readonly DietaryType[] = ['VEG', 'NON_VEG', 'EGG', 'VEGAN'];

export interface CustomerDietaryPreferences {
  dietaryTags: DietaryType[];
  filterEnabled: boolean;
}

export const DEFAULT_CUSTOMER_PREFERENCES: CustomerDietaryPreferences = {
  dietaryTags: [],
  filterEnabled: true,
};

export function normalizeDietaryTags(tags: readonly string[]): DietaryType[] {
  const valid = new Set<DietaryType>();
  for (const tag of tags) {
    if ((STRUCTURED_DIETARY_TAGS as readonly string[]).includes(tag)) {
      valid.add(tag as DietaryType);
    }
  }
  return Array.from(valid);
}
