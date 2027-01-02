import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Fixtures, one, rows, rpc, seed, setupSchema } from './setup';
import { addBooking, addStaff, auditActions, bookingRow, record, setupAttendanceSchema, type Staff } from './reservation-attendance';

const db = new PGlite({ extensions: { pgcrypto } });
let fx: Fixtures;
let waiter: Staff;

beforeAll(async () => {
  await setupSchema(db);
  await setupAttendanceSchema(db);
  fx = await seed(db);
  waiter = await addStaff(db, fx.restaurantId, 'WAITER');
}, 60_000);
afterAll(async () => { await db.close(); });

const book = (options = {}) => addBooking(db, fx.restaurantId, options);
const mark = (id: string, attendance: string, staff = waiter) => record(db, fx.restaurantId, staff, id, attendance);

describe('recording attendance', () => {
  it.each([
    ['ARRIVED', 'CONFIRMED'],
    ['NO_SHOW', 'NO_SHOW'],
    ['CANCELLED', 'CANCELLED'],
  ])('saves the staff member, time and audit entry for %s', async (attendance, status) => {
    const id = await book();
    const result = await mark(id, attendance);
    expect(result).toMatchObject({
      id, status, attendance_status: attendance,
      attendance_recorded_by: waiter.userId, attendance_recorded_by_member_id: waiter.memberId,
    });
    expect(Math.abs(Date.now() - new Date(result.attendance_recorded_at).getTime())).toBeLessThan(60_000);
    const log = await one(db, 'SELECT * FROM staff_audit_logs WHERE entity_id = $1', [id]);
    expect(log).toMatchObject({
      restaurant_id: fx.restaurantId, actor_user_id: waiter.userId, actor_member_id: waiter.memberId,
      action: 'BOOKING_' + attendance, metadata: { previousStatus: 'CONFIRMED', status: attendance },
    });
    expect(JSON.stringify(log)).not.toContain('guest@example.test');
  });

  it.each(['SEATED', 'CANCELLED', 'NO_SHOW'])('refuses every decision on a %s booking and writes nothing', async (status) => {
    const id = await book({ status });
    for (const attendance of ['ARRIVED', 'NO_SHOW', 'CANCELLED']) {
      await expect(mark(id, attendance)).rejects.toThrow('RESTRO_ERR:409:This booking is already closed.');
    }
    expect(await bookingRow(db, id)).toMatchObject({ status, attendance_status: null, attendance_recorded_at: null });
    expect(await auditActions(db, id)).toEqual([]);
  });

  it('needs a confirmed reservation for arrivals and no-shows, but can cancel a pending one', async () => {
    const id = await book({ status: 'PENDING' });
    await expect(mark(id, 'ARRIVED')).rejects.toThrow('RESTRO_ERR:409:Confirm the reservation');
    await expect(mark(id, 'NO_SHOW')).rejects.toThrow('RESTRO_ERR:409:Only confirmed');
    expect((await mark(id, 'CANCELLED')).status).toBe('CANCELLED');
  });

  it('checks the time before recording an arrival or a no-show', async () => {
    const soon = await book({ startsInMinutes: 30 });
    await expect(mark(soon, 'NO_SHOW')).rejects.toThrow('after its start time');
    expect((await mark(soon, 'ARRIVED')).attendance_status).toBe('ARRIVED');
    await expect(mark(await book({ startsInMinutes: 13 * 60 }), 'ARRIVED')).rejects.toThrow('12 hours');
  });

  it('never turns an arrived party into a no-show, but can cancel it', async () => {
    const id = await book();
    await mark(id, 'ARRIVED');
    await expect(mark(id, 'ARRIVED')).rejects.toThrow('already arrived');
    await expect(mark(id, 'NO_SHOW')).rejects.toThrow('RESTRO_ERR:409:This party has arrived');
    await expect(rpc(db, 'rpc_floor_booking', [fx.restaurantId, id, 'NO_SHOW', '{}'])).rejects.toThrow('chk_floor_bookings_attendance');
    expect((await mark(id, 'CANCELLED')).status).toBe('CANCELLED');
    expect((await auditActions(db, id)).sort()).toEqual(['BOOKING_ARRIVED', 'BOOKING_CANCELLED']);
  });

  it('closes waiting walk-ins but does not record an arrival for them', async () => {
    const walkIn = { kind: 'WAITLIST', status: 'WAITING', startsInMinutes: 0 };
    const id = await book(walkIn);
    await expect(mark(id, 'ARRIVED')).rejects.toThrow('already on site');
    expect((await mark(id, 'NO_SHOW')).status).toBe('NO_SHOW');
    expect((await mark(await book(walkIn), 'CANCELLED')).status).toBe('CANCELLED');
  });

  it('keeps an arrived reservation holding its table until it is seated', async () => {
    await rows(db, `UPDATE restaurants SET timezone = 'UTC', opening_hours = $1 WHERE id = $2`, [
      JSON.stringify(Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].flatMap((d) => [[d, '00:00-23:59']]))),
      fx.restaurantId,
    ]);
    const id = await book();
    await mark(id, 'ARRIVED');
    await expect(rows(db, `UPDATE floor_bookings SET starts_at = now() + interval '1 day' WHERE id = $1`, [id]))
      .rejects.toThrow('reservation time cannot be changed');
    await rows(db, 'UPDATE floor_bookings SET party_size = 3 WHERE id = $1', [id]);
    await rows(db, `UPDATE floor_bookings SET status = 'SEATED' WHERE id = $1`, [id]);
    expect(await bookingRow(db, id)).toMatchObject({
      status: 'SEATED', attendance_status: 'ARRIVED', attendance_recorded_by: waiter.userId,
    });
    await expect(mark(id, 'NO_SHOW')).rejects.toThrow('already closed');
  });

  it('leaves orders and payments as they were', async () => {
    const snapshot = async () => [await rows(db, 'SELECT * FROM orders ORDER BY id'), await rows(db, 'SELECT * FROM payments ORDER BY id')];
    await fx.payment({ orderId: await fx.order() });
    const before = await snapshot();
    expect(before[1].length).toBeGreaterThan(0);
    await mark(await book(), 'NO_SHOW');
    expect(await snapshot()).toEqual(before);
  });
});

