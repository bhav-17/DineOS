import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { one, rows, rpc, type Db } from './setup';

const BOOTSTRAP = `
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role BYPASSRLS; END IF;
END $$;
CREATE SCHEMA auth;
CREATE TABLE auth.users (id UUID PRIMARY KEY, email TEXT, raw_user_meta_data JSONB);
CREATE FUNCTION auth.uid() RETURNS UUID LANGUAGE sql
  AS $$ SELECT NULLIF(current_setting('test.uid', true), '')::uuid $$;
CREATE SCHEMA storage;
CREATE TABLE storage.buckets (id TEXT PRIMARY KEY, name TEXT, public BOOLEAN,
  file_size_limit BIGINT, allowed_mime_types TEXT[]);
CREATE TABLE storage.objects (id UUID, bucket_id TEXT, name TEXT, owner UUID);
`;

const MIGRATIONS = [
  'supabase/migrations/00002_restroos_production_schema_and_rls.sql',
  'supabase/migrations/00003_supabase_rpc_functions.sql',
  'supabase/migrations/00017_scheduled_menu_availability.sql',
  'docs/pending-migrations/menu_item_concurrency.sql',
  // Re-run pending migration to verify idempotency.
  'docs/pending-migrations/menu_item_concurrency.sql',
];

async function setupSchema(db: Db) {
  await db.exec(BOOTSTRAP);
  for (const relPath of MIGRATIONS) {
    await db.exec(readFileSync(path.resolve(__dirname, '../..', relPath), 'utf8'));
  }
}

async function seedTenant(db: Db) {
  const restaurantId: string = (
    await one(
      db,
      "INSERT INTO restaurants (slug, name, address, phone) VALUES ($1, 'Concurrency Bistro', 'Main St', '9999999999') RETURNING id",
      [randomUUID()]
    )
  ).id;

  const userId = randomUUID();
  await rows(db, 'INSERT INTO auth.users (id) VALUES ($1)', [userId]);
  await rows(db, "INSERT INTO profiles (id, full_name) VALUES ($1, 'Manager')", [userId]);
  const memberId: string = (
    await one(
      db,
      `INSERT INTO restaurant_members (restaurant_id, user_id, role, status, permissions)
       VALUES ($1, $2, 'MANAGER', 'ACTIVE', '["MENU_MANAGE"]'::jsonb) RETURNING id`,
      [restaurantId, userId]
    )
  ).id;

  const categoryId: string = (
    await one(
      db,
      `INSERT INTO menu_categories (restaurant_id, name, display_order, is_active)
       VALUES ($1, 'Starters', 0, true) RETURNING id`,
      [restaurantId]
    )
  ).id;

  const item = await one(
    db,
    `INSERT INTO menu_items (restaurant_id, category_id, name, price_paise, dietary_type, prep_time_minutes, is_available)
     VALUES ($1, $2, 'Paneer Tikka', 24900, 'VEG', 15, true)
     RETURNING id, updated_at`,
    [restaurantId, categoryId]
  );

  await rows(
    db,
    `INSERT INTO menu_item_customizations (restaurant_id, menu_item_id, group_name, option_type, name, price_delta_paise)
     VALUES ($1, $2, 'Portion', 'VARIANT', 'Regular', 0)`,
    [restaurantId, item.id]
  );

  return {
    restaurantId,
    userId,
    memberId,
    categoryId,
    itemId: item.id as string,
    initialUpdatedAt: (item.updated_at instanceof Date ? item.updated_at.toISOString() : String(item.updated_at)),
  };
}

function callUpdateMenuItem(
  db: Db,
  params: {
    restaurantId: string;
    actorUserId: string;
    actorMemberId: string;
    itemId: string;
    categoryId?: string | null;
    name?: string | null;
    pricePaise?: number | null;
    replaceCustomizations?: boolean;
    customizations?: Array<Record<string, unknown>>;
    expectedUpdatedAt?: string | null;
    availabilityWindows?: Array<Record<string, unknown>> | null;
    updateAvailabilityWindows?: boolean;
  }
) {
  return rpc(db, 'rpc_update_menu_item', [
    params.restaurantId,
    params.actorUserId,
    params.actorMemberId,
    params.itemId,
    params.categoryId ?? null,
    params.name ?? null,
    null,
    false,
    params.pricePaise ?? null,
    null,
    false,
    null,
    null,
    null,
    null,
    null,
    params.replaceCustomizations ?? false,
    params.customizations ?? [],
    null,
    params.expectedUpdatedAt ?? null,
    params.availabilityWindows ?? null,
    params.updateAvailabilityWindows ?? false,
  ]);
}

const db = new PGlite({ extensions: { pgcrypto } });
let tenantA: Awaited<ReturnType<typeof seedTenant>>;
let tenantB: Awaited<ReturnType<typeof seedTenant>>;

beforeAll(async () => {
  await setupSchema(db);
  tenantA = await seedTenant(db);
  tenantB = await seedTenant(db);
}, 60_000);

afterAll(() => db.close());

