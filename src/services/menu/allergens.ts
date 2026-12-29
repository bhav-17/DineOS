export const SUPPORTED_ALLERGENS = [
  'GLUTEN',
  'DAIRY',
  'EGGS',
  'PEANUTS',
  'TREE_NUTS',
  'SOY',
  'FISH',
  'SHELLFISH',
  'SESAME',
  'MUSTARD',
  'CELERY',
  'SULPHITES',
  'LUPIN',
  'MOLLUSCS',
] as const;

export type AllergenCode = (typeof SUPPORTED_ALLERGENS)[number];

export const ALLERGEN_LABELS: Record<AllergenCode, string> = {
  GLUTEN: 'Gluten',
  DAIRY: 'Dairy / Milk',
  EGGS: 'Eggs',
  PEANUTS: 'Peanuts',
  TREE_NUTS: 'Tree nuts',
  SOY: 'Soy',
  FISH: 'Fish',
  SHELLFISH: 'Shellfish',
  SESAME: 'Sesame',
  MUSTARD: 'Mustard',
  CELERY: 'Celery',
  SULPHITES: 'Sulphites',
  LUPIN: 'Lupin',
  MOLLUSCS: 'Molluscs',
};

export const SUPPORTED_DIETARY_TAGS = [
  'GLUTEN_FREE',
  'DAIRY_FREE',
  'NUT_FREE',
  'SOY_FREE',
  'HALAL',
  'KOSHER',
  'JAIN',
  'KETO',
  'LOW_SPICE',
  'SPICY',
] as const;

export type DietaryTagCode = (typeof SUPPORTED_DIETARY_TAGS)[number];

export const DIETARY_TAG_LABELS: Record<DietaryTagCode, string> = {
  GLUTEN_FREE: 'Gluten-free',
  DAIRY_FREE: 'Dairy-free',
  NUT_FREE: 'Nut-free',
  SOY_FREE: 'Soy-free',
  HALAL: 'Halal',
  KOSHER: 'Kosher',
  JAIN: 'Jain',
  KETO: 'Keto',
  LOW_SPICE: 'Mild / Low spice',
  SPICY: 'Spicy',
};

export const ALLERGEN_NOTES_MAX_LENGTH = 300;

export const ALLERGEN_SAFETY_DISCLAIMER =
  'Allergen and dietary information is provided by the restaurant as a declaration only and does not guarantee that cross-contamination cannot occur. Please inform staff of severe allergies before ordering.';

/**
 * Structured restaurant-provided allergen declaration for a menu item.
 * `null` (or unreviewed empty lists) means information has NOT been declared
 * and must NEVER be interpreted as allergen-free.
 */
export interface AllergenDeclaration {
  contains: AllergenCode[];
  mayContain: AllergenCode[];
  reviewed: boolean;
  notes?: string | null;
}

export type AllergenDeclarationStatus =
  | 'UNDECLARED'
  | 'DECLARED_UNREVIEWED'
  | 'DECLARED'
  | 'NO_LISTED_ALLERGENS';

const ALLERGEN_SET: ReadonlySet<string> = new Set(SUPPORTED_ALLERGENS);
const DIETARY_TAG_SET: ReadonlySet<string> = new Set(SUPPORTED_DIETARY_TAGS);
const ALLOWED_DECLARATION_KEYS: ReadonlySet<string> = new Set([
  'contains',
  'mayContain',
  'reviewed',
  'notes',
]);

/** Dietary tags that directly conflict with a declared `contains` or `mayContain` allergen. */
const DIETARY_TAG_CONFLICTS: ReadonlyArray<{
  tag: DietaryTagCode;
  allergens: readonly AllergenCode[];
}> = [
  { tag: 'GLUTEN_FREE', allergens: ['GLUTEN'] },
  { tag: 'DAIRY_FREE', allergens: ['DAIRY'] },
  { tag: 'NUT_FREE', allergens: ['PEANUTS', 'TREE_NUTS'] },
  { tag: 'SOY_FREE', allergens: ['SOY'] },
];

export function isAllergenCode(value: unknown): value is AllergenCode {
  return typeof value === 'string' && ALLERGEN_SET.has(value);
}

export function isDietaryTagCode(value: unknown): value is DietaryTagCode {
  return typeof value === 'string' && DIETARY_TAG_SET.has(value);
}

export function getAllergenLabel(code: AllergenCode): string {
  return ALLERGEN_LABELS[code];
}

export function getDietaryTagLabel(code: DietaryTagCode): string {
  return DIETARY_TAG_LABELS[code];
}

export function getAllergenDeclarationStatus(
  declaration: AllergenDeclaration | null | undefined
): AllergenDeclarationStatus {
  if (!declaration) return 'UNDECLARED';
  if (declaration.contains.length > 0 || declaration.mayContain.length > 0) {
    return declaration.reviewed === true ? 'DECLARED' : 'DECLARED_UNREVIEWED';
  }
  if (declaration.reviewed === true) {
    return 'NO_LISTED_ALLERGENS';
  }
  return 'UNDECLARED';
}

