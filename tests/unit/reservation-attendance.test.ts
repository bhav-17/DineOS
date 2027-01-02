import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/db', async (original) => ({
  ...(await original<typeof import('@/lib/db')>()), requireSupabaseDb: () => ({ rpc: mocks.rpc }),
}));
import type { ActiveMembershipContext } from '@/lib/auth/session';
import { aggregateReservationAttendance } from '@/services/analytics/reservation-attendance';
import { changeBooking } from '@/services/reservations';
import { canMarkArrived, canMarkNoShow } from '@/services/reservations/logic';

const startsAt = '2026-01-01T18:30:00Z';
const start = new Date(startsAt).getTime();
const reservation = { kind: 'RESERVATION', status: 'CONFIRMED', startsAt, attendanceStatus: null } as const;
const walkIn = { ...reservation, kind: 'WAITLIST', status: 'WAITING' } as const;

describe('attendance buttons', () => {
  it('offers arrival for confirmed reservations from 12 hours before', () => {
    expect(canMarkArrived(reservation, start - 12 * 3600000)).toBe(true);
    expect(canMarkArrived(reservation, start - 12 * 3600000 - 1)).toBe(false);
    expect(canMarkArrived({ ...reservation, attendanceStatus: 'ARRIVED' }, start)).toBe(false);
    expect(canMarkArrived({ ...reservation, status: 'PENDING' }, start)).toBe(false);
    expect(canMarkArrived(walkIn, start)).toBe(false);
  });
  it('offers no-show from the start time and never after arrival or closing', () => {
    expect(canMarkNoShow(reservation, start)).toBe(true);
    expect(canMarkNoShow(reservation, start - 1)).toBe(false);
    expect(canMarkNoShow({ ...reservation, attendanceStatus: 'ARRIVED' }, start)).toBe(false);
    for (const status of ['PENDING', 'SEATED', 'CANCELLED', 'NO_SHOW'] as const) {
      expect(canMarkNoShow({ ...reservation, status }, start)).toBe(false);
    }
    expect(canMarkNoShow(walkIn, start)).toBe(true);
  });
});

describe('changeBooking', () => {
  const actor = { restaurantId: 'r1', userId: 'u1', memberId: 'm1' } as ActiveMembershipContext;
  beforeEach(() => mocks.rpc.mockReset().mockResolvedValue({ data: { id: 'b1', attendance_status: 'NO_SHOW' }, error: null }));

  it.each([['ARRIVED', 'ARRIVED'], ['NO_SHOW', 'NO_SHOW'], ['CANCEL', 'CANCELLED']])(
    'records %s with the staff member', async (action, attendance) => {
      await changeBooking(actor, 'b1', action, {});
      expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('rpc_record_booking_attendance', {
        p_restaurant_id: 'r1', p_actor_user_id: 'u1', p_actor_member_id: 'm1', p_booking_id: 'b1', p_attendance: attendance,
      });
    });
  it('leaves other actions on the existing booking transaction', async () => {
    await changeBooking(actor, 'b1', 'CONFIRM', {});
    expect(mocks.rpc).toHaveBeenCalledWith('rpc_floor_booking', expect.objectContaining({ p_action: 'CONFIRM' }));
  });
  it('returns database refusals as conflicts', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: 'RESTRO_ERR:409:This booking is already closed.' } });
    await expect(changeBooking(actor, 'b1', 'NO_SHOW', {})).rejects.toMatchObject({
      statusCode: 409, message: 'This booking is already closed.',
    });
  });
});

describe('reservation attendance analytics', () => {
  const row = (status: string, attendanceStatus: string | null = null, at = startsAt) => ({ status, attendanceStatus, startsAt: at });
  it('counts each reservation once and leaves cancelled and open ones out of the rate', () => {
    const report = aggregateReservationAttendance([
      row('SEATED', 'ARRIVED'), row('SEATED'), row('CONFIRMED', 'ARRIVED'), row('NO_SHOW', 'NO_SHOW'),
      row('CANCELLED'), row('CONFIRMED'), row('PENDING'),
    ], 'UTC');
    expect(report).toMatchObject({ total: 7, attended: 3, noShows: 1, cancelled: 1, open: 2, noShowRate: 0.25 });
  });
  it('groups by the restaurant-local date and has no rate without a decision', () => {
    const report = aggregateReservationAttendance([row('NO_SHOW'), row('CANCELLED', null, '2026-01-01T10:00:00Z')], 'Asia/Kolkata');
    expect(report.byDate.map((d) => [d.date, d.noShowRate])).toEqual([['2026-01-01', null], ['2026-01-02', 1]]);
    expect(aggregateReservationAttendance([], 'UTC')).toMatchObject({ total: 0, noShowRate: null, byDate: [] });
  });
});
