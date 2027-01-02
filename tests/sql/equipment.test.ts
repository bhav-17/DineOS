import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { describe, expect, it } from 'vitest';
import { buildRestaurant, buildStaffMember, fixtureId } from '../fixtures/factories';
import { rows, rpc, setupSchema, type Db } from './setup';

const owner = buildStaffMember();
const otherRestaurantOwner = buildStaffMember({}, 2);
const manager = buildStaffMember({
  role: 'MANAGER',
  id: fixtureId('member', 1, 2),
  user_id: fixtureId('profile', 1, 2),
});
const waiter = buildStaffMember({
  role: 'WAITER',
  id: fixtureId('member', 1, 3),
  user_id: fixtureId('profile', 1, 3),
});
const suspended = buildStaffMember({
  role: 'WAITER',
  status: 'SUSPENDED',
  id: fixtureId('member', 1, 4),
  user_id: fixtureId('profile', 1, 4),
});

async function setupEquipment(db: Db) {
  await setupSchema(db);
  await db.exec(readFileSync('supabase/migrations/00051_equipment_maintenance.sql', 'utf8'));

  for (const r of [buildRestaurant({ timezone: 'Asia/Kolkata' }), buildRestaurant({}, 2)]) {
    await rows(
      db,
      'INSERT INTO restaurants(id, slug, name, address, phone, timezone) VALUES ($1,$2,$3,$4,$5,$6)',
      [r.id, r.slug, r.name, r.address, r.phone, r.timezone]
    );
  }

  for (const m of [owner, otherRestaurantOwner, manager, waiter, suspended]) {
    await rows(db, 'INSERT INTO auth.users(id) VALUES ($1)', [m.user_id]);
    await rows(db, 'INSERT INTO profiles(id, full_name) VALUES ($1,$2)', [
      m.user_id,
      `Test ${m.role}`,
    ]);
    await rows(
      db,
      'INSERT INTO restaurant_members(id, restaurant_id, user_id, role, status) VALUES ($1,$2,$3,$4,$5)',
      [m.id, m.restaurant_id, m.user_id, m.role, m.status]
    );
  }
}

