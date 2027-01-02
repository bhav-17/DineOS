import { randomUUID } from 'node:crypto';
import { Client, Pool } from 'pg';
import { expect, it } from 'vitest';
import { manager, owner } from '../sql/handovers';
import { setupServiceRecovery } from '../sql/service-recovery';
import { assertDisposablePinTestDatabaseUrl, assertPinTestResetAllowed } from './pin-test-database-guard';

// PGlite has one connection, so real races need the CI PostgreSQL service. Uses its own throwaway database.
const url = process.env.PIN_TEST_DATABASE_URL;

it.skipIf(!url)('lets only one of two simultaneous cancels win, and one record come from a doubled create', async () => {
  const target = assertDisposablePinTestDatabaseUrl(url!);
  assertPinTestResetAllowed();
  const database = 'dineos_recovery_' + randomUUID().replaceAll('-', '');
  const admin = new Client({ connectionString: target.connectionString });
  await admin.connect();
  const connection = new URL(target.connectionString);
  connection.pathname = '/' + database;
  const pool = new Pool({ connectionString: connection.href, statement_timeout: 10000 });
  try {
    await admin.query('CREATE DATABASE ' + database);
    await setupServiceRecovery({ query: (sql, args) => pool.query(sql, args), exec: (sql) => pool.query(sql) });
    const first = await pool.connect();
    // Runs both calls with the first transaction still open, and commits it once the second is really waiting.
    const race = async (sql: string, a: unknown[], b: unknown[]) => {
      await first.query('BEGIN');
      const one = await first.query(sql, a);
      const two = pool.query(sql, b).then((r) => r.rows[0].result, (error: Error) => error.message);
      await expect.poll(async () => (await pool.query(
        `SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'
           AND query LIKE 'SELECT rpc_%_service_recovery%'`
      )).rowCount).toBe(1);
      await first.query('COMMIT');
      return [one.rows[0].result, await two];
    };
    try {
      const create = "SELECT rpc_create_service_recovery($1, $2, $3, 1, TRUE, 'GOODWILL_CREDIT', 'Late', 'Credit', 500, 'same-key') AS result";
      const byManager = [owner.restaurant_id, manager.user_id, manager.id];
      const [created, doubled] = await race(create, byManager, byManager);
      expect(created).toMatchObject({ replayed: false });
      expect(doubled).toEqual({ ...created, replayed: true });

      const cancel = 'SELECT rpc_cancel_service_recovery($1, $2, $3, $4, $5) AS result';
      const [won, lost] = await race(
        cancel,
        [...byManager, created.id, 'First'],
        [owner.restaurant_id, owner.user_id, owner.id, created.id, 'Second']
      );
      expect(won).toEqual({ id: created.id, status: 'CANCELLED' });
      expect(lost).toBe('RESTRO_ERR:409:This record is already cancelled.');

      const { rows } = await pool.query('SELECT cancelled_by, cancel_reason FROM service_recovery_records');
      expect(rows).toEqual([{ cancelled_by: manager.user_id, cancel_reason: 'First' }]);
      const logs = await pool.query("SELECT action FROM staff_audit_logs WHERE entity_type = 'service_recovery' ORDER BY created_at");
      expect(logs.rows.map((r) => r.action)).toEqual(['SERVICE_RECOVERY_CREATED', 'SERVICE_RECOVERY_CANCELLED']);
    } finally {
      await first.query('ROLLBACK');
      first.release();
    }
  } finally {
    await pool.end();
    await admin.query('DROP DATABASE IF EXISTS ' + database);
    await admin.end();
  }
}, 30000);
