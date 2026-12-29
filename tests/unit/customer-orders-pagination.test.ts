import { createClient } from '@supabase/supabase-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { signPayload } from '@/lib/security/crypto';
import {
  decodeCustomerOrderCursor,
  encodeCustomerOrderCursor,
  listCustomerOrders,
} from '@/services/orders';
import {
  compareOrdersNewestFirst,
  DEFAULT_CUSTOMER_ORDERS_LIMIT,
  MAX_CUSTOMER_ORDERS_LIMIT,
  parseIsoTimestampToMicros,
} from '@/services/orders/logic';
import type { DbOrderItemRow, DbOrderRow } from '@/types/database';
import { buildOrder, buildOrderItem, fixtureId } from '../fixtures/factories';

const mockGetAuthenticatedUser = vi.fn();
const mockGetValidatedDiningContext = vi.fn();
const mockGetDiningContextCookie = vi.fn();

vi.mock('@/lib/auth/session', async () => {
  const actual = await vi.importActual<typeof import('@/lib/auth/session')>('@/lib/auth/session');
  return {
    ...actual,
    getAuthenticatedUser: mockGetAuthenticatedUser,
    getDiningContextCookie: mockGetDiningContextCookie,
  };
});

vi.mock('@/services/tables', () => ({
  getValidatedDiningContext: mockGetValidatedDiningContext,
}));

const CUSTOMER_ID = fixtureId('profile', 1, 1);
const SESSION_ID = fixtureId('session', 1, 1);
const GUEST_SESSION_ID = 'guest-session-148';
const RESTAURANT_A = fixtureId('restaurant', 1, 1);
const RESTAURANT_B = fixtureId('restaurant', 1, 2);
const TABLE_A = fixtureId('table', 1, 1);
const TABLE_B = fixtureId('table', 1, 2);

