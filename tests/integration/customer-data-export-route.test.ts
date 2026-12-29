import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireAuth: vi.fn(),
  exportCustomerData: vi.fn(),
}));

vi.mock('@/lib/auth/session', async () => {
  const actual = await vi.importActual<typeof import('@/lib/auth/session')>('@/lib/auth/session');
  return {
    ...actual,
    requireAuth: mocks.requireAuth,
  };
});
vi.mock('@/services/customer-export', () => ({
  exportCustomerData: mocks.exportCustomerData,
}));

import { AuthError } from '@/lib/auth/session';
import { GET } from '@/app/api/customer/data-export/route';

beforeEach(() => {
  mocks.requireAuth.mockReset();
  mocks.exportCustomerData.mockReset();
});

describe('GET /api/customer/data-export (#117)', () => {
  it('returns 401 when unauthenticated', async () => {
    mocks.requireAuth.mockRejectedValue(new AuthError('Unauthorized', 401));
    const res = await GET(new Request('http://localhost/api/customer/data-export'));
    expect(res.status).toBe(401);
    expect(mocks.exportCustomerData).not.toHaveBeenCalled();
  });

  it('rejects attempts to export another customer with 403', async () => {
    mocks.requireAuth.mockResolvedValue({
      id: 'cust-1',
      email: 'c1@example.com',
      fullName: 'Diner One',
      phone: null,
    });

    const res = await GET(
      new Request('http://localhost/api/customer/data-export?customerId=cust-2')
    );
    expect(res.status).toBe(403);
    expect(mocks.exportCustomerData).not.toHaveBeenCalled();
  });

  it('returns downloadable JSON with no-store headers for the authenticated customer', async () => {
    mocks.requireAuth.mockResolvedValue({
      id: 'cust-1',
      email: 'c1@example.com',
      fullName: 'Diner One',
      phone: null,
    });
    mocks.exportCustomerData.mockResolvedValue({
      format: 'dineos-customer-data-export',
      version: 1,
      generatedAt: '2026-12-27T12:00:00.000Z',
      pagination: { pageSize: 100, maxOrders: 5000, exportedOrders: 0, truncated: false },
      profile: { id: 'cust-1', email: 'c1@example.com', fullName: 'Diner One', phone: null },
      restaurants: [],
      orders: [],
      feedback: [],
    });

    const res = await GET(new Request('http://localhost/api/customer/data-export'));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toContain(
      'attachment; filename="dineos-data-export-2026-12-27.json"'
    );
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = await res.json();
    expect(body.profile.id).toBe('cust-1');
    expect(mocks.exportCustomerData).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'cust-1' })
    );
  });
});