describe('equipment maintenance SQL & RPCs', () => {
  it('enforces permissions, tracks overdue/upcoming/history, and preserves history on deactivation', async () => {
    const db = new PGlite({ extensions: { pgcrypto } });
    await setupEquipment(db);

    // Non-manager cannot register equipment
    await expect(
      rpc(db, 'rpc_save_equipment', [
        waiter.restaurant_id,
        waiter.id,
        null,
        'Walk-in Fridge',
        'REFRIGERATION',
        'FRIDGE-01',
        '2025-05-01',
        'OPERATIONAL',
        true,
        '',
      ])
    ).rejects.toThrow('Manager access required');

    // Manager registers equipment
    const eq = await rpc(db, 'rpc_save_equipment', [
      manager.restaurant_id,
      manager.id,
      null,
      'Walk-in Fridge',
      'REFRIGERATION',
      'FRIDGE-01',
      '2025-05-01',
      'OPERATIONAL',
      true,
      'Main kitchen chiller',
    ]);
    expect(eq.identifier).toBe('FRIDGE-01');

    // Omitting purchase_date preserves existing value; explicit clear sets it to NULL
    const preservedEq = await rpc(db, 'rpc_save_equipment', [
      manager.restaurant_id,
      manager.id,
      eq.id,
      'Walk-in Fridge Updated',
      null,
      null,
      null,
      null,
      null,
      null,
      false,
    ]);
    expect(preservedEq.purchaseDate).toBe('2025-05-01');

    const clearedEq = await rpc(db, 'rpc_save_equipment', [
      manager.restaurant_id,
      manager.id,
      eq.id,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      true,
    ]);
    expect(clearedEq.purchaseDate).toBeNull();

    // Duplicate identifier rejected
    await expect(
      rpc(db, 'rpc_save_equipment', [
        manager.restaurant_id,
        manager.id,
        null,
        'Another Fridge',
        'REFRIGERATION',
        'fridge-01',
        null,
        'OPERATIONAL',
        true,
        '',
      ])
    ).rejects.toThrow('identifier already exists');

    // Cannot assign maintenance to suspended or cross-restaurant staff
    await expect(
      rpc(db, 'rpc_create_maintenance_record', [
        manager.restaurant_id,
        manager.id,
        eq.id,
        'SCHEDULED',
        '2020-01-01',
        null,
        'Past due service',
        suspended.id,
      ])
    ).rejects.toThrow('Active responsible staff member not found');

    // Schedule an overdue maintenance record and an upcoming one
    const overdueRec = await rpc(db, 'rpc_create_maintenance_record', [
      manager.restaurant_id,
      manager.id,
      eq.id,
      'SCHEDULED',
      '2020-01-01',
      null,
      'Condenser coil cleaning',
      waiter.id,
    ]);
    expect(overdueRec.status).toBe('SCHEDULED');

    const upcomingRec = await rpc(db, 'rpc_create_maintenance_record', [
      manager.restaurant_id,
      manager.id,
      eq.id,
      'SCHEDULED',
      '2099-01-01',
      null,
      'Annual compressor check',
      waiter.id,
    ]);
    expect(upcomingRec.status).toBe('SCHEDULED');

    const ws1 = await rpc(db, 'rpc_list_equipment_workspace', [
      manager.restaurant_id,
      manager.id,
      true,
    ]);
    expect(ws1.records).toHaveLength(2);
    expect(ws1.records[0].isOverdue).toBe(true);
    expect(ws1.records[1].isOverdue).toBe(false);

    // Complete the overdue record while explicitly clearing responsible_member_id
    const completed = await rpc(db, 'rpc_update_maintenance_record', [
      manager.restaurant_id,
      manager.id,
      overdueRec.id,
      'COMPLETE',
      '2027-01-01',
      null,
      null,
      true,
    ]);
    expect(completed.status).toBe('COMPLETED');
    expect(completed.responsibleMemberId).toBeNull();
    expect(completed.completedAt).toBeTruthy();

    // Completing another record while omitting responsible_member_id preserves it
    const completedPreserved = await rpc(db, 'rpc_update_maintenance_record', [
      manager.restaurant_id,
      manager.id,
      upcomingRec.id,
      'COMPLETE',
      '2027-01-02',
      null,
      null,
      false,
    ]);
    expect(completedPreserved.status).toBe('COMPLETED');
    expect(completedPreserved.responsibleMemberId).toBe(waiter.id);

    // Deactivate equipment without deleting service history
    const deactivated = await rpc(db, 'rpc_save_equipment', [
      manager.restaurant_id,
      manager.id,
      eq.id,
      null,
      null,
      null,
      null,
      'DECOMMISSIONED',
      false,
      null,
    ]);
    expect(deactivated.isActive).toBe(false);

    // New maintenance on deactivated equipment is blocked
    await expect(
      rpc(db, 'rpc_create_maintenance_record', [
        manager.restaurant_id,
        manager.id,
        eq.id,
        'SCHEDULED',
        '2099-02-01',
        null,
        'Should fail',
        null,
      ])
    ).rejects.toThrow('Deactivated equipment cannot accept new maintenance records');

    // Service history is preserved
    const ws2 = await rpc(db, 'rpc_list_equipment_workspace', [
      manager.restaurant_id,
      manager.id,
      true,
    ]);
    expect(ws2.records).toHaveLength(2);

    // Cross-restaurant tenant cannot access equipment
    await expect(
      rpc(db, 'rpc_create_maintenance_record', [
        otherRestaurantOwner.restaurant_id,
        otherRestaurantOwner.id,
        eq.id,
        'SCHEDULED',
        '2099-02-01',
        null,
        'Cross tenant',
        null,
      ])
    ).rejects.toThrow('Equipment item not found');
  }, 15000);
});
