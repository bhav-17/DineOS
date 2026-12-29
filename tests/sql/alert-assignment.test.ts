import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type AlertFixture,
  seedAlertFixture,
  setupAlertAssignmentSchema,
} from './alerts';
import { type Db, one, rows, setupSchema } from './setup';

const mocks = vi.hoisted(() => ({ requireSupabaseDb: vi.fn() }));
vi.mock('@/lib/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/db')>()),
  requireSupabaseDb: mocks.requireSupabaseDb,
}));

import { assignAlert } from '@/services/alerts';

// Row locking across connections is tested in tests/integration/alert-assignment-postgres.test.ts.
const db = new PGlite({ extensions: { pgcrypto } });
let fx: AlertFixture;

function createPgliteSupabaseShim(targetDb: Db) {
  return {
    from: (table: string) => ({
      select: () => {
        const filters: Array<[string, string, unknown]> = [];
        const runSelect = async () => {
          const params: unknown[] = [];
          const clauses = filters.map(([op, column, value]) => {
            if (op === 'in') {
              params.push(value);
              return `t.${column} = ANY($${params.length})`;
            }
            params.push(value);
            return `t.${column} = $${params.length}`;
          });
          const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
          const found = await rows(
            targetDb,
            `SELECT to_jsonb(t) AS row FROM ${table} t ${where}`,
            params
          );
          return found.map((r) => r.row);
        };
        const query = {
          eq: (column: string, value: unknown) => {
            filters.push(['eq', column, value]);
            return query;
          },
          in: (column: string, values: unknown[]) => {
            filters.push(['in', column, values]);
            return query;
          },
          maybeSingle: async () => ({
            data: (await runSelect())[0] ?? null,
            error: null,
          }),
          returns: async () => ({
            data: await runSelect(),
            error: null,
          }),
        };
        return query;
      },
    }),
    // Named arguments, matching PostgREST so renamed parameters fail here too.
    rpc: async (fn: string, params: Record<string, unknown>) => {
      const args = Object.keys(params)
        .map((name, i) => `${name} => $${i + 1}`)
        .join(', ');
      try {
        const { result } = await one(
          targetDb,
          `SELECT public.${fn}(${args}) AS result`,
          Object.values(params)
        );
        return { data: result, error: null };
      } catch (error) {
        return { data: null, error };
      }
    },
  };
}

beforeAll(async () => {
  await setupSchema(db);
  await setupAlertAssignmentSchema(db);
  fx = await seedAlertFixture(db);
}, 60_000);

beforeEach(() => {
  mocks.requireSupabaseDb.mockReturnValue(createPgliteSupabaseShim(db));
});

afterAll(async () => {
  await db.close();
});

