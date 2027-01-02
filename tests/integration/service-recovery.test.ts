import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as cancelRoute } from '@/app/api/admin/service-recovery/[recordId]/cancel/route';
import { GET, POST } from '@/app/api/admin/service-recovery/route';
import { signPayload } from '@/lib/security/crypto';
import { sanitizeAuditLogMetadata } from '@/services/audit/logic';
import { staffAuditLogActions } from '@/lib/validations/schemas';
import { customer, kitchen, manager, other, owner, suspended, waiter } from '../sql/handovers';
import { setupServiceRecovery } from '../sql/service-recovery';
import { one, rows } from '../sql/setup';

const db = new PGlite({ extensions: { pgcrypto } });
let actor: typeof owner | null;
let orders: Awaited<ReturnType<typeof setupServiceRecovery>>;

vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => actor && { value: signPayload({ rawToken: 'test-pin' }) } }),
}));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: async () => null }));

/** Calls a function the way the app does: named arguments, as service_role. */
async function rpc(name: string, args: Record<string, unknown>) {
  const params = Object.keys(args).map((key, i) => `${key} => $${i + 1}`).join(', ');
  return db.transaction(async (tx) => {
    await tx.exec('SET LOCAL ROLE service_role');
    return (await tx.query<{ data: unknown }>(`SELECT public.${name}(${params}) AS data`, Object.values(args))).rows[0].data;
  });
}

// The real role guard runs with synthetic session lookups, and every operation reaches the real SQL.
vi.mock('@/lib/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/db')>()),
  getSupabaseDb: () => ({
    from: (table: string) => {
      let data: object | null = table === 'restaurant_members' ? actor
        : table === 'staff_pin_sessions' ? { member_id: actor!.id, restaurant_id: actor!.restaurant_id } : {};
      return {
        select() { return this; }, gt() { return this; }, is() { return this; },
        eq(column: string, value: unknown) {
          if (column === 'status' && actor!.status !== value) data = null;
          return this;
        },
        maybeSingle: () => ({ data }),
      };
    },
  }),
  requireSupabaseDb: () => ({
    rpc: (name: string, args: Record<string, unknown>) =>
      rpc(name, args).then((data) => ({ data, error: null }), (error) => ({ data: null, error })),
  }),
}));

const url = 'http://localhost/api/admin/service-recovery';
const draft = (extra: object = {}) => ({
  orderNumber: 1, category: 'COMPLIMENTARY_ITEM', reason: 'SECRET late food', details: 'SECRET free dessert',
  valuePaise: 12345, idempotencyKey: randomUUID(), ...extra,
});
const post = (body: unknown, headers?: HeadersInit) =>
  POST(new Request(url, { method: 'POST', body: JSON.stringify(body), headers }));
const cancel = (recordId: string, body: unknown = { reason: 'SECRET wrong order' }) =>
  cancelRoute(new Request(url, { method: 'POST', body: JSON.stringify(body) }), { params: Promise.resolve({ recordId }) });
const list = async (search = '') => (await GET(new Request(url + search))).json();
async function create(extra: object = {}) {
  const response = await post(draft(extra));
  expect(response.status).toBe(201);
  return (await response.json()).id as string;
}
const records = () => rows(db, 'SELECT * FROM service_recovery_records ORDER BY created_at');
const audits = () => rows(db, "SELECT * FROM staff_audit_logs WHERE entity_type = 'service_recovery' ORDER BY created_at");

beforeAll(async () => {
  orders = await setupServiceRecovery(db);
}, 60_000);
beforeEach(async () => {
  actor = manager;
  await db.exec('DELETE FROM service_recovery_records; DELETE FROM staff_audit_logs');
});
afterAll(() => db.close());

