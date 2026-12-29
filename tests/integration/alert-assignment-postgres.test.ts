import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type AlertFixture,
  seedAlertFixture,
  setupAlertAssignmentSchema,
} from '../sql/alerts';
import { type Db, one, setupSchema } from '../sql/setup';
import {
  assertDisposablePinTestDatabaseUrl,
  assertPinTestResetAllowed,
} from './pin-test-database-guard';

// Runs in its own throwaway database on the disposable local or CI PostgreSQL server
// (same PIN_TEST_DATABASE_URL provisioned by .github/workflows/ci.yml).
const sourceUrl = process.env.PIN_TEST_DATABASE_URL;

describe.skipIf(!sourceUrl)('concurrent alert assignment on real PostgreSQL', () => {
  const database = `dineos_alerts_${randomUUID().replaceAll('-', '')}`;
  const clients: Client[] = [];
  let admin: Client;
  let first: Db;
  let second: Db;
  let monitor: Db;
  let fx: AlertFixture;

  const connect = async (connectionString: string) => {
    const client = new Client({ connectionString });
    await client.connect();
    return client;
  };

  const callAssignRpc = async (
    db: Db,
    alertId: string,
    assigneeUserId: string,
    expectedAssigneeId: string | null
  ) =>
    (
      await one(
        db,
        `SELECT public.rpc_assign_alert($1, $2, $3, $4, $5, $6, $7) AS result`,
        [
          fx.restaurantId,
          alertId,
          fx.manager.userId,
          fx.manager.memberId,
          assigneeUserId,
          expectedAssigneeId,
          '127.0.0.1',
        ]
      )
    ).result;

  beforeAll(async () => {
    const target = assertDisposablePinTestDatabaseUrl(sourceUrl!);
    assertPinTestResetAllowed();
    admin = await connect(target.connectionString);
    await admin.query(`CREATE DATABASE ${database}`);
    const url = new URL(target.connectionString);
    url.pathname = `/${database}`;
    [first, second, monitor] = await Promise.all(
      [0, 1, 2].map(async () => {
        const client = await connect(url.href);
        clients.push(client);
        return {
          query: (sql: string, params?: unknown[]) => client.query(sql, params),
          exec: (sql: string) => client.query(sql),
        };
      })
    );
    await setupSchema(monitor);
    await setupAlertAssignmentSchema(monitor);
    fx = await seedAlertFixture(monitor);
  }, 60_000);

  afterAll(async () => {
    await Promise.all(clients.map((client) => client.end()));
    await admin?.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
    await admin?.end();
  });

  async function waitUntilBlocked(holderPid: number, waiterPid: number, pending: Promise<unknown>) {
    let settled = false;
    pending.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      }
    );

    const deadline = Date.now() + 5_000;
    while (
      !(
        await one(
          monitor,
          'SELECT $1::int = ANY(pg_blocking_pids($2::int)) AS blocked',
          [holderPid, waiterPid]
        )
      ).blocked
    ) {
      if (settled || Date.now() > deadline) {
        throw new Error('The second assignment request never waited for the first.');
      }
    }
  }

  it('commits only one of two competing assignments on an unassigned alert and records matching audit log', async () => {
    const alertId = await fx.createAlert({ status: 'OPEN', assignedTo: null });
    const [holder, waiter] = await Promise.all(
      [first, second].map(async (db) => (await one(db, 'SELECT pg_backend_pid() AS pid')).pid as number)
    );

    await first.exec('BEGIN');
    try {
      await callAssignRpc(first, alertId, fx.waiter1.userId, null);
      const pending = callAssignRpc(second, alertId, fx.waiter2.userId, null);
      await waitUntilBlocked(holder, waiter, pending);

      await first.exec('COMMIT');
      await expect(pending).rejects.toThrow(/RESTRO_ERR:409:.*has changed/);
    } finally {
      await first.exec('ROLLBACK');
    }

    const alert = await fx.getAlert(alertId);
    expect(alert.assigned_to).toBe(fx.waiter1.userId);
    expect(alert.status).toBe('OPEN');

    const logs = await fx.getAuditLogs(alertId);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      actor_user_id: fx.manager.userId,
      actor_member_id: fx.manager.memberId,
      action: 'ALERT_ASSIGNED',
      entity_id: alertId,
      metadata: {
        alertId,
        alertType: 'CALL_WAITER',
        previousAssigneeId: null,
        newAssigneeId: fx.waiter1.userId,
      },
    });
  });

  it('commits only one of two competing reassignments and preserves the exact previous-to-new audit trail', async () => {
    const alertId = await fx.createAlert({
      status: 'ACKNOWLEDGED',
      assignedTo: fx.waiter1.userId,
    });
    const [holder, waiter] = await Promise.all(
      [first, second].map(async (db) => (await one(db, 'SELECT pg_backend_pid() AS pid')).pid as number)
    );

    await first.exec('BEGIN');
    try {
      await callAssignRpc(first, alertId, fx.waiter2.userId, fx.waiter1.userId);
      const pending = callAssignRpc(second, alertId, fx.manager.userId, fx.waiter1.userId);
      await waitUntilBlocked(holder, waiter, pending);

      await first.exec('COMMIT');
      await expect(pending).rejects.toThrow(/RESTRO_ERR:409:.*has changed/);
    } finally {
      await first.exec('ROLLBACK');
    }

    const alert = await fx.getAlert(alertId);
    expect(alert.assigned_to).toBe(fx.waiter2.userId);
    expect(alert.status).toBe('ACKNOWLEDGED');

    const logs = await fx.getAuditLogs(alertId);
    expect(logs).toHaveLength(1);
    expect(logs[0].metadata).toMatchObject({
      alertId,
      previousAssigneeId: fx.waiter1.userId,
      newAssigneeId: fx.waiter2.userId,
    });
  });

  it('allows the waiting assignment to commit when the first transaction rolls back, leaving only the committed audit log', async () => {
    const alertId = await fx.createAlert({ status: 'OPEN', assignedTo: null });
    const [holder, waiter] = await Promise.all(
      [first, second].map(async (db) => (await one(db, 'SELECT pg_backend_pid() AS pid')).pid as number)
    );

    await first.exec('BEGIN');
    let committedResult: Record<string, unknown>;
    try {
      await callAssignRpc(first, alertId, fx.waiter1.userId, null);
      const pending = callAssignRpc(second, alertId, fx.waiter2.userId, null);
      await waitUntilBlocked(holder, waiter, pending);

      await first.exec('ROLLBACK');
      committedResult = (await pending) as Record<string, unknown>;
    } finally {
      await first.exec('ROLLBACK');
    }

    expect(committedResult.assigned_to).toBe(fx.waiter2.userId);
    const alert = await fx.getAlert(alertId);
    expect(alert.assigned_to).toBe(fx.waiter2.userId);
    expect(alert.status).toBe('OPEN');

    const logs = await fx.getAuditLogs(alertId);
    expect(logs).toHaveLength(1);
    expect(logs[0].metadata).toMatchObject({
      alertId,
      previousAssigneeId: null,
      newAssigneeId: fx.waiter2.userId,
    });
  });

  it('rejects assignment when the actor is demoted concurrently before the RPC acquires the membership lock', async () => {
    const alertId = await fx.createAlert({ status: 'OPEN', assignedTo: null });
    const [holder, waiter] = await Promise.all(
      [first, second].map(async (db) => (await one(db, 'SELECT pg_backend_pid() AS pid')).pid as number)
    );

    await first.exec('BEGIN');
    try {
      await first.query(
        `UPDATE restaurant_members SET role = 'KITCHEN', permissions = '[]'::jsonb WHERE id = $1`,
        [fx.manager.memberId]
      );
      const pending = callAssignRpc(second, alertId, fx.waiter1.userId, null);
      await waitUntilBlocked(holder, waiter, pending);

      await first.exec('COMMIT');
      await expect(pending).rejects.toThrow(/RESTRO_ERR:403:.*ALERTS_MANAGE/);
    } finally {
      await first.exec('ROLLBACK');
      await monitor.query(
        `UPDATE restaurant_members SET role = 'MANAGER', permissions = '[]'::jsonb WHERE id = $1`,
        [fx.manager.memberId]
      );
    }

    const alert = await fx.getAlert(alertId);
    expect(alert.assigned_to).toBeNull();
    expect(await fx.getAuditLogs(alertId)).toHaveLength(0);
  });

  it('rejects assignment when the target role becomes ineligible concurrently before the RPC acquires the membership lock', async () => {
    const alertId = await fx.createAlert({ type: 'CALL_WAITER', status: 'OPEN', assignedTo: null });
    const [holder, waiter] = await Promise.all(
      [first, second].map(async (db) => (await one(db, 'SELECT pg_backend_pid() AS pid')).pid as number)
    );

    await first.exec('BEGIN');
    try {
      await first.query(
        `UPDATE restaurant_members SET role = 'KITCHEN', permissions = '[]'::jsonb WHERE id = $1`,
        [fx.waiter1.memberId]
      );
      const pending = callAssignRpc(second, alertId, fx.waiter1.userId, null);
      await waitUntilBlocked(holder, waiter, pending);

      await first.exec('COMMIT');
      await expect(pending).rejects.toThrow(/RESTRO_ERR:400:.*not eligible/);
    } finally {
      await first.exec('ROLLBACK');
      await monitor.query(
        `UPDATE restaurant_members SET role = 'WAITER', permissions = '[]'::jsonb WHERE id = $1`,
        [fx.waiter1.memberId]
      );
    }

    const alert = await fx.getAlert(alertId);
    expect(alert.assigned_to).toBeNull();
    expect(await fx.getAuditLogs(alertId)).toHaveLength(0);
  });
});
