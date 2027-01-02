import 'server-only';
import { requireSupabaseDb, unwrapList } from '@/lib/db';
import { aggregateReservationAttendance, type ReservationAttendanceRow } from './reservation-attendance';

export async function getReservationAttendance(restaurantId: string, range: { from: Date; to: Date }, timeZone: string) {
  const db = requireSupabaseDb();
  const rows: ReservationAttendanceRow[] = [];
  for (let offset = 0; ; offset += 1000) {
    const page = unwrapList(await db.from('floor_bookings').select('status, attendance_status, starts_at')
      .eq('restaurant_id', restaurantId).eq('kind', 'RESERVATION')
      .gte('starts_at', range.from.toISOString()).lte('starts_at', range.to.toISOString())
      .order('id').range(offset, offset + 999)
      .returns<Array<{ status: string; attendance_status: string | null; starts_at: string }>>(), 'reservationAttendance');
    rows.push(...page.map(r => ({ status: r.status, attendanceStatus: r.attendance_status, startsAt: r.starts_at })));
    if (page.length < 1000) break;
  }
  return aggregateReservationAttendance(rows, timeZone);
}
