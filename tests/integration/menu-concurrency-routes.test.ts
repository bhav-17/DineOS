import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthError } from '@/lib/auth/session';

const ITEM_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CATEGORY_ID = '11111111-1111-4111-8111-111111111111';
const REST_A = 'rrrrrrrr-rrrr-4rrr-8rrr-rrrrrrrrrrrr';
const REST_B = 'ssssssss-ssss-4sss-8sss-ssssssssssss';

type Row = Record<string, unknown>;

const state = {
  actor: {
    userId: 'user-1',
    memberId: 'member-1',
    restaurantId: REST_A,
    role: 'MANAGER',
    permissions: ['MENU_MANAGE'],
  },
  authError: null as AuthError | null,
  categories: [] as Row[],
  items: [] as Row[],
  customizations: [] as Row[],
  audits: [] as Row[],
  rpcCalls: [] as Array<{ fn: string; params: Record<string, unknown> }>,
};

function matches(row: Row, filters: Array<[string, unknown]>, nulls: string[]) {
  for (const [k, v] of filters) {
    if (row[k] !== v) return false;
  }
  for (const k of nulls) {
    if (row[k] !== null && row[k] !== undefined) return false;
  }
  return true;
}

function makeFakeDb() {
  return {
    from(table: string) {
      const filters: Array<[string, unknown]> = [];
      const nulls: string[] = [];
      let inFilter: [string, unknown[]] | null = null;
      let updatePayload: Row | null = null;
      let insertPayload: Row | null = null;

      const getTable = (): Row[] => {
        if (table === 'menu_items') return state.items;
        if (table === 'menu_categories') return state.categories;
        if (table === 'menu_item_customizations') return state.customizations;
        if (table === 'staff_audit_logs') return state.audits;
        return [];
      };

      const execute = (): Row[] => {
        const list = getTable();
        if (insertPayload) {
          const row = { id: `gen-${list.length + 1}`, ...insertPayload };
          list.push(row);
          return [row];
        }
        const matched = list.filter((row) => {
          if (!matches(row, filters, nulls)) return false;
          if (inFilter && !inFilter[1].includes(row[inFilter[0]])) return false;
          return true;
        });
        if (updatePayload) {
          for (const row of matched) {
            Object.assign(row, updatePayload);
          }
        }
        return matched.map((row) => ({ ...row }));
      };

      const chain = {
        select() {
          return chain;
        },
        update(payload: Row) {
          updatePayload = payload;
          return chain;
        },
        insert(payload: Row) {
          insertPayload = payload;
          return Promise.resolve({ data: execute(), error: null });
        },
        eq(col: string, val: unknown) {
          filters.push([col, val]);
          return chain;
        },
        is(col: string, val: unknown) {
          if (val === null) nulls.push(col);
          else filters.push([col, val]);
          return chain;
        },
        in(col: string, vals: unknown[]) {
          inFilter = [col, vals];
          return chain;
        },
        order() {
          return chain;
        },
        limit() {
          return chain;
        },
        returns() {
          return Promise.resolve({ data: execute(), error: null });
        },
        maybeSingle() {
          const rows = execute();
          return Promise.resolve({ data: rows[0] ?? null, error: null });
        },
        single() {
          const rows = execute();
          return Promise.resolve(
            rows[0] ? { data: rows[0], error: null } : { data: null, error: { message: 'Not found' } }
          );
        },
      };
      return chain;
    },
    async rpc(fn: string, params: Record<string, unknown>) {
      state.rpcCalls.push({ fn, params });
      if (fn === 'rpc_update_menu_item') {
        const item = state.items.find(
          (i) =>
            i.id === params.p_item_id &&
            i.restaurant_id === params.p_restaurant_id &&
            i.is_archived === false
        );
        if (!item) return { data: null, error: { message: 'RESTRO_ERR:404:Menu item not found.' } };
        if (params.p_name) item.name = params.p_name;
        if (params.p_price_paise !== null) item.price_paise = params.p_price_paise;
        item.updated_at = new Date().toISOString();
        return { data: { item: { ...item }, customizations: [] }, error: null };
      }
      return { data: null, error: { message: `Unexpected RPC ${fn}` } };
    },
  };
}