describe('rpc_assign_alert atomicity and guards (PGlite)', () => {
  it('assigns and reassigns atomically while keeping alert status unchanged and recording audit logs', async () => {
    const alertId = await fx.createAlert({ status: 'OPEN' });

    const assigned = await assignAlert(
      fx.manager,
      alertId,
      { assigneeUserId: fx.waiter1.userId, expectedAssigneeId: null },
      '127.0.0.1'
    );
    expect(assigned.assignedTo).toBe(fx.waiter1.userId);
    expect(assigned.assignedToName).toBe('Ravi Waiter');
    expect(assigned.status).toBe('OPEN');
    expect(assigned.acknowledgedAt).toBeNull();
    expect(assigned.resolvedAt).toBeNull();

    // No-op assignment to the same assignee must not duplicate the audit log.
    const noop = await assignAlert(fx.manager, alertId, {
      assigneeUserId: fx.waiter1.userId,
      expectedAssigneeId: fx.waiter1.userId,
    });
    expect(noop.assignedTo).toBe(fx.waiter1.userId);
    expect(await fx.getAuditLogs(alertId)).toHaveLength(1);

    // Move to ACKNOWLEDGED and verify reassignment preserves it.
    await rows(db, "UPDATE alerts SET status = 'ACKNOWLEDGED' WHERE id = $1", [alertId]);

    const reassigned = await assignAlert(fx.manager, alertId, {
      assigneeUserId: fx.waiter2.userId,
      expectedAssigneeId: fx.waiter1.userId,
    });
    expect(reassigned.assignedTo).toBe(fx.waiter2.userId);
    expect(reassigned.assignedToName).toBe('Sita Waiter');
    expect(reassigned.status).toBe('ACKNOWLEDGED');

    const logs = await fx.getAuditLogs(alertId);
    expect(logs).toHaveLength(2);
    expect(logs[0]).toMatchObject({
      restaurant_id: fx.restaurantId,
      actor_user_id: fx.manager.userId,
      actor_member_id: fx.manager.memberId,
      entity_type: 'alert',
      entity_id: alertId,
      action: 'ALERT_ASSIGNED',
      ip_address: '127.0.0.1',
      metadata: {
        alertId,
        alertType: 'CALL_WAITER',
        previousAssigneeId: null,
        newAssigneeId: fx.waiter1.userId,
        relatedEntityId: null,
      },
    });
    expect(logs[1].metadata).toMatchObject({
      alertId,
      previousAssigneeId: fx.waiter1.userId,
      newAssigneeId: fx.waiter2.userId,
    });
  });

  it('rolls back alerts.assigned_to when inserting the ALERT_ASSIGNED audit record fails', async () => {
    const alertId = await fx.createAlert({ status: 'OPEN', assignedTo: null });

    await db.exec(`
      CREATE OR REPLACE FUNCTION public.test_fail_alert_audit()
      RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.action = 'ALERT_ASSIGNED' THEN
          RAISE EXCEPTION 'simulated audit write failure';
        END IF;
        RETURN NEW;
      END;
      $$;
      CREATE TRIGGER trg_test_fail_alert_audit
      BEFORE INSERT ON public.staff_audit_logs
      FOR EACH ROW EXECUTE FUNCTION public.test_fail_alert_audit();
    `);

    try {
      await expect(
        assignAlert(fx.manager, alertId, {
          assigneeUserId: fx.waiter1.userId,
          expectedAssigneeId: null,
        })
      ).rejects.toThrow(/rpc_assign_alert/);

      const alert = await fx.getAlert(alertId);
      expect(alert.assigned_to).toBeNull();
      expect(alert.status).toBe('OPEN');
      expect(await fx.getAuditLogs(alertId)).toHaveLength(0);
    } finally {
      await db.exec(`
        DROP TRIGGER IF EXISTS trg_test_fail_alert_audit ON public.staff_audit_logs;
        DROP FUNCTION IF EXISTS public.test_fail_alert_audit();
      `);
    }
  });

  it('enforces tenant isolation, resolved status, stale expected assignee, and active membership inside the RPC', async () => {
    const alertId = await fx.createAlert({ status: 'OPEN', assignedTo: fx.waiter1.userId });
    const resolvedId = await fx.createAlert({ status: 'RESOLVED' });
    const otherTenantAlertId = await fx.createAlert({ restaurantId: fx.otherRestaurantId });

    const callRpc = (args: unknown[]) =>
      one(
        db,
        `SELECT public.rpc_assign_alert($1, $2, $3, $4, $5, $6, $7) AS result`,
        args
      );

    // Cross-tenant alert -> 404
    await expect(
      callRpc([
        fx.restaurantId,
        otherTenantAlertId,
        fx.manager.userId,
        fx.manager.memberId,
        fx.waiter1.userId,
        null,
        null,
      ])
    ).rejects.toThrow(/RESTRO_ERR:404:/);

    // Resolved alert -> 409
    await expect(
      callRpc([
        fx.restaurantId,
        resolvedId,
        fx.manager.userId,
        fx.manager.memberId,
        fx.waiter1.userId,
        null,
        null,
      ])
    ).rejects.toThrow(/RESTRO_ERR:409:/);

    // Stale expected assignee -> 409
    await expect(
      callRpc([
        fx.restaurantId,
        alertId,
        fx.manager.userId,
        fx.manager.memberId,
        fx.waiter2.userId,
        null,
        null,
      ])
    ).rejects.toThrow(/RESTRO_ERR:409:/);

    // Suspended target member -> 400
    await expect(
      callRpc([
        fx.restaurantId,
        alertId,
        fx.manager.userId,
        fx.manager.memberId,
        fx.suspendedUserId,
        fx.waiter1.userId,
        null,
      ])
    ).rejects.toThrow(/RESTRO_ERR:400:/);

    // Cross-tenant target member -> 400
    await expect(
      callRpc([
        fx.restaurantId,
        alertId,
        fx.manager.userId,
        fx.manager.memberId,
        fx.otherTenantUserId,
        fx.waiter1.userId,
        null,
      ])
    ).rejects.toThrow(/RESTRO_ERR:400:/);

    // Kitchen target without ALERTS_MANAGE -> 400
    const lowStockId = await fx.createAlert({ type: 'LOW_STOCK', status: 'OPEN' });
    await expect(
      callRpc([
        fx.restaurantId,
        lowStockId,
        fx.manager.userId,
        fx.manager.memberId,
        fx.kitchen.userId,
        null,
        null,
      ])
    ).rejects.toThrow(/RESTRO_ERR:400:/);

    // Waiter target on LOW_STOCK (not routed to waiters) -> 400
    await expect(
      callRpc([
        fx.restaurantId,
        lowStockId,
        fx.manager.userId,
        fx.manager.memberId,
        fx.waiter1.userId,
        null,
        null,
      ])
    ).rejects.toThrow(/RESTRO_ERR:400:/);

    // Kitchen actor without ALERTS_MANAGE -> 403
    await expect(
      callRpc([
        fx.restaurantId,
        lowStockId,
        fx.kitchen.userId,
        fx.kitchen.memberId,
        fx.manager.userId,
        null,
        null,
      ])
    ).rejects.toThrow(/RESTRO_ERR:403:/);

    // Suspended actor -> 403
    await expect(
      callRpc([
        fx.restaurantId,
        alertId,
        fx.suspendedUserId,
        fx.suspendedMemberId,
        fx.waiter2.userId,
        fx.waiter1.userId,
        null,
      ])
    ).rejects.toThrow(/RESTRO_ERR:403:/);

    // Cross-tenant / mismatched actor -> 403
    await expect(
      callRpc([
        fx.restaurantId,
        alertId,
        fx.otherTenantUserId,
        fx.otherTenantMemberId,
        fx.waiter2.userId,
        fx.waiter1.userId,
        null,
      ])
    ).rejects.toThrow(/RESTRO_ERR:403:/);

    await expect(
      callRpc([
        fx.restaurantId,
        alertId,
        fx.manager.userId,
        fx.waiter1.memberId,
        fx.waiter2.userId,
        fx.waiter1.userId,
        null,
      ])
    ).rejects.toThrow(/RESTRO_ERR:403:/);

    // Waiter actor trying to assign another user -> 403
    const openCallId = await fx.createAlert({ type: 'CALL_WAITER', status: 'OPEN' });
    await expect(
      callRpc([
        fx.restaurantId,
        openCallId,
        fx.waiter1.userId,
        fx.waiter1.memberId,
        fx.waiter2.userId,
        null,
        null,
      ])
    ).rejects.toThrow(/RESTRO_ERR:403:/);

    // Waiter actor trying to self-assign LOW_STOCK -> 403
    await expect(
      callRpc([
        fx.restaurantId,
        lowStockId,
        fx.waiter1.userId,
        fx.waiter1.memberId,
        fx.waiter1.userId,
        null,
        null,
      ])
    ).rejects.toThrow(/RESTRO_ERR:403:/);

    // Waiter actor trying to reassign an already-assigned alert -> 409
    await expect(
      callRpc([
        fx.restaurantId,
        alertId,
        fx.waiter2.userId,
        fx.waiter2.memberId,
        fx.waiter2.userId,
        fx.waiter1.userId,
        null,
      ])
    ).rejects.toThrow(/RESTRO_ERR:409:/);

    // Valid waiter self-assign succeeds inside RPC -> assigned & audit logged
    await callRpc([
      fx.restaurantId,
      openCallId,
      fx.waiter1.userId,
      fx.waiter1.memberId,
      fx.waiter1.userId,
      null,
      null,
    ]);
    expect((await fx.getAlert(openCallId)).assigned_to).toBe(fx.waiter1.userId);
    expect(await fx.getAuditLogs(openCallId)).toHaveLength(1);

    expect(await fx.getAuditLogs(alertId)).toHaveLength(0);
    expect(await fx.getAuditLogs(lowStockId)).toHaveLength(0);
  });

  it('allows kitchen target explicitly granted ALERTS_MANAGE on LOW_STOCK but denies kitchen actor', async () => {
    const lowStockId = await fx.createAlert({ type: 'LOW_STOCK', status: 'OPEN' });
    await rows(
      db,
      `UPDATE restaurant_members SET permissions = '["ALERTS_MANAGE"]'::jsonb WHERE id = $1`,
      [fx.kitchen.memberId]
    );

    try {
      // Kitchen actor still cannot assign alerts even with ALERTS_MANAGE (matches rbac/logic).
      await expect(
        one(
          db,
          `SELECT public.rpc_assign_alert($1, $2, $3, $4, $5, $6, $7) AS result`,
          [
            fx.restaurantId,
            lowStockId,
            fx.kitchen.userId,
            fx.kitchen.memberId,
            fx.kitchen.userId,
            null,
            null,
          ]
        )
      ).rejects.toThrow(/RESTRO_ERR:403:/);

      // Manager assigning LOW_STOCK to kitchen member with explicit ALERTS_MANAGE succeeds.
      await one(
        db,
        `SELECT public.rpc_assign_alert($1, $2, $3, $4, $5, $6, $7) AS result`,
        [
          fx.restaurantId,
          lowStockId,
          fx.manager.userId,
          fx.manager.memberId,
          fx.kitchen.userId,
          null,
          null,
        ]
      );
      expect((await fx.getAlert(lowStockId)).assigned_to).toBe(fx.kitchen.userId);
      expect(await fx.getAuditLogs(lowStockId)).toHaveLength(1);
    } finally {
      await rows(
        db,
        `UPDATE restaurant_members SET permissions = '[]'::jsonb WHERE id = $1`,
        [fx.kitchen.memberId]
      );
    }
  });

  it('restricts rpc_assign_alert execution strictly to service_role', async () => {
    const sig =
      'public.rpc_assign_alert(uuid, uuid, uuid, uuid, uuid, uuid, text)';
    const privs = await one(
      db,
      `SELECT
         has_function_privilege('anon', $1, 'EXECUTE') AS anon_exec,
         has_function_privilege('authenticated', $1, 'EXECUTE') AS auth_exec,
         has_function_privilege('service_role', $1, 'EXECUTE') AS service_exec`,
      [sig]
    );
    expect(privs).toEqual({
      anon_exec: false,
      auth_exec: false,
      service_exec: true,
    });
  });
});