describe('menu_item_concurrency pending migration (PGlite)', () => {
  it('atomically updates scalars, availability_windows, customizations, and audit logs with strictly newer updated_at', async () => {
    const result = await callUpdateMenuItem(db, {
      restaurantId: tenantA.restaurantId,
      actorUserId: tenantA.userId,
      actorMemberId: tenantA.memberId,
      itemId: tenantA.itemId,
      name: 'Paneer Tikka Classic',
      pricePaise: 27900,
      replaceCustomizations: true,
      customizations: [
        { groupName: 'Portion', optionType: 'VARIANT', name: 'Half', priceDeltaPaise: 0 },
        { groupName: 'Portion', optionType: 'VARIANT', name: 'Full', priceDeltaPaise: 12000 },
      ],
      expectedUpdatedAt: tenantA.initialUpdatedAt,
      availabilityWindows: null,
      updateAvailabilityWindows: true,
    });

    expect(result.item.name).toBe('Paneer Tikka Classic');
    expect(result.item.price_paise).toBe(27900);
    expect(result.item.availability_windows).toBeNull();
    expect(result.customizations).toHaveLength(2);
    expect(Date.parse(result.item.updated_at)).toBeGreaterThanOrEqual(
      Date.parse(tenantA.initialUpdatedAt)
    );
    expect(result.item.updated_at).not.toBe(tenantA.initialUpdatedAt);

    // An intervening update advances the version; a stale customization RPC must fail with 409
    // without touching the newer item or its customizations.
    const newerToken = result.item.updated_at as string;
    const intervening = await callUpdateMenuItem(db, {
      restaurantId: tenantA.restaurantId,
      actorUserId: tenantA.userId,
      actorMemberId: tenantA.memberId,
      itemId: tenantA.itemId,
      name: 'Intervening Special',
      pricePaise: 31900,
      expectedUpdatedAt: newerToken,
    });
    expect(intervening.item.name).toBe('Intervening Special');

    const auditCountBefore = await one(
      db,
      'SELECT COUNT(*)::int AS count FROM staff_audit_logs WHERE restaurant_id = $1 AND entity_id = $2',
      [tenantA.restaurantId, tenantA.itemId]
    );

    await expect(
      callUpdateMenuItem(db, {
        restaurantId: tenantA.restaurantId,
        actorUserId: tenantA.userId,
        actorMemberId: tenantA.memberId,
        itemId: tenantA.itemId,
        name: 'Stale Overwrite Attempt',
        replaceCustomizations: true,
        customizations: [
          { groupName: 'Portion', optionType: 'VARIANT', name: 'Wrong', priceDeltaPaise: 0 },
        ],
        expectedUpdatedAt: newerToken,
      })
    ).rejects.toThrow('RESTRO_ERR:409:');

    const persisted = await one(
      db,
      'SELECT name, price_paise, updated_at FROM menu_items WHERE id = $1',
      [tenantA.itemId]
    );
    expect(persisted.name).toBe('Intervening Special');
    expect(persisted.price_paise).toBe(31900);

    const custRows = await rows(
      db,
      'SELECT name FROM menu_item_customizations WHERE menu_item_id = $1 ORDER BY display_order',
      [tenantA.itemId]
    );
    expect(custRows.map((c) => c.name)).toEqual(['Half', 'Full']);

    const auditCountAfter = await one(
      db,
      'SELECT COUNT(*)::int AS count FROM staff_audit_logs WHERE restaurant_id = $1 AND entity_id = $2',
      [tenantA.restaurantId, tenantA.itemId]
    );
    expect(auditCountAfter.count).toBe(auditCountBefore.count);
  });

  it('rolls back cleanly without bumping updated_at when category validation or availability check fails', async () => {
    const before = await one(
      db,
      'SELECT updated_at, name FROM menu_items WHERE id = $1',
      [tenantA.itemId]
    );
    const beforeIso =
      before.updated_at instanceof Date ? before.updated_at.toISOString() : String(before.updated_at);

    await expect(
      callUpdateMenuItem(db, {
        restaurantId: tenantA.restaurantId,
        actorUserId: tenantA.userId,
        actorMemberId: tenantA.memberId,
        itemId: tenantA.itemId,
        categoryId: tenantB.categoryId,
        name: 'Should Roll Back',
        expectedUpdatedAt: beforeIso,
      })
    ).rejects.toThrow('RESTRO_ERR:404:Target category not found.');

    await expect(
      callUpdateMenuItem(db, {
        restaurantId: tenantA.restaurantId,
        actorUserId: tenantA.userId,
        actorMemberId: tenantA.memberId,
        itemId: tenantA.itemId,
        name: 'Invalid Schedule Rollback',
        replaceCustomizations: true,
        customizations: [
          { groupName: 'Portion', optionType: 'VARIANT', name: 'Lost', priceDeltaPaise: 0 },
        ],
        expectedUpdatedAt: beforeIso,
        availabilityWindows: [],
        updateAvailabilityWindows: true,
      })
    ).rejects.toThrow(/menu_items_availability_windows_valid/);

    const after = await one(
      db,
      'SELECT updated_at, name FROM menu_items WHERE id = $1',
      [tenantA.itemId]
    );
    const afterIso =
      after.updated_at instanceof Date ? after.updated_at.toISOString() : String(after.updated_at);
    expect(afterIso).toBe(beforeIso);
    expect(after.name).toBe(before.name);
  });

  it('enforces tenant isolation and revokes RPC execution from authenticated role', async () => {
    await expect(
      callUpdateMenuItem(db, {
        restaurantId: tenantB.restaurantId,
        actorUserId: tenantB.userId,
        actorMemberId: tenantB.memberId,
        itemId: tenantA.itemId,
        name: 'Cross Tenant Attack',
      })
    ).rejects.toThrow('RESTRO_ERR:404:Menu item not found.');

    await expect(
      db.exec(
        `SET ROLE authenticated; SELECT public.rpc_update_menu_item(
          '00000000-0000-0000-0000-000000000000'::uuid,
          '00000000-0000-0000-0000-000000000000'::uuid,
          '00000000-0000-0000-0000-000000000000'::uuid,
          '00000000-0000-0000-0000-000000000000'::uuid
        );`
      )
    ).rejects.toThrow(/permission denied/);
    await db.exec('RESET ROLE;');
  });
});