vi.mock('@/lib/auth/session', () => ({
  AuthError: class AuthError extends Error {
    statusCode: number;
    constructor(message: string, statusCode = 401) {
      super(message);
      this.statusCode = statusCode;
    }
  },
  requireRestaurantAccess: vi.fn(async () => {
    if (state.authError) throw state.authError;
    return state.actor;
  }),
}));

vi.mock('@/lib/db', async () => {
  const actual = await vi.importActual<typeof import('@/lib/db')>('@/lib/db');
  return {
    ...actual,
    requireSupabaseDb: () => makeFakeDb(),
  };
});

vi.mock('@/services/menu/images', () => ({
  removeUnusedMenuImages: vi.fn(async () => undefined),
}));

import { GET as getMenu } from '@/app/api/admin/menu/route';
import { PATCH as patchMenuItem, DELETE as deleteMenuItem } from '@/app/api/admin/menu/[itemId]/route';
import { PATCH as patchTranslations } from '@/app/api/admin/menu/translations/route';
import { POST as postMenuCsv } from '@/app/api/admin/menu/csv/route';
import { MENU_CSV_COLUMNS } from '@/services/menu/csv';

function seedItem(overrides: Partial<Row> = {}): Row {
  return {
    id: ITEM_ID,
    restaurant_id: REST_A,
    category_id: CATEGORY_ID,
    name: 'Paneer Tikka',
    description: 'Smoky',
    price_paise: 24900,
    image_url: null,
    dietary_type: 'VEG',
    prep_time_minutes: 15,
    availability_windows: null,
    translations: {},
    is_available: true,
    is_popular: false,
    is_recommended: false,
    is_archived: false,
    created_at: '2027-01-01T07:00:00.000Z',
    updated_at: '2027-01-01T08:00:00.123456+00:00',
    ...overrides,
  };
}

