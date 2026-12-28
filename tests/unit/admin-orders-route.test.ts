import { beforeEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, unknown>;

interface QuerySnapshot {
  table: string;
  filters: Array<{ op: string; col: string; value: unknown }>;
  orders: Array<{ col: string; ascending: boolean }>;
  range: { from: number; to: number };
  count: boolean;
}

const state = vi.hoisted(() => ({
  tables: {
    orders: [] as Row[],
    restaurant_tables: [] as Row[],
    receipts: [] as Row[],
    order_items: [] as Row[],
  },
  queries: [] as QuerySnapshot[],
}));

vi.mock('next/server', () => ({
  NextResponse: {
    json: (body: unknown, init?: { status?: number }) =>
      new Response(JSON.stringify(body), {
        status: init?.status ?? 200,
        headers: { 'Content-Type': 'application/json' },
      }),
  },
}));

vi.mock('@/lib/auth/session', () => ({
  requireRestaurantAccess: vi.fn(),
}));

vi.mock('@/lib/db', () => {
  class Query {
    private table: string;
    private filters: Array<{ op: string; col: string; value: unknown }> = [];
    private orders: Array<{ col: string; ascending: boolean }> = [];
    private rangeFrom = 0;
    private rangeTo = Number.MAX_SAFE_INTEGER;
    private countExact = false;

    constructor(table: string) {
      this.table = table;
    }

    select(_columns?: string, options?: { count?: string }) {
      this.countExact = options?.count === 'exact';
      return this;
    }

    eq(col: string, value: unknown) {
      this.filters.push({ op: 'eq', col, value });
      return this;
    }

    in(col: string, values: unknown[]) {
      this.filters.push({ op: 'in', col, value: values });
      return this;
    }

    gte(col: string, value: unknown) {
      this.filters.push({ op: 'gte', col, value });
      return this;
    }

    lte(col: string, value: unknown) {
      this.filters.push({ op: 'lte', col, value });
      return this;
    }

    ilike(col: string, value: unknown) {
      this.filters.push({ op: 'ilike', col, value });
      return this;
    }

    or(expression: string) {
      this.filters.push({ op: 'or', col: '', value: expression });
      return this;
    }

    order(col: string, options: { ascending?: boolean } = {}) {
      this.orders.push({ col, ascending: options.ascending !== false });
      return this;
    }

    range(from: number, to: number) {
      this.rangeFrom = from;
      this.rangeTo = to;
      return this;
    }

    returns() {
      return this;
    }

    private matches(row: Row) {
      return this.filters.every((filter) => {
        const value = row[filter.col];
        if (filter.op === 'eq') return value === filter.value;
        if (filter.op === 'in') return (filter.value as unknown[]).includes(value);
        if (filter.op === 'gte') return String(value ?? '') >= String(filter.value ?? '');
        if (filter.op === 'lte') return String(value ?? '') <= String(filter.value ?? '');
        if (filter.op === 'ilike') {
          const pattern = String(filter.value);
          const term = pattern.slice(1, -1).toLowerCase();
          return String(value ?? '').toLowerCase().includes(term);
        }
        if (filter.op === 'or') {
          const clauses = String(filter.value).split(',');
          return clauses.some((clause) => {
            if (clause.startsWith('order_number.eq.')) {
              return String(row.order_number) === clause.slice('order_number.eq.'.length);
            }
            if (clause.startsWith('table_id.in.(')) {
              const ids = clause.slice('table_id.in.'.length + 1, -1).split(',');
              return ids.includes(String(row.table_id));
            }
            return false;
          });
        }
        return true;
      });
    }

    private sorted(rows: Row[]) {
      return [...rows].sort((a, b) => {
        for (const order of this.orders) {
          const left = String(a[order.col] ?? '');
          const right = String(b[order.col] ?? '');
          if (left === right) continue;
          const cmp = left.localeCompare(right);
          return order.ascending ? cmp : -cmp;
        }
        return 0;
      });
    }

    then(resolve: (value: unknown) => void, reject?: (reason: unknown) => void) {
      try {
        state.queries.push({
          table: this.table,
          filters: [...this.filters],
          orders: [...this.orders],
          range: { from: this.rangeFrom, to: this.rangeTo },
          count: this.countExact,
        });
        const rows = (state.tables as Record<string, Row[]>)[this.table] ?? [];
        const matched = rows.filter((row) => this.matches(row));
        const ordered = this.orders.length ? this.sorted(matched) : matched;
        const page = ordered.slice(this.rangeFrom, this.rangeTo + 1);
        resolve({
          data: page,
          error: null,
          count: this.countExact ? matched.length : null,
        });
      } catch (err) {
        if (reject) reject(err);
        else throw err;
      }
    }
  }

  return {
    requireSupabaseDb: () => ({
      from: (table: string) => new Query(table),
    }),
    unwrapList: (result: { data: unknown[] | null; error: unknown }) => {
      if (result.error) throw new Error('Database operation failed.');
      return result.data ?? [];
    },
  };
});

import { requireRestaurantAccess } from '@/lib/auth/session';
import { PERMISSIONS } from '@/lib/permissions/rbac';
import { GET } from '@/app/api/admin/orders/route';

const actor = {
  memberId: 'member-1',
  restaurantId: 'restaurant-1',
  restaurantSlug: 'test',
  restaurantName: 'Test',
  userId: 'user-1',
  fullName: 'Test User',
  email: 'test@example.com',
  role: 'OWNER' as const,
  status: 'ACTIVE' as const,
  permissions: [],
  authMethod: 'SUPABASE' as const,
};

const req = (path: string) => new Request(`http://localhost${path}`);

function orderRow(index: number): Row {
  return {
    id: `order-${String(index).padStart(3, '0')}`,
    restaurant_id: 'restaurant-1',
    table_id: null,
    table_session_id: null,
    customer_id: null,
    guest_session_id: null,
    order_number: index,
    status: 'COMPLETED',
    subtotal_paise: 1000,
    tax_amount_paise: 0,
    service_charge_paise: 0,
    discount_amount_paise: 0,
    total_amount_paise: 1000,
    payment_status: 'SUCCESS',
    preferred_payment_method: null,
    special_instructions: null,
    idempotency_key: null,
    pricing_snapshot: {},
    inventory_deducted_at: null,
    inventory_restored_at: null,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  state.tables.orders = Array.from({ length: 260 }, (_, index) => orderRow(index + 1));
  state.tables.restaurant_tables = [];
  state.tables.receipts = [];
  state.tables.order_items = [];
  state.queries = [];
  vi.mocked(requireRestaurantAccess).mockResolvedValue(actor);
});

describe('GET /api/admin/orders', () => {
  it('finds an exact order number beyond row 250 with a complete total', async () => {
    const res = await GET(req('/api/admin/orders?search=260'));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.total).toBe(1);
    expect(body.orders.map((order: { orderNumber: number }) => order.orderNumber)).toEqual([260]);
    expect(requireRestaurantAccess).toHaveBeenCalledWith(
      ['OWNER', 'MANAGER'],
      PERMISSIONS.ORDERS_VIEW
    );
    const orderQuery = state.queries.find((query) => query.table === 'orders');
    expect(orderQuery?.filters).toContainEqual({
      op: 'or',
      col: '',
      value: 'order_number.eq.260',
    });
    expect(orderQuery?.range).toEqual({ from: 0, to: 24 });
  });

  it('searches table numbers through restaurant-scoped table IDs', async () => {
    state.tables.restaurant_tables = [
      { id: 'table-300', restaurant_id: 'restaurant-1', table_number: '300' },
    ];
    state.tables.orders[299] = {
      ...orderRow(999),
      id: 'order-table-300',
      table_id: 'table-300',
    };

    const res = await GET(req('/api/admin/orders?search=300'));
    const body = await res.json();

    expect(body.total).toBe(1);
    expect(body.orders[0].orderNumber).toBe(999);
    expect(body.orders[0].tableNumber).toBe('300');
    expect(state.queries.find((query) => query.table === 'restaurant_tables')?.filters).toContainEqual({
      op: 'eq',
      col: 'restaurant_id',
      value: 'restaurant-1',
    });
  });

  it('returns accurate totals and stable page boundaries beyond row 250', async () => {
    const pageTen = await GET(req('/api/admin/orders?page=10&pageSize=25'));
    const pageTenBody = await pageTen.json();
    const pageEleven = await GET(req('/api/admin/orders?page=11&pageSize=25'));
    const pageElevenBody = await pageEleven.json();

    expect(pageTenBody.total).toBe(260);
    expect(pageTenBody.orders).toHaveLength(25);
    expect(pageTenBody.orders[0].id).toBe('order-035');
    expect(pageTenBody.orders.at(-1)?.id).toBe('order-011');
    expect(pageElevenBody.total).toBe(260);
    expect(pageElevenBody.orders).toHaveLength(10);
    expect(pageElevenBody.orders[0].id).toBe('order-010');
    expect(pageElevenBody.orders.at(-1)?.id).toBe('order-001');

    const orderQueries = state.queries.filter((query) => query.table === 'orders');
    expect(orderQueries.at(-2)?.orders).toEqual([
      { col: 'created_at', ascending: false },
      { col: 'id', ascending: false },
    ]);
    expect(orderQueries.at(-2)?.range).toEqual({ from: 225, to: 249 });
    expect(orderQueries.at(-1)?.range).toEqual({ from: 250, to: 274 });
  });
});
