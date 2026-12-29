import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const baseTime = new Date('2026-12-01T00:00:00.000Z').getTime();
  // 160 records: oldest 10 are 1-star complaints; newest 150 are 5-star non-complaints
  // Records 110, 111, 112 share the exact same created_at timestamp so they straddle the 50th/51st page boundary
  const feedback = Array.from({ length: 160 }, (_, i) => {
    const idx = i + 1;
    const isOldComplaint = idx <= 10;
    const tsIdx = idx >= 110 && idx <= 112 ? 110 : idx;
    return {
      id: `00000000-0000-4000-8000-${String(idx).padStart(12, '0')}`,
      restaurant_id: '22222222-2222-4222-8222-222222222222',
      order_id: `10000000-0000-4000-8000-${String(idx).padStart(12, '0')}`,
      customer_id: null,
      guest_session_id: null,
      overall_rating: isOldComplaint ? 1 : 5,
      food_rating: isOldComplaint ? 1 : 5,
      service_rating: isOldComplaint ? 1 : 5,
      wait_time_rating: isOldComplaint ? 1 : 5,
      review: isOldComplaint ? 'Cold' : 'Great',
      is_complaint: isOldComplaint,
      edit_count: 0,
      created_at: new Date(baseTime + tsIdx * 60_000).toISOString(),
      updated_at: new Date(baseTime + tsIdx * 60_000).toISOString(),
    };
  });
  return { feedback };
});

vi.mock('@/lib/db', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/db')>();
  return {
    ...actual,
    requireSupabaseDb: () => ({
      from: (table: string) => {
        if (table === 'feedback') {
          let restId = '';
          let fromIso: string | null = null;
          let toLtIso: string | null = null;
          let complaintsOnly = false;
          let orFilter: string | null = null;
          let maxRows: number | null = null;
          let rangeFrom: number | null = null;
          let rangeTo: number | null = null;
          const chain = {
            select: () => chain,
            eq: (col: string, val: unknown) => {
              if (col === 'restaurant_id') restId = String(val);
              if (col === 'is_complaint') complaintsOnly = Boolean(val);
              return chain;
            },
            gte: (_col: string, val: string) => {
              fromIso = val;
              return chain;
            },
            lt: (_col: string, val: string) => {
              toLtIso = val;
              return chain;
            },
            or: (expr: string) => {
              orFilter = expr;
              return chain;
            },
            order: () => chain,
            limit: (n: number) => {
              maxRows = n;
              return chain;
            },
            range: (from: number, to: number) => {
              rangeFrom = from;
              rangeTo = to;
              return chain;
            },
            returns: async () => {
              let rows = mocks.feedback.filter((r) => r.restaurant_id === restId);
              if (fromIso) rows = rows.filter((r) => r.created_at >= fromIso!);
              if (toLtIso) rows = rows.filter((r) => r.created_at < toLtIso!);
              if (complaintsOnly) rows = rows.filter((r) => r.is_complaint);
              if (orFilter) {
                const match = orFilter.match(
                  /created_at\.lt\.([^,]+),and\(created_at\.eq\.([^,]+),id\.lt\.([^)]+)\)/
                );
                if (match) {
                  const [, cAt, , cId] = match;
                  rows = rows.filter((r) => {
                    const tDiff = new Date(r.created_at).getTime() - new Date(cAt).getTime();
                    if (tDiff < 0) return true;
                    if (tDiff === 0) return r.id.localeCompare(cId) < 0;
                    return false;
                  });
                }
              }
              rows.sort((a, b) => {
                const tDiff = new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
                if (tDiff !== 0) return tDiff;
                return b.id.localeCompare(a.id);
              });
              if (rangeFrom !== null && rangeTo !== null) {
                return { data: rows.slice(rangeFrom, rangeTo + 1), error: null };
              }
              return { data: maxRows ? rows.slice(0, maxRows) : rows, error: null };
            },
          };
          return chain;
        }
        if (table === 'orders') {
          return {
            select: () => ({
              in: () => ({
                returns: async () => ({ data: [], error: null }),
              }),
            }),
          };
        }
        throw new Error(`Unexpected table: ${table}`);
      },
    }),
  };
});

import { listAdminFeedback } from '@/services/feedback';

