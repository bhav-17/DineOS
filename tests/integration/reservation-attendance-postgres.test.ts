import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addBooking, addStaff, auditActions, bookingRow, record, setupAttendanceSchema, type Staff } from '../sql/reservation-attendance';
import { type Db, type Fixtures, one, rpc, rows, seed, setupSchema } from '../sql/setup';
import { assertDisposablePinTestDatabaseUrl, assertPinTestResetAllowed } from './pin-test-database-guard';

// Only an explicitly disposable PostgreSQL server. Never read DATABASE_URL.
const sourceUrl = process.env.PIN_TEST_DATABASE_URL;
const databaseName = `dineos_reservation_attendance_${randomUUID().replaceAll('-', '')}`;
let admin: Client;
let first: Client;
let second: Client;
let observer: Client;
let fx: Fixtures;
let waiter: Staff;
let manager: Staff;

const asDb = (client: Client): Db => ({
  query: (sql, params) => client.query(sql, params),
  exec: (sql) => client.query(sql),
});

async function connect(uri: string) {
  const client = new Client({ connectionString: uri, connectionTimeoutMillis: 3000 });
  await client.connect();
  return client;
}

const pid = async (client: Client) => (await one(asDb(client), 'SELECT pg_backend_pid() AS pid')).pid as number;

async function waitUntilBlocked(holder: number, waiting: number) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const { blocked } = await one(asDb(observer), 'SELECT $1::int = ANY(pg_blocking_pids($2::int)) AS blocked', [holder, waiting]);
    if (blocked) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('The second request never waited for the first one.');
}

describe.skipIf(!sourceUrl)('attendance races on real PostgreSQL', () => {
  beforeAll(async () => {
    const target = assertDisposablePinTestDatabaseUrl(sourceUrl!);
    assertPinTestResetAllowed();
    admin = await connect(target.connectionString);
    await admin.query(`CREATE DATABASE ${databaseName}`);
    const url = new URL(target.connectionString);
    url.pathname = `/${databaseName}`;
    [first, second, observer] = await Promise.all([0, 1, 2].map(() => connect(url.href)));
    const db = asDb(observer);
    await setupSchema(db);
    await setupAttendanceSchema(db);
    fx = await seed(db);
    waiter = await addStaff(db, fx.restaurantId, 'WAITER');
    manager = await addStaff(db, fx.restaurantId, 'MANAGER');
    await rows(db, `UPDATE restaurants SET timezone = 'UTC', opening_hours = $1 WHERE id = $2`, [
      JSON.stringify(Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((d) => [d, '00:00-23:59']))),
      fx.restaurantId,
    ]);
  }, 60_000);

  afterAll(async () => {
    await Promise.all([first, second, observer].filter(Boolean).map((c) => c.end()));
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS ${databaseName} WITH (FORCE)`).catch(() => undefined);
      await admin.end();
    }
  });

  async function race(winner: () => Promise<unknown>, loser: () => Promise<unknown>, message: RegExp) {
    const pids = await Promise.all([pid(first), pid(second)]);
    await first.query('BEGIN');
    try {
      await winner();
      const refused = expect(loser()).rejects.toThrow(message);
      await waitUntilBlocked(pids[0], pids[1]);
      await first.query('COMMIT');
      await refused;
    } finally {
      await first.query('ROLLBACK');
    }
  }
  const mark = (client: Client, staff: Staff, id: string, attendance: string) =>
    record(asDb(client), fx.restaurantId, staff, id, attendance);

  it('keeps an arrival when a no-show is recorded at the same time', async () => {
    const id = await addBooking(asDb(observer), fx.restaurantId);
    await race(() => mark(first, waiter, id, 'ARRIVED'), () => mark(second, manager, id, 'NO_SHOW'), /RESTRO_ERR:409:This party has arrived/);
    expect(await bookingRow(asDb(observer), id)).toMatchObject({
      status: 'CONFIRMED', attendance_status: 'ARRIVED', attendance_recorded_by: waiter.userId,
    });
    expect(await auditActions(asDb(observer), id)).toEqual(['BOOKING_ARRIVED']);
  });

  it('records one no-show when two staff members mark it at the same time', async () => {
    const id = await addBooking(asDb(observer), fx.restaurantId);
    await race(() => mark(first, waiter, id, 'NO_SHOW'), () => mark(second, manager, id, 'NO_SHOW'), /RESTRO_ERR:409:This booking is already closed/);
    expect((await bookingRow(asDb(observer), id)).attendance_recorded_by).toBe(waiter.userId);
    expect(await auditActions(asDb(observer), id)).toEqual(['BOOKING_NO_SHOW']);
  });

  it('refuses a no-show while the party is being seated', async () => {
    const id = await addBooking(asDb(observer), fx.restaurantId);
    await race(
      () => rpc(asDb(first), 'rpc_floor_booking', [fx.restaurantId, id, 'SEAT', '{}']),
      () => mark(second, manager, id, 'NO_SHOW'),
      /RESTRO_ERR:409:This booking is already closed/
    );
    expect(await bookingRow(asDb(observer), id)).toMatchObject({ status: 'SEATED', attendance_status: null });
    expect(await auditActions(asDb(observer), id)).toEqual([]);
  });
});
