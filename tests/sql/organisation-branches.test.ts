import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { one, rows, rpc } from './setup';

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

const db = new PGlite({ extensions: { pgcrypto } });
const suffix = randomUUID().slice(0, 8);
let ownerId: string;
let managerId: string;
let newOwnerId: string;
let firstBranchId: string;
let organisationId: string;
let secondBranchId: string;

async function createUser(label: string): Promise<string> {
  const userId = randomUUID();
  await rows(db, 'INSERT INTO auth.users (id) VALUES ($1)', [userId]);
  await rows(db, 'INSERT INTO public.profiles (id, full_name, email) VALUES ($1, $2, $3)', [
    userId,
    label,
    `${label.toLowerCase()}-${suffix}@example.test`,
  ]);
  return userId;
}

function applyMigration(relativePath: string) {
  return db.exec(readFileSync(path.resolve(__dirname, '../..', relativePath), 'utf8'));
}

beforeAll(async () => {
  await db.exec(BOOTSTRAP);
  await applyMigration('supabase/migrations/00002_restroos_production_schema_and_rls.sql');
  await applyMigration('supabase/migrations/00003_supabase_rpc_functions.sql');

  ownerId = await createUser('Owner');
  managerId = await createUser('Manager');
  newOwnerId = await createUser('NewOwner');

  firstBranchId = (
    await one(
      db,
      `INSERT INTO public.restaurants (slug, name, address, phone)
       VALUES ($1, 'First Branch', '1 Market Road', '9999999999') RETURNING id`,
      [`first-branch-${suffix}`]
    )
  ).id as string;

  await rows(
    db,
    `INSERT INTO public.restaurant_members (restaurant_id, user_id, role, status)
     VALUES ($1, $2, 'OWNER', 'ACTIVE'), ($1, $3, 'MANAGER', 'ACTIVE')`,
    [firstBranchId, ownerId, managerId]
  );

  // Applied twice to prove the pending migration is idempotent, including
  // the organisation backfill.
  await applyMigration('docs/pending-migrations/organisation_branches.sql');
  await applyMigration('docs/pending-migrations/organisation_branches.sql');

  const branch = await one(
    db,
    'SELECT organisation_id FROM public.restaurants WHERE id = $1',
    [firstBranchId]
  );
  organisationId = branch.organisation_id as string;
}, 60_000);

afterAll(async () => {
  await db.close();
});