describe('attendance permissions', () => {
  it('accepts owners, managers and waiters only', async () => {
    for (const role of ['OWNER', 'MANAGER', 'WAITER']) {
      expect((await mark(await book(), 'ARRIVED', await addStaff(db, fx.restaurantId, role))).attendance_status).toBe('ARRIVED');
    }
    const id = await book();
    await expect(mark(id, 'ARRIVED', await addStaff(db, fx.restaurantId, 'KITCHEN'))).rejects.toThrow('RESTRO_ERR:403');
    await expect(mark(id, 'ARRIVED', await addStaff(db, fx.restaurantId, 'WAITER', 'SUSPENDED'))).rejects.toThrow('RESTRO_ERR:403');
    await expect(mark(id, 'ARRIVED', await addStaff(db, fx.otherRestaurantId, 'OWNER'))).rejects.toThrow('RESTRO_ERR:403');
    await expect(mark(id, 'ARRIVED', { ...waiter, userId: fx.userId })).rejects.toThrow('RESTRO_ERR:403');
    expect((await bookingRow(db, id)).attendance_status).toBeNull();
  });

  it('cannot reach another restaurant or an unknown decision', async () => {
    const foreign = await addBooking(db, fx.otherRestaurantId);
    await expect(mark(foreign, 'NO_SHOW')).rejects.toThrow('RESTRO_ERR:404');
    const id = await book();
    await expect(mark(id, 'SEATED')).rejects.toThrow('RESTRO_ERR:400');
  });

  it('is only callable by the service role', async () => {
    const access = await one(db, `SELECT
      has_function_privilege('service_role', f, 'EXECUTE') AS service,
      has_function_privilege('authenticated', f, 'EXECUTE') AS authenticated,
      has_function_privilege('anon', f, 'EXECUTE') AS anon
      FROM (SELECT 'public.rpc_record_booking_attendance(uuid,uuid,uuid,uuid,text)'::text AS f) x`);
    expect(access).toEqual({ service: true, authenticated: false, anon: false });
  });
});
