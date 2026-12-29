import { describe, expect, it } from 'vitest';
import { mapMenuItem } from '@/lib/supabase/mappers';
import { menuItemSchema, menuItemUpdateSchema } from '@/lib/validations/schemas';
import {
  ALLERGEN_NOTES_MAX_LENGTH,
  ALLERGEN_SAFETY_DISCLAIMER,
  getAllergenDeclarationStatus,
  getAllergenLabel,
  getDietaryTagLabel,
  SUPPORTED_ALLERGENS,
  SUPPORTED_DIETARY_TAGS,
  validateAllergenDeclaration,
  validateDietaryAndAllergens,
  validateDietaryTags,
} from '@/services/menu/allergens';
import type { DbMenuItemRow } from '@/types/database';

const VALID_CATEGORY_ID = '11111111-1111-4111-8111-111111111111';

describe('supported allergen and dietary definitions', () => {
  it('defines labels for every supported allergen and dietary tag', () => {
    for (const code of SUPPORTED_ALLERGENS) {
      expect(getAllergenLabel(code).length).toBeGreaterThan(0);
    }
    for (const tag of SUPPORTED_DIETARY_TAGS) {
      expect(getDietaryTagLabel(tag).length).toBeGreaterThan(0);
    }
    expect(ALLERGEN_SAFETY_DISCLAIMER).toMatch(/cross-contamination/i);
  });
});

describe('getAllergenDeclarationStatus', () => {
  it('never infers allergen-free when information is missing or unreviewed', () => {
    expect(getAllergenDeclarationStatus(null)).toBe('UNDECLARED');
    expect(getAllergenDeclarationStatus(undefined)).toBe('UNDECLARED');
    expect(
      getAllergenDeclarationStatus({ contains: [], mayContain: [], reviewed: false })
    ).toBe('UNDECLARED');
  });

  it('distinguishes unreviewed declared allergens from reviewed declarations and no-listed-allergens', () => {
    expect(
      getAllergenDeclarationStatus({
        contains: ['DAIRY'],
        mayContain: [],
        reviewed: false,
      })
    ).toBe('DECLARED_UNREVIEWED');
    expect(
      getAllergenDeclarationStatus({
        contains: [],
        mayContain: ['PEANUTS'],
        reviewed: false,
      })
    ).toBe('DECLARED_UNREVIEWED');
    expect(
      getAllergenDeclarationStatus({
        contains: ['DAIRY'],
        mayContain: [],
        reviewed: true,
      })
    ).toBe('DECLARED');
    expect(
      getAllergenDeclarationStatus({
        contains: [],
        mayContain: ['PEANUTS'],
        reviewed: true,
      })
    ).toBe('DECLARED');
    expect(
      getAllergenDeclarationStatus({
        contains: [],
        mayContain: [],
        reviewed: true,
      })
    ).toBe('NO_LISTED_ALLERGENS');
  });
});

describe('validateDietaryTags', () => {
  it('accepts empty and valid unique tag arrays', () => {
    expect(validateDietaryTags([])).toEqual({ valid: true, tags: [] });
    expect(validateDietaryTags(['GLUTEN_FREE', 'JAIN', 'SPICY'])).toEqual({
      valid: true,
      tags: ['GLUTEN_FREE', 'JAIN', 'SPICY'],
    });
  });

  it('rejects non-arrays, unsupported codes, and duplicates', () => {
    expect(validateDietaryTags('GLUTEN_FREE').valid).toBe(false);
    expect(validateDietaryTags(['UNKNOWN_TAG']).valid).toBe(false);
    expect(validateDietaryTags(['HALAL', 'HALAL']).valid).toBe(false);
  });
});

describe('validateAllergenDeclaration', () => {
  it('accepts null (undeclared) and valid declarations distinguishing contains vs mayContain', () => {
    expect(validateAllergenDeclaration(null)).toEqual({ valid: true, declaration: null });

    const valid = validateAllergenDeclaration({
      contains: ['DAIRY', 'GLUTEN'],
      mayContain: ['TREE_NUTS', 'SESAME'],
      reviewed: true,
      notes: '  Shared fryer  ',
    });
    expect(valid).toEqual({
      valid: true,
      declaration: {
        contains: ['DAIRY', 'GLUTEN'],
        mayContain: ['TREE_NUTS', 'SESAME'],
        reviewed: true,
        notes: 'Shared fryer',
      },
    });
  });

  it('accepts reviewed empty declaration and normalizes blank notes to null', () => {
    const valid = validateAllergenDeclaration({
      contains: [],
      mayContain: [],
      reviewed: true,
      notes: '   ',
    });
    expect(valid).toEqual({
      valid: true,
      declaration: {
        contains: [],
        mayContain: [],
        reviewed: true,
        notes: null,
      },
    });
  });

  it('rejects unreviewed empty declarations, overlaps, duplicates, unknown codes, and extra fields', () => {
    expect(
      validateAllergenDeclaration({ contains: [], mayContain: [], reviewed: false }).valid
    ).toBe(false);
    expect(
      validateAllergenDeclaration({
        contains: ['PEANUTS'],
        mayContain: ['PEANUTS'],
        reviewed: true,
      }).valid
    ).toBe(false);
    expect(
      validateAllergenDeclaration({
        contains: ['SOY', 'SOY'],
        mayContain: [],
        reviewed: true,
      }).valid
    ).toBe(false);
    expect(
      validateAllergenDeclaration({
        contains: ['MSG'],
        mayContain: [],
        reviewed: true,
      }).valid
    ).toBe(false);
    expect(
      validateAllergenDeclaration({
        contains: ['DAIRY'],
        mayContain: [],
        reviewed: true,
        extra: 'bad',
      }).valid
    ).toBe(false);
    expect(
      validateAllergenDeclaration({
        contains: ['DAIRY'],
        mayContain: [],
        reviewed: true,
        notes: 'x'.repeat(ALLERGEN_NOTES_MAX_LENGTH + 1),
      }).valid
    ).toBe(false);
  });
});

