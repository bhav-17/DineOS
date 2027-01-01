import { describe, expect, it } from 'vitest';
import {
  MENU_ITEM_CONFLICT_CODE,
  buildMenuItemConflictError,
  computeNextUpdatedAt,
  isTimestampStrictlyNewer,
} from '@/services/menu/concurrency';
import {
  expectedUpdatedAtSchema,
  menuItemArchiveSchema,
  menuItemUpdateSchema,
} from '@/lib/validations/schemas';
import { MENU_CSV_COLUMNS, previewMenuCsvImport } from '@/services/menu/csv';
import type { MenuItemModel } from '@/types/database';

describe('menu item optimistic concurrency helpers', () => {
  it('advances updated_at strictly past microsecond timestamps and same-millisecond writes', () => {
    const prevMicros = '2027-01-01T08:00:00.999999+00:00';
    const next = computeNextUpdatedAt(prevMicros, Date.parse('2027-01-01T08:00:00.500Z'));
    expect(next).toBe('2027-01-01T08:00:01.000Z');
    expect(isTimestampStrictlyNewer(next, prevMicros)).toBe(true);

    const laterNow = Date.parse('2027-01-01T08:05:00.000Z');
    expect(computeNextUpdatedAt(prevMicros, laterNow)).toBe('2027-01-01T08:05:00.000Z');
  });

  it('validates ISO timestamps including PostgreSQL microsecond offsets', () => {
    expect(expectedUpdatedAtSchema.safeParse('2027-01-01T08:00:00.123456+00:00').success).toBe(true);
    expect(expectedUpdatedAtSchema.safeParse('2027-01-01T08:00:00.123Z').success).toBe(true);
    expect(expectedUpdatedAtSchema.safeParse('not-a-timestamp').success).toBe(false);
    expect(expectedUpdatedAtSchema.safeParse('2027-01-01').success).toBe(false);

    expect(
      menuItemUpdateSchema.safeParse({
        name: 'Updated Dish',
        expectedUpdatedAt: '2027-01-01T08:00:00.123456+00:00',
      }).success
    ).toBe(true);
    expect(
      menuItemArchiveSchema.safeParse({
        expectedUpdatedAt: '2027-01-01T08:00:00.123456+00:00',
      }).success
    ).toBe(true);
  });

  it('builds structured 409 conflict errors for client reconciliation', () => {
    const err = buildMenuItemConflictError({
      expectedUpdatedAt: '2027-01-01T08:00:00.000Z',
      currentUpdatedAt: '2027-01-01T08:01:00.000Z',
      currentItem: { id: 'item-1', name: 'Paneer Tikka', pricePaise: 29900 },
    });
    expect(err.statusCode).toBe(409);
    expect(err.details).toEqual({
      code: MENU_ITEM_CONFLICT_CODE,
      expectedUpdatedAt: '2027-01-01T08:00:00.000Z',
      currentUpdatedAt: '2027-01-01T08:01:00.000Z',
      currentItem: { id: 'item-1', name: 'Paneer Tikka', pricePaise: 29900 },
    });
  });

  it('attaches expectedUpdatedAt to CSV update rows and leaves create rows unversioned', () => {
    const categories = [{ id: '11111111-1111-4111-8111-111111111111', name: 'Starters' }];
    const existing: MenuItemModel = {
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      restaurantId: 'rest-1',
      categoryId: categories[0].id,
      name: 'Paneer Tikka',
      description: null,
      pricePaise: 24900,
      imageUrl: null,
      dietaryType: 'VEG',
      prepTimeMinutes: 15,
      isAvailable: true,
      isPopular: false,
      isRecommended: false,
      isArchived: false,
      createdAt: '2027-01-01T00:00:00.000Z',
      updatedAt: '2027-01-01T08:00:00.123456+00:00',
    };
    const header = MENU_CSV_COLUMNS.join(',');
    const csv = [
      header,
      `${existing.id},Starters,Paneer Tikka,,299,VEG,15,,true,false,false`,
      ',Starters,New Dish,,199,VEG,10,,true,false,false',
    ].join('\n');

    const preview = previewMenuCsvImport(csv, categories, [existing]);
    expect(preview.rows[0].action).toBe('update');
    expect(preview.rows[0].expectedUpdatedAt).toBe('2027-01-01T08:00:00.123456+00:00');
    expect(preview.rows[1].action).toBe('create');
    expect(preview.rows[1].expectedUpdatedAt).toBeUndefined();
  });
});
