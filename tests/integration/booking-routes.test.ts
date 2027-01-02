import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  access: vi.fn(), list: vi.fn(), change: vi.fn(), noShows: vi.fn(),
}));
vi.mock('@/lib/auth/session', () => ({
  AuthError: class AuthError extends Error { statusCode = 403; },
  requireRestaurantAccess: mocks.access,
}));
vi.mock('@/services/reservations', () => ({
  listBookings: mocks.list, changeBooking: mocks.change, listNoShowHistory: mocks.noShows,
}));
import { GET, POST } from '@/app/api/staff/bookings/route';
import { POST as action } from '@/app/api/staff/bookings/[bookingId]/route';
import { GET as noShows } from '@/app/api/staff/bookings/no-shows/route';
import { PERMISSIONS } from '@/lib/permissions/rbac';

const actor = { restaurantId: 'active-restaurant', role: 'WAITER' };
const id = '33333333-3333-4333-8333-333333333333';
beforeEach(() => {
  mocks.access.mockReset().mockResolvedValue(actor);
  mocks.list.mockReset().mockResolvedValue({ bookings: [], timezone: 'UTC' });
  mocks.noShows.mockReset().mockResolvedValue({ noShows: [], total: 0 });
  mocks.change.mockReset().mockResolvedValue({ id });
});

describe('booking routes', () => {
  it('uses the active restaurant and requires floor permissions', async () => {
    const res = await GET(new Request('http://localhost/api/staff/bookings?restaurantId=other&date=2035-06-01&status=WAITING'));
    expect(res.status).toBe(200);
    expect(mocks.access).toHaveBeenCalledWith(['OWNER', 'MANAGER', 'WAITER'], PERMISSIONS.ORDERS_WAITER_UPDATE);
    expect(mocks.list).toHaveBeenCalledWith('active-restaurant', { date: '2035-06-01', status: 'WAITING' });
    expect(res.headers.get('Cache-Control')).toContain('no-store');
  });
  it('rejects invalid filters and does not access data when permission is denied', async () => {
    expect((await GET(new Request('http://localhost/api/staff/bookings?date=2035-02-30'))).status).toBe(400);
    mocks.access.mockRejectedValue(new (await import('@/lib/auth/session')).AuthError('Denied'));
    expect((await GET(new Request('http://localhost/api/staff/bookings'))).status).toBe(403);
    expect(mocks.list).not.toHaveBeenCalled();
  });
  it('passes the authenticated actor to writes and validates actions', async () => {
    const create = await POST(new Request('http://localhost/api/staff/bookings', {
      method: 'POST', body: JSON.stringify({ restaurantId: 'other' }),
    }));
    expect(create.status).toBe(201);
    expect(mocks.change).toHaveBeenCalledWith(actor, null, 'CREATE', { restaurantId: 'other' });
    const invalid = await action(new Request('http://localhost', {
      method: 'POST', body: JSON.stringify({ action: 'DELETE' }),
    }), { params: Promise.resolve({ bookingId: id }) });
    expect(invalid.status).toBe(400);
    expect(mocks.change).toHaveBeenCalledTimes(1);
  });
  it('passes attendance decisions on with the signed-in staff member', async () => {
    for (const value of ['ARRIVED', 'NO_SHOW', 'CANCEL']) {
      const res = await action(new Request('http://localhost', {
        method: 'POST', body: JSON.stringify({ action: value }),
      }), { params: Promise.resolve({ bookingId: id }) });
      expect(res.status).toBe(200);
      expect(mocks.change).toHaveBeenLastCalledWith(actor, id, value, { action: value });
    }
  });
  it('lists no-show history for the active restaurant with floor permissions', async () => {
    const res = await noShows(new Request('http://localhost/api/staff/bookings/no-shows?page=2&restaurantId=other'));
    expect(res.status).toBe(200);
    expect(mocks.access).toHaveBeenCalledWith(['OWNER', 'MANAGER', 'WAITER'], PERMISSIONS.ORDERS_WAITER_UPDATE);
    expect(mocks.noShows).toHaveBeenCalledWith('active-restaurant', { page: 2, pageSize: 10 });
    expect(res.headers.get('Cache-Control')).toBe('private, no-store');
  });
  it('rejects bad history pages and denied staff without reading data', async () => {
    for (const query of ['page=0', 'page=x', 'pageSize=51']) {
      expect((await noShows(new Request('http://localhost/api/staff/bookings/no-shows?' + query))).status).toBe(400);
    }
    mocks.access.mockRejectedValue(new (await import('@/lib/auth/session')).AuthError('Denied'));
    expect((await noShows(new Request('http://localhost/api/staff/bookings/no-shows'))).status).toBe(403);
    expect(mocks.noShows).not.toHaveBeenCalled();
  });
});