describe('Admin Feedback Pagination & Complete Analytics (#138)', () => {
  const restaurantId = '22222222-2222-4222-8222-222222222222';

  it('calculates analytics over all 160 records even on page 1 and traverses all pages', async () => {
    const seenIds: string[] = [];
    let cursor: string | null = null;
    let pages = 0;

    do {
      const res = await listAdminFeedback(restaurantId, { cursor, limit: 50 });
      pages++;
      // Analytics must reflect all 160 records on every page, not just the 50-row page
      expect(res.analytics.count).toBe(160);
      expect(res.analytics.complaintsCount).toBe(10);
      // (150 * 5 + 10 * 1) / 160 = 760 / 160 = 4.75
      expect(res.analytics.averageOverall).toBe(4.75);

      for (const f of res.feedback) {
        seenIds.push(f.id);
      }
      cursor = res.pagination.nextCursor;
      if (!res.pagination.hasMore) break;
    } while (cursor);

    expect(pages).toBe(4);
    expect(seenIds).toHaveLength(160);
    expect(new Set(seenIds).size).toBe(160);
  });

  it('applies complaintsOnly filter consistently to both feedback and analytics', async () => {
    const res = await listAdminFeedback(restaurantId, { complaintsOnly: true, limit: 25 });
    expect(res.analytics.count).toBe(10);
    expect(res.analytics.complaintsCount).toBe(10);
    expect(res.analytics.averageOverall).toBe(1);
    expect(res.feedback).toHaveLength(10);
    expect(res.pagination.hasMore).toBe(false);
  });

  it('includes full end-date calendar day in UTC and returns empty state when no records match', async () => {
    const inRange = await listAdminFeedback(restaurantId, {
      from: '2026-12-01',
      to: '2026-12-01',
      limit: 25,
    });
    expect(inRange.analytics.count).toBe(160);

    const empty = await listAdminFeedback(restaurantId, {
      from: '2026-12-10',
      to: '2026-12-11',
      limit: 25,
    });
    expect(empty.analytics.count).toBe(0);
    expect(empty.feedback).toHaveLength(0);
    expect(empty.pagination.hasMore).toBe(false);
    expect(empty.pagination.nextCursor).toBeNull();
  });

  it('batches analytics beyond the 1,000-row Supabase limit (1,005 records)', async () => {
    const original = [...mocks.feedback];
    const baseTime = new Date('2026-12-02T00:00:00.000Z').getTime();
    mocks.feedback.length = 0;
    for (let i = 1; i <= 1005; i++) {
      const isOldComplaint = i <= 5;
      mocks.feedback.push({
        id: `00000000-0000-4000-9000-${String(i).padStart(12, '0')}`,
        restaurant_id: restaurantId,
        order_id: `10000000-0000-4000-9000-${String(i).padStart(12, '0')}`,
        customer_id: null,
        guest_session_id: null,
        overall_rating: isOldComplaint ? 1 : 5,
        food_rating: isOldComplaint ? 1 : 5,
        service_rating: isOldComplaint ? 1 : 5,
        wait_time_rating: isOldComplaint ? 1 : 5,
        review: isOldComplaint ? 'Cold' : 'Great',
        is_complaint: isOldComplaint,
        edit_count: 0,
        created_at: new Date(baseTime + i * 1000).toISOString(),
        updated_at: new Date(baseTime + i * 1000).toISOString(),
      });
    }

    try {
      const page1 = await listAdminFeedback(restaurantId, { limit: 100 });
      expect(page1.analytics.count).toBe(1005);
      expect(page1.analytics.complaintsCount).toBe(5);
      expect(page1.analytics.averageOverall).toBe(4.98);
      expect(page1.feedback).toHaveLength(100);
      expect(page1.pagination.hasMore).toBe(true);

      const page2 = await listAdminFeedback(restaurantId, {
        cursor: page1.pagination.nextCursor,
        limit: 100,
      });
      expect(page2.analytics.count).toBe(1005);
      expect(page2.feedback).toHaveLength(100);
      const overlap = page2.feedback.filter((r) => page1.feedback.some((p) => p.id === r.id));
      expect(overlap).toHaveLength(0);
    } finally {
      mocks.feedback.length = 0;
      mocks.feedback.push(...original);
    }
  });
});