describe('who may use it', () => {
  it('lets owners and managers create, list and cancel', async () => {
    for (const member of [owner, manager]) {
      actor = member;
      const id = await create();
      expect((await list()).records[0]).toMatchObject({ id, status: 'ACTIVE' });
      expect((await cancel(id)).status).toBe(200);
    }
  });

  it('refuses everyone else at the API', async () => {
    const id = await create();
    // Owners can grant a waiter this permission, and the role must still keep them out.
    const permittedWaiter = { ...waiter, permissions: ['FEEDBACK_VIEW'] };
    for (const member of [waiter, permittedWaiter, kitchen, customer, suspended, { ...manager, status: 'SUSPENDED' as const }, null]) {
      actor = member;
      // An inactive member has no session at all.
      const status = member?.status === 'ACTIVE' ? 403 : 401;
      expect((await GET(new Request(url))).status).toBe(status);
      expect((await post(draft())).status).toBe(status);
      expect((await cancel(id)).status).toBe(status);
    }
    // The database would answer 403 as well, so check that the route refused first.
    actor = permittedWaiter;
    expect((await (await cancel(id)).json()).error).toContain('Role WAITER is not authorized');
    expect(await records()).toMatchObject([{ id, status: 'ACTIVE' }]);
  });

  it('checks the membership again in the database, past any API check', async () => {
    const id = await create();
    const attempt = async (member: { id: string; user_id: string }) => {
      const who = { p_restaurant_id: owner.restaurant_id, p_actor_user_id: member.user_id, p_actor_member_id: member.id };
      await expect(rpc('rpc_create_service_recovery', {
        ...who, p_order_number: 1, p_link_feedback: false, p_category: 'GOODWILL_CREDIT', p_reason: 'x', p_details: 'x',
        p_value_paise: null, p_idempotency_key: randomUUID(),
      })).rejects.toThrow('RESTRO_ERR:403');
      await expect(rpc('rpc_cancel_service_recovery', { ...who, p_record_id: id, p_reason: 'x' })).rejects.toThrow('RESTRO_ERR:403');
    };
    for (const member of [waiter, kitchen, customer, suspended, other, { ...manager, user_id: waiter.user_id }]) await attempt(member);
    for (const status of ['SUSPENDED', 'REVOKED']) {
      await rows(db, 'UPDATE restaurant_members SET status = $1 WHERE id = $2', [status, manager.id]);
      try {
        await attempt(manager);
      } finally {
        await rows(db, "UPDATE restaurant_members SET status = 'ACTIVE' WHERE id = $1", [manager.id]);
      }
    }
    expect(await records()).toMatchObject([{ id, status: 'ACTIVE' }]);
  });

  it('keeps restaurants apart', async () => {
    const id = await create();
    actor = other;
    expect(await list()).toEqual({ records: [], hasMore: false });
    expect((await cancel(id)).status).toBe(404);
    // Order 2 exists only in the first restaurant, and the restaurant cannot be chosen by the caller.
    expect((await post(draft({ orderNumber: 2 }))).status).toBe(404);
    expect((await post(draft({ restaurantId: owner.restaurant_id }))).status).toBe(400);
    // Order 1 exists in both. The session decides, and a page left open from the other restaurant is refused.
    expect((await post(draft(), { 'X-Recovery-Member': manager.id })).status).toBe(409);
    await create();
    expect((await records()).map((r) => [r.restaurant_id, r.order_id])).toEqual([
      [owner.restaurant_id, orders.order1.id],
      [other.restaurant_id, orders.otherOrder1.id],
    ]);
  });

  it('gives no direct table access and no browser access to the functions', async () => {
    for (const role of ['anon', 'authenticated', 'service_role']) {
      for (const privilege of ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) {
        expect(await one(db, "SELECT has_table_privilege($1, 'service_recovery_records', $2) AS ok", [role, privilege])).toEqual({ ok: false });
      }
      const functions = await rows(db, "SELECT has_function_privilege($1, oid, 'EXECUTE') AS ok FROM pg_proc WHERE proname LIKE 'rpc_%_service_recovery'", [role]);
      expect(functions).toEqual(Array(3).fill({ ok: role === 'service_role' }));
    }
    expect(await one(db, "SELECT relrowsecurity AS rls FROM pg_class WHERE relname = 'service_recovery_records'")).toEqual({ rls: true });
  });
});

