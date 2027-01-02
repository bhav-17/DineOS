import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthError } from '@/lib/auth/session';

const mocks = vi.hoisted(() => ({
  getAuthenticatedUser: vi.fn(),
  requireAuth: vi.fn(),
  maybeSingle: vi.fn(),
  upsert: vi.fn(),
}));

vi.mock('@/lib/auth/session', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/auth/session')>();
  return {
    ...actual,
    getAuthenticatedUser: mocks.getAuthenticatedUser,
    requireAuth: mocks.requireAuth,
  };
});

vi.mock('@/lib/db', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/db')>();
  return {
    ...actual,
    requireSupabaseDb: () => ({
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: mocks.maybeSingle,
          }),
        }),
        upsert: mocks.upsert,
      }),
    }),
  };
});

import { GET, PUT } from '@/app/api/customer/preferences/route';

describe('/api/customer/preferences', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns default empty preferences for unauthenticated guests on GET', async () => {
    mocks.getAuthenticatedUser.mockResolvedValue(null);
    const res = await GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      authenticated: false,
      dietaryTags: [],
      filterEnabled: true,
    });
  });

  it('rejects unauthenticated PUT requests with 401', async () => {
    mocks.requireAuth.mockRejectedValue(new AuthError('Authentication required', 401));
    const res = await PUT(
      new Request('http://localhost/api/customer/preferences', {
        method: 'PUT',
        body: JSON.stringify({ dietaryTags: ['VEG'], filterEnabled: true }),
      })
    );
    expect(res.status).toBe(401);
  });

  it('loads and saves customer-scoped dietary preferences', async () => {
    mocks.getAuthenticatedUser.mockResolvedValue({ id: 'cust-1' });
    mocks.maybeSingle.mockResolvedValue({
      data: { dietary_tags: ['VEGAN'], filter_enabled: false },
      error: null,
    });
    const getRes = await GET();
    expect(getRes.status).toBe(200);
    expect(await getRes.json()).toEqual({
      authenticated: true,
      dietaryTags: ['VEGAN'],
      filterEnabled: false,
    });

    mocks.requireAuth.mockResolvedValue({ id: 'cust-1' });
    mocks.upsert.mockResolvedValue({ error: null });
    const putRes = await PUT(
      new Request('http://localhost/api/customer/preferences', {
        method: 'PUT',
        body: JSON.stringify({ dietaryTags: ['VEG', 'VEGAN'], filterEnabled: true }),
      })
    );
    expect(putRes.status).toBe(200);
    expect(await putRes.json()).toEqual({
      authenticated: true,
      dietaryTags: ['VEG', 'VEGAN'],
      filterEnabled: true,
    });
  });
});