describe('menu item optimistic concurrency routes (#203)', () => {
  beforeEach(() => {
    state.authError = null;
    state.actor = {
      userId: 'user-1',
      memberId: 'member-1',
      restaurantId: REST_A,
      role: 'MANAGER',
      permissions: ['MENU_MANAGE'],
    };
    state.categories = [
      {
        id: CATEGORY_ID,
        restaurant_id: REST_A,
        name: 'Starters',
        description: null,
        display_order: 0,
        is_active: true,
        archived_at: null,
        created_at: '2027-01-01T07:00:00.000Z',
        updated_at: '2027-01-01T07:00:00.000Z',
      },
    ];
    state.items = [seedItem()];
    state.customizations = [];
    state.audits = [];
    state.rpcCalls = [];
  });

  it('sets private, no-store on GET /api/admin/menu so editors always load fresh timestamps', async () => {
    const res = await getMenu();
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
  });

  it('allows only one of two simultaneous PATCH requests with the same expectedUpdatedAt', async () => {
    const initialToken = state.items[0].updated_at as string;
    const reqA = new Request(`http://localhost/api/admin/menu/${ITEM_ID}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Paneer Tikka Special', pricePaise: 29900, expectedUpdatedAt: initialToken }),
    });
    const reqB = new Request(`http://localhost/api/admin/menu/${ITEM_ID}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ isAvailable: false, expectedUpdatedAt: initialToken }),
    });

    const [resA, resB] = await Promise.all([
      patchMenuItem(reqA, { params: Promise.resolve({ itemId: ITEM_ID }) }),
      patchMenuItem(reqB, { params: Promise.resolve({ itemId: ITEM_ID }) }),
    ]);

    expect([resA.status, resB.status].sort()).toEqual([200, 409]);

    const conflictRes = resA.status === 409 ? resA : resB;
    const successRes = resA.status === 200 ? resA : resB;
    const successJson = await successRes.json();
    const conflictJson = await conflictRes.json();

    expect(conflictJson.code).toBe('MENU_ITEM_CONFLICT');
    expect(conflictJson.expectedUpdatedAt).toBe(initialToken);
    expect(conflictJson.currentUpdatedAt).toBe(successJson.item.updatedAt);
    expect(conflictJson.currentItem.name).toBe(successJson.item.name);
    expect(conflictJson.currentItem.pricePaise).toBe(successJson.item.pricePaise);
    expect(state.audits).toHaveLength(1);
  });

  it('blocks stale customization updates before invoking rpc_update_menu_item', async () => {
    const res = await patchMenuItem(
      new Request(`http://localhost/api/admin/menu/${ITEM_ID}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Stale Edit',
          expectedUpdatedAt: '2027-01-01T07:59:59.000Z',
          customizations: [
            {
              groupName: 'Portion',
              optionType: 'VARIANT',
              name: 'Large',
              priceDeltaPaise: 5000,
              isRequired: false,
              maxSelections: 1,
              isAvailable: true,
              displayOrder: 0,
            },
          ],
        }),
      }),
      { params: Promise.resolve({ itemId: ITEM_ID }) }
    );
    expect(res.status).toBe(409);
    const json = await res.json();
    expect(json.code).toBe('MENU_ITEM_CONFLICT');
    expect(state.rpcCalls).toHaveLength(0);
    expect(state.items[0].name).toBe('Paneer Tikka');
  });

  it('preserves RBAC 403 and tenant isolation 404 on menu updates', async () => {
    state.authError = new AuthError('Insufficient permissions', 403);
    const forbidden = await patchMenuItem(
      new Request(`http://localhost/api/admin/menu/${ITEM_ID}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Blocked', expectedUpdatedAt: state.items[0].updated_at }),
      }),
      { params: Promise.resolve({ itemId: ITEM_ID }) }
    );
    expect(forbidden.status).toBe(403);

    state.authError = null;
    state.items[0].restaurant_id = REST_B;
    const crossTenant = await patchMenuItem(
      new Request(`http://localhost/api/admin/menu/${ITEM_ID}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Cross Tenant', expectedUpdatedAt: state.items[0].updated_at }),
      }),
      { params: Promise.resolve({ itemId: ITEM_ID }) }
    );
    expect(crossTenant.status).toBe(404);
  });

  it('rejects stale DELETE archive requests with 409 and accepts fresh tokens or empty legacy bodies', async () => {
    const stale = await deleteMenuItem(
      new Request(`http://localhost/api/admin/menu/${ITEM_ID}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ expectedUpdatedAt: '2027-01-01T07:59:59.000Z' }),
      }),
      { params: Promise.resolve({ itemId: ITEM_ID }) }
    );
    expect(stale.status).toBe(409);
    expect(state.items[0].is_archived).toBe(false);

    const legacy = await deleteMenuItem(
      new Request(`http://localhost/api/admin/menu/${ITEM_ID}`, { method: 'DELETE' }),
      { params: Promise.resolve({ itemId: ITEM_ID }) }
    );
    expect(legacy.status).toBe(200);
    expect(state.items[0].is_archived).toBe(true);
  });

  it('detects stale translation edits and advances updated_at on success', async () => {
    const initialToken = state.items[0].updated_at as string;
    const ok = await patchTranslations(
      new Request('http://localhost/api/admin/menu/translations', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          kind: 'item',
          id: ITEM_ID,
          translations: { hi: { name: 'पनीर टिक्का' } },
          expectedUpdatedAt: initialToken,
        }),
      })
    );
    expect(ok.status).toBe(200);
    const okJson = await ok.json();
    expect(okJson.updatedAt).not.toBe(initialToken);

    const stale = await patchTranslations(
      new Request('http://localhost/api/admin/menu/translations', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          kind: 'item',
          id: ITEM_ID,
          translations: { es: { name: 'Paneer' } },
          expectedUpdatedAt: initialToken,
        }),
      })
    );
    expect(stale.status).toBe(409);
    const staleJson = await stale.json();
    expect(staleJson.code).toBe('MENU_ITEM_CONFLICT');
    expect(staleJson.currentTranslations).toEqual({ hi: { name: 'पनीर टिक्का' } });
  });

  it('reports per-row conflict when CSV apply uses a stale preview version', async () => {
    const header = MENU_CSV_COLUMNS.join(',');
    const csv = [
      header,
      `${ITEM_ID},Starters,Paneer CSV,,199,VEG,15,,true,false,false`,
    ].join('\n');

    const res = await postMenuCsv(
      new Request('http://localhost/api/admin/menu/csv', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          csv,
          mode: 'apply',
          expectedVersions: { [ITEM_ID]: '2027-01-01T07:59:59.000Z' },
        }),
      })
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.report.updated).toBe(0);
    expect(json.report.failed).toBe(1);
    expect(json.report.rows[0].message).toMatch(/changed by another staff member/i);
    expect(state.items[0].name).toBe('Paneer Tikka');
  });
});