describe('validateDietaryAndAllergens', () => {
  it('rejects dietary free-from tags that contradict declared contains allergens', () => {
    expect(
      validateDietaryAndAllergens(['GLUTEN_FREE'], {
        contains: ['GLUTEN'],
        mayContain: [],
        reviewed: true,
      }).valid
    ).toBe(false);

    expect(
      validateDietaryAndAllergens(['DAIRY_FREE'], {
        contains: ['DAIRY'],
        mayContain: [],
        reviewed: true,
      }).valid
    ).toBe(false);

    expect(
      validateDietaryAndAllergens(['NUT_FREE'], {
        contains: ['TREE_NUTS'],
        mayContain: [],
        reviewed: true,
      }).valid
    ).toBe(false);

    expect(
      validateDietaryAndAllergens(['NUT_FREE'], {
        contains: ['PEANUTS'],
        mayContain: [],
        reviewed: true,
      }).valid
    ).toBe(false);

    expect(
      validateDietaryAndAllergens(['SOY_FREE'], {
        contains: ['SOY'],
        mayContain: [],
        reviewed: true,
      }).valid
    ).toBe(false);
  });

  it('rejects dietary free-from tags that contradict declared mayContain allergens', () => {
    const glutenMayContain = validateDietaryAndAllergens(['GLUTEN_FREE'], {
      contains: [],
      mayContain: ['GLUTEN'],
      reviewed: true,
    });
    expect(glutenMayContain.valid).toBe(false);
    if (!glutenMayContain.valid) {
      expect(glutenMayContain.error).toMatch(/may contain/i);
    }

    expect(
      validateDietaryAndAllergens(['DAIRY_FREE'], {
        contains: [],
        mayContain: ['DAIRY'],
        reviewed: true,
      }).valid
    ).toBe(false);

    expect(
      validateDietaryAndAllergens(['NUT_FREE'], {
        contains: [],
        mayContain: ['TREE_NUTS'],
        reviewed: true,
      }).valid
    ).toBe(false);

    expect(
      validateDietaryAndAllergens(['NUT_FREE'], {
        contains: [],
        mayContain: ['PEANUTS'],
        reviewed: true,
      }).valid
    ).toBe(false);

    expect(
      validateDietaryAndAllergens(['SOY_FREE'], {
        contains: [],
        mayContain: ['SOY'],
        reviewed: true,
      }).valid
    ).toBe(false);
  });

  it('allows free-from tags when no conflicting allergen is in contains or mayContain', () => {
    expect(
      validateDietaryAndAllergens(['NUT_FREE'], {
        contains: ['DAIRY'],
        mayContain: ['SESAME'],
        reviewed: true,
      })
    ).toEqual({ valid: true });
  });
});

describe('menuItemSchema and mapper integration', () => {
  it('validates create payloads including dietary tags and allergen declarations', () => {
    const ok = menuItemSchema.safeParse({
      categoryId: VALID_CATEGORY_ID,
      name: 'Paneer Tikka',
      pricePaise: 24900,
      dietaryType: 'VEG',
      dietaryTags: ['GLUTEN_FREE'],
      allergenDeclaration: {
        contains: ['DAIRY'],
        mayContain: ['TREE_NUTS'],
        reviewed: true,
        notes: 'Marinated in yogurt.',
      },
    });
    expect(ok.success).toBe(true);

    const conflict = menuItemSchema.safeParse({
      categoryId: VALID_CATEGORY_ID,
      name: 'Garlic Naan',
      pricePaise: 4900,
      dietaryType: 'VEG',
      dietaryTags: ['GLUTEN_FREE'],
      allergenDeclaration: {
        contains: ['GLUTEN'],
        mayContain: [],
        reviewed: true,
      },
    });
    expect(conflict.success).toBe(false);

    const mayContainConflict = menuItemSchema.safeParse({
      categoryId: VALID_CATEGORY_ID,
      name: 'Sesame Salad',
      pricePaise: 18900,
      dietaryType: 'VEG',
      dietaryTags: ['NUT_FREE'],
      allergenDeclaration: {
        contains: [],
        mayContain: ['TREE_NUTS'],
        reviewed: true,
      },
    });
    expect(mayContainConflict.success).toBe(false);

    const clearUpdate = menuItemUpdateSchema.safeParse({
      dietaryTags: [],
      allergenDeclaration: null,
    });
    expect(clearUpdate.success).toBe(true);
  });

  it('maps legacy rows without dietary_tags or allergen_declaration safely', () => {
    const row: DbMenuItemRow = {
      id: 'item-1',
      restaurant_id: 'rest-1',
      category_id: VALID_CATEGORY_ID,
      name: 'Legacy Dish',
      description: null,
      price_paise: 15000,
      image_url: null,
      dietary_type: 'VEG',
      prep_time_minutes: 10,
      is_available: true,
      is_popular: false,
      is_recommended: false,
      is_archived: false,
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z',
    };
    const mapped = mapMenuItem(row);
    expect(mapped.dietaryTags).toEqual([]);
    expect(mapped.allergenDeclaration).toBeNull();
    expect(getAllergenDeclarationStatus(mapped.allergenDeclaration)).toBe('UNDECLARED');
  });
});
