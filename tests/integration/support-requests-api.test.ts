import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  user: vi.fn(),
  cookie: vi.fn(),
  access: vi.fn(),
  dining: vi.fn(),
  create: vi.fn(),
  listCustomer: vi.fn(),
  listStaff: vi.fn(),
  update: vi.fn(),
  assignable: vi.fn(),
}));
vi.mock('@/lib/auth/session', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth/session')>()),
  getAuthenticatedUser: mocks.user,
  getDiningContextCookie: mocks.cookie,
  requireRestaurantAccess: mocks.access,
}));
vi.mock('@/services/tables', () => ({ getValidatedDiningContext: mocks.dining }));
vi.mock('@/services/alerts', () => ({ listAssignableStaff: mocks.assignable }));
vi.mock('@/services/support', () => ({
  createSupportRequest: mocks.create,
  listCustomerSupportRequests: mocks.listCustomer,
  listStaffSupportRequests: mocks.listStaff,
  updateSupportRequest: mocks.update,
}));

import { GET as customerGet, POST } from '@/app/api/customer/orders/[orderId]/support-requests/route';
import { PATCH } from '@/app/api/staff/support-requests/[requestId]/route';
import { GET as staffGet } from '@/app/api/staff/support-requests/route';
import { AuthError } from '@/lib/auth/session';
import { RATE_LIMIT_POLICIES, resetRateLimitMemoryStore } from '@/lib/security/rate-limit';

const orderContext = { params: Promise.resolve({ orderId: 'order-1' }) };
const requestContext = { params: Promise.resolve({ requestId: 'request-1' }) };
const send = (body: unknown) =>
  new Request('http://localhost/api', { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) });
const report = { category: 'DELAY', description: ' Still waiting ', idempotencyKey: 'sup-12345678' };

beforeEach(() => {
  resetRateLimitMemoryStore();
  mocks.user.mockResolvedValue(null);
  mocks.cookie.mockResolvedValue(null);
  mocks.dining.mockResolvedValue({ session: { id: 'session-1' }, guestSessionId: 'guest-1' });
  mocks.create.mockResolvedValue({ id: 'request-1', replayed: false });
  mocks.access.mockResolvedValue({ restaurantId: 'restaurant-1', userId: 'user-1', role: 'WAITER' });
  mocks.listStaff.mockResolvedValue([]);
  mocks.assignable.mockResolvedValue([
    { userId: 'user-2', role: 'WAITER' },
    { userId: 'user-3', role: 'KITCHEN' },
  ]);
});

describe('customer order support route', () => {
  it('takes the identity from the session, never from the body', async () => {
    const response = await POST(send({ ...report, customerId: 'someone-else', restaurantId: 'x' }), orderContext);
    expect(response.status).toBe(201);
    expect(mocks.create).toHaveBeenCalledWith(
      'order-1',
      { tableSessionId: 'session-1', customerId: null, guestSessionId: 'guest-1' },
      { ...report, description: 'Still waiting' },
      null
    );
  });

  it('answers 200 for a repeated submission', async () => {
    mocks.create.mockResolvedValue({ id: 'request-1', replayed: true });
    expect((await POST(send(report), orderContext)).status).toBe(200);
  });

  it('requires an account, guest session or table session', async () => {
    mocks.dining.mockResolvedValue(null);
    expect((await POST(send(report), orderContext)).status).toBe(401);
    expect((await customerGet(new Request('http://localhost/api'), orderContext)).status).toBe(401);
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.listCustomer).not.toHaveBeenCalled();
  });

  it('rejects invalid reports', async () => {
    for (const body of [
      'not json',
      { ...report, category: 'REFUND_ME' },
      { ...report, description: '   ' },
      { ...report, description: 'x'.repeat(501) },
      { ...report, idempotencyKey: undefined },
    ]) {
      resetRateLimitMemoryStore();
      expect((await POST(send(body), orderContext)).status).toBe(400);
    }
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it('limits how often one customer can report, across orders', async () => {
    const { limit } = RATE_LIMIT_POLICIES.supportRequest;
    for (let i = 0; i < limit; i += 1) {
      const context = { params: Promise.resolve({ orderId: `order-${i}` }) };
      expect((await POST(send(report), context)).status).toBe(201);
    }
    const blocked = await POST(send(report), orderContext);
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get('Retry-After')).toBeTruthy();
    expect(mocks.create).toHaveBeenCalledTimes(limit);
  });
});

describe('staff support routes', () => {
  it('asks for the right roles and permission, and stays inside the active restaurant', async () => {
    await staffGet(new Request('http://localhost/api?view=resolved&restaurantId=other'));
    expect(mocks.access).toHaveBeenCalledWith(['OWNER', 'MANAGER', 'WAITER'], 'ALERTS_MANAGE');
    expect(mocks.listStaff).toHaveBeenCalledWith('restaurant-1', 'resolved');
  });

  it('gives the team list to managers only, without kitchen staff', async () => {
    const forWaiter = await (await staffGet(new Request('http://localhost/api'))).json();
    expect(forWaiter).toMatchObject({ canAssignOthers: false, assignableStaff: [] });
    expect(mocks.assignable).not.toHaveBeenCalled();

    mocks.access.mockResolvedValue({ restaurantId: 'restaurant-1', userId: 'user-1', role: 'MANAGER' });
    const forManager = await (await staffGet(new Request('http://localhost/api'))).json();
    expect(forManager).toMatchObject({ canAssignOthers: true, assignableStaff: [{ userId: 'user-2' }] });
  });

  it('does nothing for a role without access', async () => {
    mocks.access.mockRejectedValue(new AuthError('no', 403));
    expect((await staffGet(new Request('http://localhost/api'))).status).toBe(403);
    expect((await PATCH(send({ action: 'REOPEN', expectedVersion: 1 }), requestContext)).status).toBe(403);
    expect(mocks.listStaff).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it('rejects unknown actions and missing fields', async () => {
    for (const body of [
      { action: 'REFUND', expectedVersion: 1 },
      { action: 'RESOLVE' },
      { action: 'RESPOND', expectedVersion: 1, message: ' ' },
      { action: 'ASSIGN', expectedVersion: 1, assigneeUserId: 'nope' },
    ]) {
      expect((await PATCH(send(body), requestContext)).status).toBe(400);
    }
    expect(mocks.update).not.toHaveBeenCalled();
  });
});