function makeOrderId(index: number): string {
  return `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
}

function makeOrderRow(
  index: number,
  overrides: Partial<DbOrderRow> = {}
): DbOrderRow {
  const minute = Math.floor(index / 60);
  const second = index % 60;
  const createdAt = `2026-06-01T10:${String(minute).padStart(2, '0')}:${String(second).padStart(2, '0')}.000000+00:00`;
  return buildOrder({
    id: makeOrderId(index),
    order_number: index,
    restaurant_id: RESTAURANT_A,
    table_id: TABLE_A,
    table_session_id: fixtureId('session', 9, index),
    customer_id: null,
    guest_session_id: null,
    created_at: createdAt,
    updated_at: createdAt,
    ...overrides,
  });
}

function mockSupabaseOrders(
  rows: DbOrderRow[],
  options?: {
    restaurants?: Array<{ id: string; name: string; slug: string }>;
    tables?: Array<{ id: string; table_number: string }>;
    items?: DbOrderItemRow[];
  }
) {
  const orderQueries: URLSearchParams[] = [];
  const restaurants = options?.restaurants ?? [
    { id: RESTAURANT_A, name: 'Spice House', slug: 'spice-house' },
    { id: RESTAURANT_B, name: 'Coast Kitchen', slug: 'coast-kitchen' },
  ];
  const tables = options?.tables ?? [
    { id: TABLE_A, table_number: 'T1' },
    { id: TABLE_B, table_number: 'T2' },
  ];
  const items = options?.items ?? [];

  const http: typeof fetch = async (input) => {
    const url = new URL(String(input));
    const table = url.pathname.split('/').at(-1)!;
    const sp = url.searchParams;

    if (table === 'restaurants') {
      return Response.json(restaurants);
    }
    if (table === 'restaurant_tables') {
      return Response.json(tables);
    }
    if (table === 'order_items') {
      const filter = sp.get('order_id') ?? '';
      return Response.json(
        filter
          ? items.filter((item) => filter.includes(String(item.order_id)))
          : items
      );
    }
    if (table !== 'orders') {
      return Response.json([]);
    }

    orderQueries.push(sp);

    let filtered = [...rows];
    for (const col of ['table_session_id', 'customer_id', 'guest_session_id'] as const) {
      const eqFilter = sp.get(col);
      if (eqFilter?.startsWith('eq.')) {
        const expected = eqFilter.slice(3);
        filtered = filtered.filter((row) => row[col] === expected);
      }
    }

    const orClause = sp.get('or');
    if (orClause) {
      const match = /^[(]created_at\.lt\.([^,]+),and\(created_at\.eq\.([^,]+),id\.lt\.([^)]+)\)[)]$/.exec(
        orClause
      );
      if (!match) {
        return new Response(JSON.stringify({ message: `Unexpected or filter: ${orClause}` }), {
          status: 400,
        });
      }
      const [, ltTs, eqTs, ltId] = match;
      expect(ltTs).toBe(eqTs);
      filtered = filtered.filter((row) => {
        const cmp = compareOrdersNewestFirst(
          { createdAt: row.created_at, id: row.id },
          { createdAt: eqTs, id: ltId }
        );
        // cmp > 0 means row is strictly older than cursor tuple (sorted later in DESC order).
        return cmp > 0;
      });
    }

    filtered.sort((a, b) =>
      compareOrdersNewestFirst(
        { createdAt: a.created_at, id: a.id },
        { createdAt: b.created_at, id: b.id }
      )
    );

    const limit = Number(sp.get('limit') ?? rows.length);
    return Response.json(filtered.slice(0, limit));
  };

  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://example.test');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'test');
  vi.stubGlobal(
    '__restroSupabaseAdmin',
    createClient('https://example.test', 'test', {
      global: { fetch: http },
      auth: { persistSession: false, autoRefreshToken: false },
    })
  );

  return orderQueries;
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe('customer order timestamp & cursor helpers', () => {
  it('parses ISO timestamps with microsecond precision and timezone offsets', () => {
    const a = parseIsoTimestampToMicros('2026-06-01T10:00:00.123456+00:00');
    const b = parseIsoTimestampToMicros('2026-06-01T10:00:00.123457+00:00');
    const z = parseIsoTimestampToMicros('2026-06-01T10:00:00.123456Z');
    const offset = parseIsoTimestampToMicros('2026-06-01T15:30:00.123456+05:30');

    expect(a).not.toBeNull();
    expect(b).not.toBeNull();
    expect(b! > a!).toBe(true);
    expect(z).toBe(a);
    expect(offset).toBe(a);
    expect(parseIsoTimestampToMicros('not-a-timestamp')).toBeNull();
  });

  it('orders newest first by microseconds and breaks exact ties by id descending', () => {
    const newerMicro = {
      id: makeOrderId(1),
      createdAt: '2026-06-01T10:00:00.123789+00:00',
    };
    const olderMicro = {
      id: makeOrderId(9),
      createdAt: '2026-06-01T10:00:00.123111+00:00',
    };
    expect(compareOrdersNewestFirst(newerMicro, olderMicro)).toBeLessThan(0);

    const tieHighId = { id: makeOrderId(2), createdAt: '2026-06-01T10:00:00.123456+00:00' };
    const tieLowId = { id: makeOrderId(1), createdAt: '2026-06-01T10:00:00.123456+00:00' };
    expect(compareOrdersNewestFirst(tieHighId, tieLowId)).toBeLessThan(0);
    expect(compareOrdersNewestFirst(tieLowId, tieHighId)).toBeGreaterThan(0);
  });

  it('round-trips a signed cursor preserving the exact raw Postgres timestamp', () => {
    const row = {
      id: makeOrderId(42),
      created_at: '2026-06-01T10:00:00.123456+00:00',
    };
    const cursor = encodeCustomerOrderCursor(row);
    expect(decodeCustomerOrderCursor(cursor)).toEqual({
      createdAt: row.created_at,
      id: row.id,
    });
    expect(decodeCustomerOrderCursor(undefined)).toBeNull();
    expect(decodeCustomerOrderCursor(null)).toBeNull();
  });

  it('rejects invalid, tampered, malformed, oversized, and expired cursors', () => {
    const valid = encodeCustomerOrderCursor({
      id: makeOrderId(1),
      created_at: '2026-06-01T10:00:00.123456+00:00',
    });
    const [encoded, signature] = valid.split('.');
    const decodedEnvelope = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    const tamperedPayload = Buffer.from(
      JSON.stringify({
        ...decodedEnvelope,
        data: { v: 1, createdAt: '2026-06-01T09:00:00.000000+00:00', id: makeOrderId(2) },
      }),
      'utf8'
    ).toString('base64url');

    const badCursors = [
      '',
      '   ',
      'not-a-cursor',
      `${encoded}.tampered`,
      `${tamperedPayload}.${signature}`,
      'a'.repeat(513),
      signPayload({ v: 2, createdAt: '2026-06-01T10:00:00.000000+00:00', id: makeOrderId(1) }),
      signPayload({
        v: 1,
        createdAt: '2026-06-01T10:00:00.000000+00:00',
        id: makeOrderId(1),
        extra: 'field',
      }),
      signPayload({ v: 1, createdAt: 'invalid-date', id: makeOrderId(1) }),
      signPayload({ v: 1, createdAt: '2026-06-01T10:00:00.000000+00:00', id: 'not-a-uuid' }),
    ];

    for (const bad of badCursors) {
      expect(() => decodeCustomerOrderCursor(bad)).toThrowError(
        expect.objectContaining({ statusCode: 400 })
      );
    }

    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-01T10:00:00Z'));
    const shortLived = signPayload(
      { v: 1, createdAt: '2026-06-01T10:00:00.000000+00:00', id: makeOrderId(1) },
      10
    );
    vi.setSystemTime(new Date('2026-06-01T10:00:11Z'));
    expect(() => decodeCustomerOrderCursor(shortLived)).toThrowError(
      expect.objectContaining({ statusCode: 400 })
    );
  });
});

describe('listCustomerOrders pagination', () => {
  it('returns an empty page when no ownership identifiers are provided', async () => {
    const result = await listCustomerOrders({});
    expect(result).toEqual({ orders: [], nextCursor: null, hasMore: false });
  });

  it('paginates deterministically through more than 50 orders across multiple pages', async () => {
    const rows = Array.from({ length: 125 }, (_, i) =>
      makeOrderRow(i + 1, { customer_id: CUSTOMER_ID })
    );
    const queries = mockSupabaseOrders(rows, {
      items: [
        buildOrderItem({
          id: fixtureId('orderItem', 1, 1),
          order_id: rows[0].id,
          item_name_snapshot: 'Masala Dosa',
        }),
      ],
    });

    const page1 = await listCustomerOrders({ customerId: CUSTOMER_ID });
    expect(page1.orders).toHaveLength(DEFAULT_CUSTOMER_ORDERS_LIMIT);
    expect(page1.hasMore).toBe(true);
    expect(page1.nextCursor).toBeTruthy();

    const page2 = await listCustomerOrders({
      customerId: CUSTOMER_ID,
      cursor: page1.nextCursor,
    });
    expect(page2.orders).toHaveLength(DEFAULT_CUSTOMER_ORDERS_LIMIT);
    expect(page2.hasMore).toBe(true);
    expect(page2.nextCursor).toBeTruthy();

    const page3 = await listCustomerOrders({
      customerId: CUSTOMER_ID,
      cursor: page2.nextCursor,
    });
    expect(page3.orders).toHaveLength(25);
    expect(page3.hasMore).toBe(false);
    expect(page3.nextCursor).toBeNull();

    const allIds = [...page1.orders, ...page2.orders, ...page3.orders].map((o) => o.id);
    const expectedIds = [...rows].reverse().map((r) => r.id);
    expect(allIds).toEqual(expectedIds);
    expect(new Set(allIds).size).toBe(125);
    expect(page3.orders.at(-1)?.items[0]?.itemNameSnapshot).toBe('Masala Dosa');

    // Verify PostgREST order + limit + keyset filter
    expect(queries[0].get('customer_id')).toBe(`eq.${CUSTOMER_ID}`);
    expect(queries[0].get('order')).toBe('created_at.desc,id.desc');
    expect(queries[0].get('limit')).toBe(String(DEFAULT_CUSTOMER_ORDERS_LIMIT + 1));
    expect(queries[1].get('or')).toContain('created_at.lt.');
  });

  it('merges and deduplicates overlapping ownership sources before applying page boundaries', async () => {
    const sharedRows = Array.from({ length: 4 }, (_, i) =>
      makeOrderRow(i + 1, {
        customer_id: CUSTOMER_ID,
        table_session_id: SESSION_ID,
        guest_session_id: GUEST_SESSION_ID,
      })
    );
    const sessionOnly = makeOrderRow(5, { table_session_id: SESSION_ID });
    const customerOnly = makeOrderRow(6, {
      customer_id: CUSTOMER_ID,
      restaurant_id: RESTAURANT_B,
      table_id: TABLE_B,
    });
    const guestOnly = makeOrderRow(7, { guest_session_id: GUEST_SESSION_ID });
    const someoneElses = makeOrderRow(8, {
      customer_id: fixtureId('profile', 9, 9),
      table_session_id: fixtureId('session', 9, 9),
      guest_session_id: 'other-guest',
    });

    const rows = [...sharedRows, sessionOnly, customerOnly, guestOnly, someoneElses];
    const queries = mockSupabaseOrders(rows);

    // Exact boundary test: 4 shared + 3 unique = 7 unique orders.
    // Requesting page size 4 then 3 must return hasMore=false on page 2 even though
    // multiple sources returned overlapping rows.
    const page1 = await listCustomerOrders({
      tableSessionId: SESSION_ID,
      customerId: CUSTOMER_ID,
      guestSessionId: GUEST_SESSION_ID,
      limit: 4,
    });
    expect(page1.orders.map((o) => o.orderNumber)).toEqual([7, 6, 5, 4]);
    expect(page1.hasMore).toBe(true);
    expect(page1.nextCursor).toBeTruthy();

    // Ensure all 3 ownership filters were queried independently.
    expect(queries).toHaveLength(3);
    expect(queries.map((q) => ['table_session_id', 'customer_id', 'guest_session_id'].find((c) => q.has(c))).sort()).toEqual([
      'customer_id',
      'guest_session_id',
      'table_session_id',
    ]);

    const page2 = await listCustomerOrders({
      tableSessionId: SESSION_ID,
      customerId: CUSTOMER_ID,
      guestSessionId: GUEST_SESSION_ID,
      cursor: page1.nextCursor,
      limit: 3,
    });
    expect(page2.orders.map((o) => o.orderNumber)).toEqual([3, 2, 1]);
    expect(page2.hasMore).toBe(false);
    expect(page2.nextCursor).toBeNull();
  });

  it('does not falsely set hasMore when overlapping sources yield more raw rows than unique rows', async () => {
    const overlapping = [1, 2, 3].map((i) =>
      makeOrderRow(i, {
        customer_id: CUSTOMER_ID,
        table_session_id: SESSION_ID,
        guest_session_id: GUEST_SESSION_ID,
      })
    );
    mockSupabaseOrders(overlapping);

    const page = await listCustomerOrders({
      tableSessionId: SESSION_ID,
      customerId: CUSTOMER_ID,
      guestSessionId: GUEST_SESSION_ID,
      limit: 3,
    });
    expect(page.orders).toHaveLength(3);
    expect(page.hasMore).toBe(false);
    expect(page.nextCursor).toBeNull();
  });

  it('paginates stably across identical and sub-millisecond timestamps', async () => {
    const rows = [
      makeOrderRow(1, {
        customer_id: CUSTOMER_ID,
        created_at: '2026-06-01T12:00:00.123100+00:00',
      }),
      makeOrderRow(2, {
        customer_id: CUSTOMER_ID,
        created_at: '2026-06-01T12:00:00.123100+00:00',
      }),
      makeOrderRow(3, {
        customer_id: CUSTOMER_ID,
        created_at: '2026-06-01T12:00:00.123456+00:00',
      }),
      makeOrderRow(4, {
        customer_id: CUSTOMER_ID,
        created_at: '2026-06-01T12:00:00.123456+00:00',
      }),
      makeOrderRow(5, {
        customer_id: CUSTOMER_ID,
        created_at: '2026-06-01T12:00:00.123999+00:00',
      }),
    ];
    mockSupabaseOrders(rows);

    const collected: string[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 4; i += 1) {
      const page = await listCustomerOrders({
        customerId: CUSTOMER_ID,
        cursor,
        limit: 2,
      });
      collected.push(...page.orders.map((o) => o.id));
      if (!page.hasMore) {
        expect(page.nextCursor).toBeNull();
        break;
      }
      cursor = page.nextCursor;
    }

    // Order must be: #5 (.123999), #4 (.123456 higher id), #3 (.123456 lower id),
    // #2 (.123100 higher id), #1 (.123100 lower id)
    expect(collected).toEqual([5, 4, 3, 2, 1].map(makeOrderId));
  });

  it('rejects invalid page sizes and tampered cursors with 400', async () => {
    mockSupabaseOrders([]);
    for (const limit of [0, -1, 1.5, MAX_CUSTOMER_ORDERS_LIMIT + 1]) {
      await expect(
        listCustomerOrders({ customerId: CUSTOMER_ID, limit })
      ).rejects.toMatchObject({ statusCode: 400 });
    }
    await expect(
      listCustomerOrders({ customerId: CUSTOMER_ID, cursor: 'invalid-token' })
    ).rejects.toMatchObject({ statusCode: 400 });
  });
});

describe('GET /api/customer/orders route', () => {
  it('returns paginated metadata and forwards cursor and limit', async () => {
    const rows = [1, 2, 3].map((i) => makeOrderRow(i, { customer_id: CUSTOMER_ID }));
    mockSupabaseOrders(rows);
    mockGetAuthenticatedUser.mockResolvedValue({ id: CUSTOMER_ID });
    mockGetValidatedDiningContext.mockResolvedValue({
      session: { id: SESSION_ID },
      guestSessionId: null,
    });
    mockGetDiningContextCookie.mockResolvedValue(null);

    const { GET } = await import('@/app/api/customer/orders/route');

    const res1 = await GET(new Request('http://localhost/api/customer/orders?limit=2'));
    expect(res1.status).toBe(200);
    const body1 = await res1.json();
    expect(body1.activeSessionId).toBe(SESSION_ID);
    expect(body1.orders.map((o: { orderNumber: number }) => o.orderNumber)).toEqual([3, 2]);
    expect(body1.hasMore).toBe(true);
    expect(typeof body1.nextCursor).toBe('string');

    const res2 = await GET(
      new Request(
        `http://localhost/api/customer/orders?limit=2&cursor=${encodeURIComponent(body1.nextCursor)}`
      )
    );
    expect(res2.status).toBe(200);
    const body2 = await res2.json();
    expect(body2.orders.map((o: { orderNumber: number }) => o.orderNumber)).toEqual([1]);
    expect(body2.hasMore).toBe(false);
    expect(body2.nextCursor).toBeNull();
  });

  it.each([
    'http://localhost/api/customer/orders?cursor=',
    'http://localhost/api/customer/orders?cursor=bad-cursor',
    'http://localhost/api/customer/orders?limit=0',
    `http://localhost/api/customer/orders?limit=${MAX_CUSTOMER_ORDERS_LIMIT + 1}`,
    'http://localhost/api/customer/orders?limit=abc',
    'http://localhost/api/customer/orders?limit=2.5',
    'http://localhost/api/customer/orders?limit=',
  ])('rejects invalid query parameters safely: %s', async (url) => {
    mockGetAuthenticatedUser.mockResolvedValue({ id: CUSTOMER_ID });
    mockGetValidatedDiningContext.mockResolvedValue(null);
    mockGetDiningContextCookie.mockResolvedValue(null);

    const { GET } = await import('@/app/api/customer/orders/route');
    const res = await GET(new Request(url));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBeTruthy();
  });
});