export function validateDietaryTags(
  value: unknown
): { valid: true; tags: DietaryTagCode[] } | { valid: false; error: string } {
  if (!Array.isArray(value)) {
    return { valid: false, error: 'Dietary tags must be an array.' };
  }
  if (value.length > SUPPORTED_DIETARY_TAGS.length) {
    return { valid: false, error: 'Too many dietary tags provided.' };
  }
  const seen = new Set<string>();
  const tags: DietaryTagCode[] = [];
  for (const entry of value) {
    if (!isDietaryTagCode(entry)) {
      return { valid: false, error: `Unsupported dietary tag: ${String(entry)}` };
    }
    if (seen.has(entry)) {
      return { valid: false, error: `Duplicate dietary tag: ${getDietaryTagLabel(entry)}` };
    }
    seen.add(entry);
    tags.push(entry);
  }
  return { valid: true, tags };
}

export function validateAllergenDeclaration(
  value: unknown
):
  | { valid: true; declaration: AllergenDeclaration | null }
  | { valid: false; error: string } {
  if (value === null) {
    return { valid: true, declaration: null };
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { valid: false, error: 'Allergen declaration must be an object or null.' };
  }
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!ALLOWED_DECLARATION_KEYS.has(key)) {
      return { valid: false, error: `Unexpected allergen declaration field: ${key}` };
    }
  }

  if (!Array.isArray(record.contains) || !Array.isArray(record.mayContain)) {
    return {
      valid: false,
      error: 'Allergen declaration must include contains and mayContain arrays.',
    };
  }
  if (typeof record.reviewed !== 'boolean') {
    return {
      valid: false,
      error: 'Allergen declaration must specify whether it has been reviewed.',
    };
  }

  const contains: AllergenCode[] = [];
  const containsSet = new Set<AllergenCode>();
  for (const code of record.contains) {
    if (!isAllergenCode(code)) {
      return { valid: false, error: `Unsupported allergen code: ${String(code)}` };
    }
    if (containsSet.has(code)) {
      return {
        valid: false,
        error: `Duplicate allergen in contains list: ${getAllergenLabel(code)}`,
      };
    }
    containsSet.add(code);
    contains.push(code);
  }

  const mayContain: AllergenCode[] = [];
  const mayContainSet = new Set<AllergenCode>();
  for (const code of record.mayContain) {
    if (!isAllergenCode(code)) {
      return { valid: false, error: `Unsupported allergen code: ${String(code)}` };
    }
    if (mayContainSet.has(code)) {
      return {
        valid: false,
        error: `Duplicate allergen in may contain list: ${getAllergenLabel(code)}`,
      };
    }
    if (containsSet.has(code)) {
      return {
        valid: false,
        error: `${getAllergenLabel(code)} cannot be listed under both "contains" and "may contain".`,
      };
    }
    mayContainSet.add(code);
    mayContain.push(code);
  }

  let notes: string | null = null;
  if (record.notes !== undefined && record.notes !== null) {
    if (typeof record.notes !== 'string') {
      return { valid: false, error: 'Allergen notes must be a string.' };
    }
    const trimmed = record.notes.trim();
    if (trimmed.length > ALLERGEN_NOTES_MAX_LENGTH) {
      return {
        valid: false,
        error: `Allergen notes must not exceed ${ALLERGEN_NOTES_MAX_LENGTH} characters.`,
      };
    }
    notes = trimmed.length > 0 ? trimmed : null;
  }

  if (contains.length === 0 && mayContain.length === 0 && !record.reviewed) {
    return {
      valid: false,
      error:
        'Confirm that this item has been reviewed for listed allergens, select allergens, or clear the declaration to leave it undeclared.',
    };
  }

  return {
    valid: true,
    declaration: {
      contains,
      mayContain,
      reviewed: record.reviewed,
      notes,
    },
  };
}

export function validateDietaryAndAllergens(
  dietaryTags: readonly DietaryTagCode[],
  declaration: AllergenDeclaration | null | undefined
): { valid: true } | { valid: false; error: string } {
  if (
    !declaration ||
    (declaration.contains.length === 0 && declaration.mayContain.length === 0)
  ) {
    return { valid: true };
  }
  const tagSet = new Set(dietaryTags);
  const containsSet = new Set(declaration.contains);
  const mayContainSet = new Set(declaration.mayContain);
  for (const rule of DIETARY_TAG_CONFLICTS) {
    if (!tagSet.has(rule.tag)) continue;
    const inContains = rule.allergens.find((code) => containsSet.has(code));
    if (inContains) {
      return {
        valid: false,
        error: `${getDietaryTagLabel(rule.tag)} cannot be selected when the item is declared to contain ${getAllergenLabel(inContains)}.`,
      };
    }
    const inMayContain = rule.allergens.find((code) => mayContainSet.has(code));
    if (inMayContain) {
      return {
        valid: false,
        error: `${getDietaryTagLabel(rule.tag)} cannot be selected when the item is declared as "may contain" ${getAllergenLabel(inMayContain)}.`,
      };
    }
  }
  return { valid: true };
}
