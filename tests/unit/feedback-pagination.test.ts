import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const baseTime = new Date('2026-12-01T12:00:00.000Z').getTime();
  const orders = Array.from({ length: 25 }, (_, i) => {
    const idx = i + 1;
    // Give orders 15, 16, 17 identical timestamps so they straddle the 10th/11th page boundary
    const tsOffset = idx >= 15 && idx <= 17 ? 15 : idx;
    return {
      id: `00000000-0000-4000-8000-${String(idx).padStart(12, '0')}`,
      restaurant_id: '22222222-2222-4222-8222-222222222222',
      table_id: '33333333-3333-4333-8333-333333333333',
      table_session_id: '44444444-4444-4444-8444-444444444444',
      customer_id: '55555555-5555-4555-8555-555555555555',
      guest_session_id: null,
      order_number: idx,
      status: 'COMPLETED',
      created_at: new Date(baseTime + tsOffset * 1000).toISOString(),
    };
  });
  return { orders };
});

vi.mock('@/lib/db', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/db')>();
  return {
    ...actual,
    requireSupabaseDb: () => ({
      from: (table: string) => {
        if (table === 'orders') {
          let filterCol = '';
          let filterVal = '';
          let orFilter: string | null = null;
          let maxRows = 50;
          const chain = {
            select: () => chain,
            eq: (col: string, val: string) => {
              filterCol = col;
              filterVal = val;
              return chain;
            },
            in: () => chain,
            or: (expr: string) => {
              orFilter = expr;
              return chain;
            },
            order: () => chain,
            limit: (n: number) => {
              maxRows = n;
              return chain;
            },
            returns: async () => {
              let rows = mocks.orders.filter(
                (o) => (o as Record<string, unknown>)[filterCol] === filterVal
              );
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
              return { data: rows.slice(0, maxRows), error: null };
            },
          };
          return chain;
        }
        if (table === 'feedback') {
          return {
            select: () => ({
              in: () => ({
                returns: async () => ({ data: [], error: null }),
              }),
            }),
          };
        }
        if (table === 'restaurants') {
          return {
            select: () => ({
              in: () => ({
                returns: async () => ({
                  data: [{ id: '22222222-2222-4222-8222-222222222222', name: 'Spice Bistro' }],
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === 'restaurant_tables') {
          return {
            select: () => ({
              in: () => ({
                returns: async () => ({
                  data: [{ id: '33333333-3333-4333-8333-333333333333', table_number: 'T1' }],
                  error: null,
                }),
              }),
            }),
          };
        }
        throw new Error(`Unexpected table: ${table}`);
      },
    }),
  };
});

import {
  decodeFeedbackCursor,
  encodeFeedbackCursor,
  getCustomerFeedbackWorkspace,
} from '@/services/feedback';

describe('Customer Feedback Pagination (#141)', () => {
  it('encodes and decodes cursors and rejects malformed cursors', () => {
    const cursor = encodeFeedbackCursor(
      '2026-12-01T12:00:00.000Z',
      '00000000-0000-4000-8000-000000000001'
    );
    expect(decodeFeedbackCursor(cursor)).toEqual({
      createdAt: '2026-12-01T12:00:00.000Z',
      id: '00000000-0000-4000-8000-000000000001',
    });
    expect(() => decodeFeedbackCursor('not-valid-base64')).toThrow('Invalid pagination cursor.');
  });

  it('rejects invalid pagination limits', async () => {
    await expect(
      getCustomerFeedbackWorkspace({ customerId: '55555555-5555-4555-8555-555555555555', limit: 0 })
    ).rejects.toThrow('Pagination limit must be between 1 and 50.');
    await expect(
      getCustomerFeedbackWorkspace({ customerId: '55555555-5555-4555-8555-555555555555', limit: 51 })
    ).rejects.toThrow('Pagination limit must be between 1 and 50.');
  });

  it('paginates through all 25 eligible orders across multiple pages without skips or duplicates', async () => {
    const seenIds: string[] = [];
    let cursor: string | null = null;
    let pages = 0;

    do {
      const res = await getCustomerFeedbackWorkspace({
        tableSessionId: '44444444-4444-4444-8444-444444444444',
        customerId: '55555555-5555-4555-8555-555555555555',
        cursor,
        limit: 10,
      });
      pages++;
      for (const o of res.orders) {
        seenIds.push(o.id);
      }
      cursor = res.nextCursor;
      if (!res.hasMore) break;
    } while (cursor);

    expect(pages).toBe(3);
    expect(seenIds).toHaveLength(25);
    expect(new Set(seenIds).size).toBe(25);
  });
});