describe('creating', () => {
  it('stores the record and one audit row without free text or value', async () => {
    const id = await create({ linkFeedback: true, reason: '  SECRET late food ' });
    expect(await records()).toMatchObject([{
      id, restaurant_id: owner.restaurant_id, order_id: orders.order1.id, feedback_id: orders.order1.feedbackId,
      category: 'COMPLIMENTARY_ITEM', reason: 'SECRET late food', details: 'SECRET free dessert', value_paise: 12345,
      status: 'ACTIVE', created_by: manager.user_id, created_at: expect.any(Date), cancelled_by: null,
    }]);
    const [log, ...more] = await audits();
    expect(more).toEqual([]);
    expect(log).toMatchObject({
      action: 'SERVICE_RECOVERY_CREATED', entity_id: id, restaurant_id: owner.restaurant_id,
      actor_user_id: manager.user_id, actor_member_id: manager.id,
      metadata: { orderId: orders.order1.id, orderNumber: 1, category: 'COMPLIMENTARY_ITEM', status: 'ACTIVE' },
    });
    expect(JSON.stringify(log)).not.toMatch(/SECRET|12345/);
    // The audit page shows all of it and can filter by it.
    expect(sanitizeAuditLogMetadata(log.metadata)).toEqual(log.metadata);
    expect(staffAuditLogActions).toEqual(expect.arrayContaining(['SERVICE_RECOVERY_CREATED', 'SERVICE_RECOVERY_CANCELLED']));
  });

  it('refuses to link feedback that the order does not have, and creates nothing', async () => {
    const response = await post(draft({ orderNumber: 3, linkFeedback: true }));
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'This order has no feedback to link.' });
    expect(await records()).toEqual([]);
    expect(await audits()).toEqual([]);
    await create({ orderNumber: 3 });
  });

  it('cannot hold feedback from another order or an order from another restaurant', async () => {
    const insert = (orderId: string, feedbackId: string | null) => rows(
      db,
      `INSERT INTO service_recovery_records (restaurant_id, order_id, feedback_id, category, reason, details, created_by, idempotency_key)
       VALUES ($1, $2, $3, 'GOODWILL_CREDIT', 'x', 'x', $4, $5)`,
      [owner.restaurant_id, orderId, feedbackId, owner.user_id, randomUUID()]
    );
    await expect(insert(orders.order1.id, orders.order2.feedbackId)).rejects.toThrow('foreign key');
    await expect(insert(orders.otherOrder1.id, null)).rejects.toThrow('foreign key');
    await insert(orders.order1.id, orders.order1.feedbackId);
  });

  it('returns the first record for a retry and refuses the key for other content', async () => {
    const body = draft();
    const first = await (await post(body)).json();
    const retry = await post(body);
    expect(retry.status).toBe(200);
    expect(await retry.json()).toEqual({ ...first, replayed: true });
    for (const change of [{ orderNumber: 2 }, { linkFeedback: true }, { details: 'Other' }, { valuePaise: undefined }]) {
      expect((await post({ ...body, ...change })).status).toBe(409);
    }
    expect(await records()).toHaveLength(1);
    expect(await audits()).toHaveLength(1);
  });

  it('rejects invalid input', async () => {
    for (const bad of [
      { category: 'REFUND' }, { reason: '  ' }, { details: '' }, { details: 'x'.repeat(1001) }, { reason: 'a\0b' },
      { valuePaise: 0 }, { valuePaise: 1.5 }, { orderNumber: undefined }, { idempotencyKey: undefined },
    ]) {
      expect((await post(draft(bad))).status).toBe(400);
    }
    expect((await post(draft({ orderNumber: 99 }))).status).toBe(404);
    expect(await records()).toEqual([]);
  });
});