describe('organisation branches pending migration (PGlite)', () => {
  it('backfills an organisation owned by the earliest active owner', async () => {
    expect(organisationId).toBeTruthy();
    const organisation = await one(db, 'SELECT * FROM public.organisations WHERE id = $1', [
      organisationId,
    ]);
    expect(organisation.owner_user_id).toBe(ownerId);
    expect(organisation.slug).toBe(`first-branch-${suffix}`);
    const count = await one(db, 'SELECT COUNT(*)::int AS total FROM public.organisations');
    expect(count.total).toBe(1);
  });

  it('lets only the organisation owner add a branch', async () => {
    await expect(
      rpc(db, 'rpc_create_organisation_branch', [
        organisationId,
        managerId,
        `second-branch-${suffix}`,
        'Second Branch',
        '2 Market Road',
        '8888888888',
        '',
        'INR',
        'Asia/Kolkata',
        'CAFE',
        null,
        null,
      ])
    ).rejects.toThrow(/Only the organisation owner/);
  });

  it('creates an independent branch with only the owner as a member', async () => {
    const result = await rpc(db, 'rpc_create_organisation_branch', [
      organisationId,
      ownerId,
      `second-branch-${suffix}`,
      'Second Branch',
      '2 Market Road',
      '8888888888',
      '',
      'INR',
      'Asia/Kolkata',
      'CAFE',
      JSON.stringify({ mon: '08:00-22:00' }),
      null,
    ]);
    secondBranchId = result.branch.id as string;
    expect(result.branch.organisation_id).toBe(organisationId);
    expect(result.branch.opening_hours.mon).toBe('08:00-22:00');

    const members = await rows(
      db,
      `SELECT user_id, role FROM public.restaurant_members
       WHERE restaurant_id = $1 AND status = 'ACTIVE'`,
      [secondBranchId]
    );
    expect(members).toHaveLength(1);
    expect(members[0].user_id).toBe(ownerId);
    expect(members[0].role).toBe('OWNER');

    // The manager assigned to the first branch has no access to the second.
    const managerBranches = await rows(
      db,
      `SELECT restaurant_id FROM public.restaurant_members
       WHERE user_id = $1 AND status = 'ACTIVE'`,
      [managerId]
    );
    expect(managerBranches.map((row) => row.restaurant_id)).toEqual([firstBranchId]);
  });

  it('rejects a branch slug that is already taken', async () => {
    await expect(
      rpc(db, 'rpc_create_organisation_branch', [
        organisationId,
        ownerId,
        `first-branch-${suffix}`,
        'Copycat Branch',
        '3 Market Road',
        '7777777777',
        '',
        'INR',
        'Asia/Kolkata',
        'DINE_IN',
        null,
        null,
      ])
    ).rejects.toThrow(/already taken/);
  });

  it('keeps orders and menu data scoped to their branch', async () => {
    const categoryId = (
      await one(
        db,
        `INSERT INTO public.menu_categories (restaurant_id, name)
         VALUES ($1, 'Mains') RETURNING id`,
        [firstBranchId]
      )
    ).id as string;
    await rows(
      db,
      `INSERT INTO public.menu_items (restaurant_id, category_id, name, price_paise)
       VALUES ($1, $2, 'First Branch Burger', 19900)`,
      [firstBranchId, categoryId]
    );
    await rows(
      db,
      `INSERT INTO public.orders
         (restaurant_id, order_number, subtotal_paise, total_amount_paise)
       VALUES ($1, 101, 19900, 19900), ($2, 101, 9900, 9900)`,
      [firstBranchId, secondBranchId]
    );

    const secondMenu = await rows(
      db,
      'SELECT id FROM public.menu_items WHERE restaurant_id = $1',
      [secondBranchId]
    );
    expect(secondMenu).toHaveLength(0);

    const totals = await rows(
      db,
      `SELECT restaurant_id, SUM(total_amount_paise)::int AS total
       FROM public.orders
       WHERE restaurant_id IN ($1, $2)
       GROUP BY restaurant_id`,
      [firstBranchId, secondBranchId]
    );
    const byBranch = new Map(totals.map((row) => [row.restaurant_id, row.total]));
    expect(byBranch.get(firstBranchId)).toBe(19900);
    expect(byBranch.get(secondBranchId)).toBe(9900);
  });

  it('blocks deactivation while a dining session is active', async () => {
    const tableId = (
      await one(
        db,
        `INSERT INTO public.restaurant_tables (restaurant_id, table_number, qr_token)
         VALUES ($1, 'T1', $2) RETURNING id`,
        [secondBranchId, `qr-${suffix}`]
      )
    ).id as string;
    const sessionId = (
      await one(
        db,
        `INSERT INTO public.table_sessions (restaurant_id, table_id, status)
         VALUES ($1, $2, 'ACTIVE') RETURNING id`,
        [secondBranchId, tableId]
      )
    ).id as string;

    await expect(
      rpc(db, 'rpc_set_branch_active', [organisationId, ownerId, secondBranchId, false, null])
    ).rejects.toThrow(/active dining sessions/);

    await rows(db, "UPDATE public.table_sessions SET status = 'CLOSED' WHERE id = $1", [
      sessionId,
    ]);
    const deactivated = await rpc(db, 'rpc_set_branch_active', [
      organisationId,
      ownerId,
      secondBranchId,
      false,
      null,
    ]);
    expect(deactivated.is_active).toBe(false);

    const reactivated = await rpc(db, 'rpc_set_branch_active', [
      organisationId,
      ownerId,
      secondBranchId,
      true,
      null,
    ]);
    expect(reactivated.is_active).toBe(true);
  });

  it('refuses to deactivate the last active branch', async () => {
    await rpc(db, 'rpc_set_branch_active', [organisationId, ownerId, secondBranchId, false, null]);
    await expect(
      rpc(db, 'rpc_set_branch_active', [organisationId, ownerId, firstBranchId, false, null])
    ).rejects.toThrow(/last active branch/);
    await rpc(db, 'rpc_set_branch_active', [organisationId, ownerId, secondBranchId, true, null]);
  });

  it('transfers ownership across every branch and demotes the old owner', async () => {
    await expect(
      rpc(db, 'rpc_transfer_organisation_ownership', [
        organisationId,
        managerId,
        newOwnerId,
        null,
      ])
    ).rejects.toThrow(/Only the organisation owner/);

    const organisation = await rpc(db, 'rpc_transfer_organisation_ownership', [
      organisationId,
      ownerId,
      newOwnerId,
      null,
    ]);
    expect(organisation.owner_user_id).toBe(newOwnerId);

    const memberships = await rows(
      db,
      `SELECT restaurant_id, user_id, role FROM public.restaurant_members
       WHERE restaurant_id IN ($1, $2) AND status = 'ACTIVE' AND user_id IN ($3, $4)
       ORDER BY restaurant_id, user_id`,
      [firstBranchId, secondBranchId, ownerId, newOwnerId]
    );
    const roleFor = (branchId: string, userId: string) =>
      memberships.find((row) => row.restaurant_id === branchId && row.user_id === userId)?.role;
    expect(roleFor(firstBranchId, newOwnerId)).toBe('OWNER');
    expect(roleFor(secondBranchId, newOwnerId)).toBe('OWNER');
    expect(roleFor(firstBranchId, ownerId)).toBe('MANAGER');
    expect(roleFor(secondBranchId, ownerId)).toBe('MANAGER');

    // The manager assignment on the first branch is untouched by transfer.
    const manager = await one(
      db,
      `SELECT role FROM public.restaurant_members
       WHERE restaurant_id = $1 AND user_id = $2 AND status = 'ACTIVE'`,
      [firstBranchId, managerId]
    );
    expect(manager.role).toBe('MANAGER');
  });

  it('creates an organisation for a new registration', async () => {
    const registrantId = await createUser('Registrant');
    const result = await rpc(db, 'rpc_create_restaurant_with_owner', [
      registrantId,
      `registrant-${suffix}@example.test`,
      'Registrant',
      '6666666666',
      `fresh-restaurant-${suffix}`,
      'Fresh Restaurant',
      '9 Market Road',
      '',
      'INR',
      'Asia/Kolkata',
      'DINE_IN',
      5,
      0,
      null,
    ]);
    expect(result.organisation.owner_user_id).toBe(registrantId);
    expect(result.restaurant.organisation_id).toBe(result.organisation.id);
  });
});
