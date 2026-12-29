import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { ActiveMembershipContext } from '@/lib/auth/session';
import { PERMISSIONS } from '@/lib/permissions/rbac';
import { type Db, one, rows } from './setup';

const MIGRATION_PATH = path.resolve(
  __dirname,
  '../../supabase/migrations/00029_atomic_alert_assignment.sql'
);

export async function setupAlertAssignmentSchema(db: Db) {
  const sql = readFileSync(MIGRATION_PATH, 'utf8');
  await db.exec(sql);
  // Apply twice to prove migration idempotency.
  await db.exec(sql);
}

export interface AlertFixture {
  restaurantId: string;
  otherRestaurantId: string;
  manager: ActiveMembershipContext;
  waiter1: ActiveMembershipContext;
  waiter2: ActiveMembershipContext;
  kitchen: ActiveMembershipContext;
  suspendedMemberId: string;
  suspendedUserId: string;
  otherTenantMemberId: string;
  otherTenantUserId: string;
  createAlert: (opts?: {
    restaurantId?: string;
    type?: string;
    status?: 'OPEN' | 'ACKNOWLEDGED' | 'RESOLVED';
    assignedTo?: string | null;
  }) => Promise<string>;
  getAlert: (alertId: string) => Promise<Record<string, unknown>>;
  getAuditLogs: (alertId: string) => Promise<Array<Record<string, unknown>>>;
}

export async function seedAlertFixture(db: Db): Promise<AlertFixture> {
  const restaurantId = (
    await one(
      db,
      "INSERT INTO restaurants (slug, name, address, phone) VALUES ($1, 'Alert A', '1 Main St', '111') RETURNING id",
      [`alert-a-${randomUUID()}`]
    )
  ).id as string;
  const otherRestaurantId = (
    await one(
      db,
      "INSERT INTO restaurants (slug, name, address, phone) VALUES ($1, 'Alert B', '2 Main St', '222') RETURNING id",
      [`alert-b-${randomUUID()}`]
    )
  ).id as string;

  const createMember = async (
    restId: string,
    role: 'OWNER' | 'MANAGER' | 'WAITER' | 'KITCHEN',
    fullName: string,
    status: 'ACTIVE' | 'SUSPENDED' = 'ACTIVE'
  ): Promise<ActiveMembershipContext> => {
    const userId = randomUUID();
    await rows(db, 'INSERT INTO auth.users (id) VALUES ($1)', [userId]);
    await rows(db, 'INSERT INTO profiles (id, full_name) VALUES ($1, $2)', [
      userId,
      fullName,
    ]);
    const memberId = (
      await one(
        db,
        `INSERT INTO restaurant_members (user_id, restaurant_id, role, status)
         VALUES ($1, $2, $3, $4) RETURNING id`,
        [userId, restId, role, status]
      )
    ).id as string;

    return {
      memberId,
      restaurantId: restId,
      restaurantSlug: 'alert-test',
      restaurantName: 'Alert Test',
      userId,
      fullName,
      email: `${role.toLowerCase()}@example.test`,
      role,
      status,
      permissions:
        role === 'KITCHEN'
          ? [PERMISSIONS.ORDERS_VIEW]
          : [PERMISSIONS.ALERTS_MANAGE, PERMISSIONS.ORDERS_VIEW],
      authMethod: 'SUPABASE',
    };
  };

  const manager = await createMember(restaurantId, 'MANAGER', 'Meera Manager');
  const waiter1 = await createMember(restaurantId, 'WAITER', 'Ravi Waiter');
  const waiter2 = await createMember(restaurantId, 'WAITER', 'Sita Waiter');
  const kitchen = await createMember(restaurantId, 'KITCHEN', 'Kiran Kitchen');
  const suspended = await createMember(
    restaurantId,
    'WAITER',
    'Suspended Waiter',
    'SUSPENDED'
  );
  const otherTenant = await createMember(
    otherRestaurantId,
    'MANAGER',
    'Other Manager'
  );

  return {
    restaurantId,
    otherRestaurantId,
    manager,
    waiter1,
    waiter2,
    kitchen,
    suspendedMemberId: suspended.memberId,
    suspendedUserId: suspended.userId,
    otherTenantMemberId: otherTenant.memberId,
    otherTenantUserId: otherTenant.userId,
    createAlert: async (opts = {}) => {
      const id = (
        await one(
          db,
          `INSERT INTO alerts (restaurant_id, type, priority, status, title, description, assigned_to)
           VALUES ($1, $2, 'HIGH', $3, 'Call waiter', 'Table needs help', $4)
           RETURNING id`,
          [
            opts.restaurantId ?? restaurantId,
            opts.type ?? 'CALL_WAITER',
            opts.status ?? 'OPEN',
            opts.assignedTo ?? null,
          ]
        )
      ).id as string;
      return id;
    },
    getAlert: async (alertId: string) =>
      (await one(db, 'SELECT * FROM alerts WHERE id = $1', [alertId])) as Record<
        string,
        unknown
      >,
    getAuditLogs: async (alertId: string) =>
      (await rows(
        db,
        `SELECT * FROM staff_audit_logs
         WHERE entity_type = 'alert' AND entity_id = $1 AND action = 'ALERT_ASSIGNED'
         ORDER BY created_at ASC`,
        [alertId]
      )) as Array<Record<string, unknown>>,
  };
}