describe('cancelling', () => {
  it('keeps the row, records who and why, and refuses a second cancel', async () => {
    const id = await create();
    const [before] = await records();
    actor = owner;
    expect((await cancel(id)).status).toBe(200);
    const [after, ...more] = await records();
    expect(more).toEqual([]);
    expect(after).toEqual({
      ...before, status: 'CANCELLED', cancelled_by: owner.user_id, cancelled_at: expect.any(Date), cancel_reason: 'SECRET wrong order',
    });

    actor = manager;
    const second = await cancel(id, { reason: 'Again' });
    expect(second.status).toBe(409);
    expect(await second.json()).toEqual({ error: 'This record is already cancelled.' });
    expect(await records()).toEqual([after]);

    const logs = await audits();
    expect(logs.map((l) => [l.action, l.actor_user_id])).toEqual([
      ['SERVICE_RECOVERY_CREATED', manager.user_id], ['SERVICE_RECOVERY_CANCELLED', owner.user_id],
    ]);
    expect(JSON.stringify(logs)).not.toContain('SECRET');
  });

  it('needs a reason and an existing record', async () => {
    const id = await create();
    for (const body of [{}, { reason: '   ' }, null]) expect((await cancel(id, body)).status).toBe(400);
    expect((await cancel(randomUUID())).status).toBe(404);
    expect((await cancel('nope')).status).toBe(404);
    expect(await records()).toMatchObject([{ status: 'ACTIVE' }]);
  });

  it('undoes the change when the audit row cannot be written', async () => {
    const id = await create();
    await db.exec("ALTER TABLE staff_audit_logs ADD CONSTRAINT broken CHECK (action NOT LIKE 'SERVICE_RECOVERY%') NOT VALID");
    vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect((await cancel(id)).status).toBe(500);
      expect((await post(draft())).status).toBe(500);
    } finally {
      await db.exec('ALTER TABLE staff_audit_logs DROP CONSTRAINT broken');
    }
    expect(await records()).toMatchObject([{ id, status: 'ACTIVE' }]);
  });
});

it('leaves orders, payments, refunds and feedback exactly as they were', async () => {
  const snapshot = () => Promise.all(['orders', 'payments', 'payment_refunds', 'feedback'].map(
    (table) => rows(db, `SELECT to_jsonb(t) AS row, xmin::text FROM ${table} t ORDER BY id`)
  ));
  const before = await snapshot();
  expect(before.map((table) => table.length)).toEqual([4, 4, 4, 3]);
  await cancel(await create({ linkFeedback: true, category: 'GOODWILL_CREDIT' }));
  await create({ orderNumber: 2 });
  expect(await records()).toHaveLength(2);
  expect(await snapshot()).toEqual(before);
});

it('pages through the history, newest first', async () => {
  for (const orderNumber of [1, 2, 3]) await create({ orderNumber, linkFeedback: orderNumber === 2 });
  const first = await list('?limit=2');
  expect(first).toMatchObject({
    hasMore: true,
    records: [{ orderNumber: 3, feedbackRating: null }, { orderNumber: 2, feedbackRating: 2, createdBy: 'Test MANAGER' }],
  });
  expect(await list('?limit=2&page=2')).toMatchObject({ hasMore: false, records: [{ orderNumber: 1 }] });
  for (const bad of ['?page=0', '?limit=51', '?restaurantId=' + other.restaurant_id]) {
    expect((await GET(new Request(url + bad))).status).toBe(400);
  }
});

it('blocks deleting an order or feedback that has a record, but not deleting the restaurant', async () => {
  await create({ linkFeedback: true });
  const before = await records();
  // Undone at the end, because the other tests share these rows.
  await db.exec('BEGIN');
  try {
    for (const [table, id] of [['orders', orders.order1.id], ['feedback', orders.order1.feedbackId]]) {
      await db.exec('SAVEPOINT attempt');
      await expect(db.query(`DELETE FROM ${table} WHERE id = $1`, [id])).rejects.toThrow('foreign key');
      await db.exec('ROLLBACK TO attempt');
    }
    expect(await records()).toEqual(before);
    // What account deletion does to feedback and the order still works and leaves the record alone.
    await db.query('UPDATE feedback SET review = NULL WHERE id = $1', [orders.order1.feedbackId]);
    await db.query('UPDATE orders SET special_instructions = NULL WHERE id = $1', [orders.order1.id]);
    expect(await records()).toEqual(before);
    // Rows without a record are not affected.
    await db.query('DELETE FROM orders WHERE id = $1', [orders.order2.id]);

    // The only parent delete the project has: src/db/seed.ts and supabase/seed.sql.
    await db.query('DELETE FROM restaurants WHERE id = $1', [owner.restaurant_id]);
    expect(await records()).toEqual([]);
    expect(await one(db, 'SELECT count(*)::int AS n FROM orders')).toEqual({ n: 1 });
  } finally {
    await db.exec('ROLLBACK');
  }
});
