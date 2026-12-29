import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const db = new PGlite();
const restaurantId = randomUUID();
const existingItemId = randomUUID();

beforeAll(async () => {
  await db.exec(`
    CREATE TABLE public.restaurants (id UUID PRIMARY KEY);
    CREATE TABLE public.menu_items (
      id UUID PRIMARY KEY,
      restaurant_id UUID NOT NULL REFERENCES public.restaurants(id),
      name TEXT NOT NULL,
      is_archived BOOLEAN NOT NULL DEFAULT false
    );
  `);
  await db.query('INSERT INTO public.restaurants (id) VALUES ($1)', [restaurantId]);
  await db.query(
    'INSERT INTO public.menu_items (id, restaurant_id, name) VALUES ($1, $2, $3)',
    [existingItemId, restaurantId, 'Legacy Curry']
  );
  await db.exec(
    readFileSync('supabase/migrations/00029_menu_dietary_tags_and_allergens.sql', 'utf8')
  );
}, 30_000);

afterAll(() => db.close());

describe('menu dietary tags and allergen declarations migration', () => {
  it('backfills existing menu items as undeclared (never allergen-free)', async () => {
    const res = await db.query<{
      dietary_tags: unknown;
      allergen_declaration: unknown;
    }>('SELECT dietary_tags, allergen_declaration FROM public.menu_items WHERE id = $1', [
      existingItemId,
    ]);
    expect(res.rows[0]).toEqual({
      dietary_tags: [],
      allergen_declaration: null,
    });
  });

  it('stores valid dietary tags and distinguishes contains vs mayContain', async () => {
    const itemId = randomUUID();
    await db.query(
      `INSERT INTO public.menu_items (id, restaurant_id, name, dietary_tags, allergen_declaration)
       VALUES ($1, $2, $3, $4::jsonb, $5::jsonb)`,
      [
        itemId,
        restaurantId,
        'Paneer Tikka',
        JSON.stringify(['GLUTEN_FREE', 'JAIN']),
        JSON.stringify({
          contains: ['DAIRY'],
          mayContain: ['TREE_NUTS'],
          reviewed: true,
          notes: 'Cooked in tandoor shared with breads.',
        }),
      ]
    );
    const res = await db.query<{
      dietary_tags: string[];
      allergen_declaration: {
        contains: string[];
        mayContain: string[];
        reviewed: boolean;
        notes: string;
      };
    }>('SELECT dietary_tags, allergen_declaration FROM public.menu_items WHERE id = $1', [
      itemId,
    ]);
    expect(res.rows[0].dietary_tags).toEqual(['GLUTEN_FREE', 'JAIN']);
    expect(res.rows[0].allergen_declaration).toEqual({
      contains: ['DAIRY'],
      mayContain: ['TREE_NUTS'],
      reviewed: true,
      notes: 'Cooked in tandoor shared with breads.',
    });

    // Clearing returns the item to undeclared
    await db.query(
      `UPDATE public.menu_items
       SET dietary_tags = '[]'::jsonb, allergen_declaration = NULL
       WHERE id = $1`,
      [itemId]
    );
    const cleared = await db.query(
      'SELECT dietary_tags, allergen_declaration FROM public.menu_items WHERE id = $1',
      [itemId]
    );
    expect(cleared.rows[0]).toEqual({
      dietary_tags: [],
      allergen_declaration: null,
    });
  });

  it('accepts a reviewed declaration with no listed allergens', async () => {
    await db.query(
      `INSERT INTO public.menu_items (id, restaurant_id, name, allergen_declaration)
       VALUES ($1, $2, $3, $4::jsonb)`,
      [
        randomUUID(),
        restaurantId,
        'Plain Rice',
        JSON.stringify({ contains: [], mayContain: [], reviewed: true, notes: null }),
      ]
    );
  });

  it('rejects unreviewed empty declarations, overlaps, duplicates, and unsupported codes', async () => {
    const insertInvalid = (tags: unknown, decl: unknown) =>
      db.query(
        `INSERT INTO public.menu_items (id, restaurant_id, name, dietary_tags, allergen_declaration)
         VALUES ($1, $2, $3, $4::jsonb, $5::jsonb)`,
        [randomUUID(), restaurantId, 'Bad Dish', JSON.stringify(tags), JSON.stringify(decl)]
      );

    // Unreviewed empty declaration
    await expect(
      insertInvalid([], { contains: [], mayContain: [], reviewed: false })
    ).rejects.toThrow(/check constraint/i);

    // Overlap between contains and mayContain
    await expect(
      insertInvalid([], { contains: ['PEANUTS'], mayContain: ['PEANUTS'], reviewed: true })
    ).rejects.toThrow(/check constraint/i);

    // Unsupported allergen code
    await expect(
      insertInvalid([], { contains: ['MSG'], mayContain: [], reviewed: true })
    ).rejects.toThrow(/check constraint/i);

    // Duplicate dietary tag
    await expect(insertInvalid(['HALAL', 'HALAL'], null)).rejects.toThrow(/check constraint/i);

    // Unsupported dietary tag
    await expect(insertInvalid(['PALEO'], null)).rejects.toThrow(/check constraint/i);

    // Unexpected field in allergen declaration
    await expect(
      insertInvalid([], { contains: ['SOY'], mayContain: [], reviewed: true, foo: 'bar' })
    ).rejects.toThrow(/check constraint/i);

    // Over-length notes
    await expect(
      insertInvalid([], {
        contains: ['SOY'],
        mayContain: [],
        reviewed: true,
        notes: 'a'.repeat(301),
      })
    ).rejects.toThrow(/check constraint/i);
  });

  it('enforces consistency between free-from dietary tags and both contains and mayContain allergens', async () => {
    const insertConflict = (tag: string, allergen: string, list: 'contains' | 'mayContain') =>
      db.query(
        `INSERT INTO public.menu_items (id, restaurant_id, name, dietary_tags, allergen_declaration)
         VALUES ($1, $2, $3, $4::jsonb, $5::jsonb)`,
        [
          randomUUID(),
          restaurantId,
          'Conflict Dish',
          JSON.stringify([tag]),
          JSON.stringify({
            contains: list === 'contains' ? [allergen] : [],
            mayContain: list === 'mayContain' ? [allergen] : [],
            reviewed: true,
          }),
        ]
      );

    for (const list of ['contains', 'mayContain'] as const) {
      await expect(insertConflict('GLUTEN_FREE', 'GLUTEN', list)).rejects.toThrow(
        /check constraint/i
      );
      await expect(insertConflict('DAIRY_FREE', 'DAIRY', list)).rejects.toThrow(
        /check constraint/i
      );
      await expect(insertConflict('NUT_FREE', 'PEANUTS', list)).rejects.toThrow(
        /check constraint/i
      );
      await expect(insertConflict('NUT_FREE', 'TREE_NUTS', list)).rejects.toThrow(
        /check constraint/i
      );
      await expect(insertConflict('SOY_FREE', 'SOY', list)).rejects.toThrow(
        /check constraint/i
      );
    }

    // Non-conflicting combination remains valid
    await db.query(
      `INSERT INTO public.menu_items (id, restaurant_id, name, dietary_tags, allergen_declaration)
       VALUES ($1, $2, $3, $4::jsonb, $5::jsonb)`,
      [
        randomUUID(),
        restaurantId,
        'Nut-free Curry',
        JSON.stringify(['NUT_FREE']),
        JSON.stringify({ contains: ['DAIRY'], mayContain: ['SESAME'], reviewed: true }),
      ]
    );
  });
});
