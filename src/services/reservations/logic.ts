import { z } from 'zod';

export const bookingStatuses = ['PENDING', 'CONFIRMED', 'WAITING', 'SEATED', 'CANCELLED', 'NO_SHOW'] as const;
export type BookingStatus = typeof bookingStatuses[number];
export type BookingKind = 'RESERVATION' | 'WAITLIST';
export const attendanceStatuses = ['ARRIVED', 'NO_SHOW', 'CANCELLED'] as const;
export type AttendanceStatus = typeof attendanceStatuses[number];
export const bookingActions = ['CONFIRM', 'ARRIVED', 'CANCEL', 'NO_SHOW', 'SEAT', 'NOTIFY'] as const;

export const localDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => {
  const date = new Date(value + 'T00:00:00Z');
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}, 'Invalid date');

const localStartSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/)
  .refine(value => localDateSchema.safeParse(value.slice(0, 10)).success, 'Invalid local date');
const details = z.object({
  guestName: z.string().trim().min(1).max(120),
  contact: z.string().trim().max(200).optional().default(''),
  notes: z.string().trim().max(1000).optional().default(''),
  partySize: z.number().int().min(1).max(40),
  durationMinutes: z.number().int().min(15).max(720),
});
export const bookingInputSchema = z.discriminatedUnion('kind', [
  details.extend({ kind: z.literal('RESERVATION'), tableId: z.string().uuid(), localStart: localStartSchema }),
  details.extend({ kind: z.literal('WAITLIST') }),
]);
export const bookingActionSchema = z.object({
  action: z.enum(bookingActions),
  tableId: z.string().uuid().optional(),
});
export const bookingFilterSchema = z.object({
  date: localDateSchema.optional(),
  status: z.enum(bookingStatuses).optional(),
});
export const bookingIdSchema = z.string().uuid();
export const noShowHistorySchema = z.object({
  page: z.coerce.number().int().min(1).max(10000).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(10),
});

// Actions that decide how a visit ended up. They are recorded with the staff
// member and time instead of only changing the booking status.
const attendanceByAction: Record<string, AttendanceStatus | undefined> = {
  ARRIVED: 'ARRIVED', NO_SHOW: 'NO_SHOW', CANCEL: 'CANCELLED',
};
export function attendanceForAction(action: string): AttendanceStatus | null {
  return attendanceByAction[action] ?? null;
}

type AttendanceBooking = {
  kind: BookingKind; status: BookingStatus; startsAt: string; attendanceStatus: AttendanceStatus | null;
};
// These mirror rpc_record_booking_attendance, which makes the final decision.
export const EARLY_ARRIVAL_HOURS = 12;
export function canMarkArrived(booking: AttendanceBooking, nowMs: number): boolean {
  return booking.kind === 'RESERVATION' && booking.status === 'CONFIRMED'
    && booking.attendanceStatus !== 'ARRIVED'
    && nowMs >= new Date(booking.startsAt).getTime() - EARLY_ARRIVAL_HOURS * 3600000;
}
export function canMarkNoShow(booking: AttendanceBooking, nowMs: number): boolean {
  if (booking.attendanceStatus === 'ARRIVED') return false;
  if (booking.kind === 'WAITLIST') return booking.status === 'WAITING';
  return booking.status === 'CONFIRMED' && nowMs >= new Date(booking.startsAt).getTime();
}

export function restaurantDate(instant: string | Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date(instant));
  const part = (type: string) => parts.find(p => p.type === type)?.value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}

export function restaurantLocalInput(instant: string, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(instant));
  const part = (type: string) => parts.find(p => p.type === type)?.value;
  return `${part('year')}-${part('month')}-${part('day')}T${part('hour')}:${part('minute')}`;
}

// Query a superset, then group by the actual local date, including DST days.
export function dateQueryBounds(date: string) {
  const midnight = new Date(date + 'T00:00:00Z').getTime();
  return {
    from: new Date(midnight - 86400000).toISOString(),
    until: new Date(midnight + 2 * 86400000).toISOString(),
  };
}
