import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { type Db, type Json, one, rpc, rows } from './setup';

const ROOT = path.resolve(__dirname, '../..');
const PENDING = 'docs/pending-migrations/reservation_attendance.sql';

export async function setupAttendanceSchema(db: Db) {
  for (const file of [
    'supabase/migrations/00008_reservations_waitlist.sql',
    'supabase/migrations/00024_waitlist_seating_guidance.sql',
    PENDING,
    // Applying it again must be safe.
    PENDING,
  ]) {
    await db.exec(readFileSync(path.join(ROOT, file), 'utf8'));
  }
}

export interface Staff {
  userId: string;
  memberId: string;
}

export async function addStaff(db: Db, restaurantId: string, role: string, status = 'ACTIVE'): Promise<Staff> {
  const userId = randomUUID();
  await rows(db, 'INSERT INTO auth.users (id) VALUES ($1)', [userId]);
  await rows(db, 'INSERT INTO profiles (id) VALUES ($1) ON CONFLICT DO NOTHING', [userId]);
  const member = await one(
    db,
    'INSERT INTO restaurant_members (user_id, restaurant_id, role, status) VALUES ($1, $2, $3::member_role, $4) RETURNING id',
    [userId, restaurantId, role, status]
  );
  return { userId, memberId: member.id };
}

/** A booking that starts `startsInMinutes` from now, on its own table. */
export async function addBooking(
  db: Db,
  restaurantId: string,
  { kind = 'RESERVATION', status = 'CONFIRMED', startsInMinutes = -15 } = {}
): Promise<string> {
  const table = await one(
    db,
    `INSERT INTO restaurant_tables (restaurant_id, table_number, section, capacity, qr_token, is_active)
     VALUES ($1, $2, 'Main', 4, $3, true) RETURNING id`,
    [restaurantId, randomUUID().slice(0, 8), randomUUID()]
  );
  const booking = await one(
    db,
    `INSERT INTO floor_bookings (restaurant_id, kind, status, guest_name, contact, party_size, table_id, starts_at, duration_minutes)
     VALUES ($1, $2, $3, 'Example Guest', 'guest@example.test', 2, $4, now() + make_interval(mins => $5), 90) RETURNING id`,
    [restaurantId, kind, status, kind === 'RESERVATION' ? table.id : null, startsInMinutes]
  );
  return booking.id;
}

export function record(db: Db, restaurantId: string, staff: Staff, bookingId: string, attendance: string): Promise<Json> {
  return rpc(db, 'rpc_record_booking_attendance', [restaurantId, staff.userId, staff.memberId, bookingId, attendance]);
}

export const bookingRow = (db: Db, id: string) => one(db, 'SELECT * FROM floor_bookings WHERE id = $1', [id]);

export const auditActions = async (db: Db, id: string): Promise<string[]> =>
  (await rows(db, 'SELECT action FROM staff_audit_logs WHERE entity_id = $1 ORDER BY created_at, action', [id]))
    .map((r) => r.action);
