import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { type AlertFixture, seedAlertFixture } from './alerts';
import { type Json, one, rows, setupSchema } from './setup';

const mocks = vi.hoisted(() => ({ requireSupabaseDb: vi.fn(), notifyRestaurantStaff: vi.fn() }));
vi.mock('@/lib/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/db')>()),
  requireSupabaseDb: mocks.requireSupabaseDb,
}));
vi.mock('@/services/notifications', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/notifications')>()),
  notifyRestaurantStaff: mocks.notifyRestaurantStaff,
}));

import {
  createSupportRequest,
  type CustomerIdentity,
  listCustomerSupportRequests,
  listStaffSupportRequests,
  updateSupportRequest,
} from '@/services/support';
import type { SupportCategory } from '@/services/support/logic';

const db = new PGlite({ extensions: { pgcrypto } });
let fx: AlertFixture;
let orderNumber = 0;

/** The parts of the Supabase client this service uses, run against the real schema. */
function supabaseShim() {
  const settle = async (run: () => Promise<Json>) => {
    try {
      return { data: await run(), error: null };
    } catch (error) {
      return { data: null, error };
    }
  };
  return {
    from: (table: string) => ({
      select: (columns: string) => {
        const where: string[] = [];
        const params: unknown[] = [];
        let tail = '';
        const bind = (value: unknown) => `$${params.push(value)}`;
        const run = () =>
          rows(
            db,
            `SELECT to_jsonb(q) AS row FROM (SELECT ${columns} FROM ${table}
             ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ${tail}) q`,
            params
          ).then((found) => found.map((r) => r.row));
        const query = {
          eq: (c: string, v: unknown) => (where.push(`${c} = ${bind(v)}`), query),
          neq: (c: string, v: unknown) => (where.push(`${c} <> ${bind(v)}`), query),
          in: (c: string, v: unknown[]) => (where.push(`${c} = ANY(${bind(v)})`), query),
          order: (c: string, o: { ascending: boolean }) => ((tail = `ORDER BY ${c} ${o.ascending ? 'ASC' : 'DESC'}`), query),
          limit: (n: number) => ((tail += ` LIMIT ${n}`), query),
          returns: () => settle(run),
          maybeSingle: () => settle(async () => (await run())[0] ?? null),
        };
        return query;
      },
      upsert: (row: Record<string, unknown>) =>
        settle(() =>
          rows(
            db,
            `INSERT INTO ${table} (${Object.keys(row).join(', ')})
             VALUES (${Object.keys(row).map((_, i) => `$${i + 1}`).join(', ')}) ON CONFLICT (id) DO NOTHING`,
            Object.values(row)
          )
        ),
    }),
    rpc: (fn: string, params: Record<string, unknown>) =>
      settle(async () => {
        const args = Object.keys(params).map((name, i) => `${name} => $${i + 1}`).join(', ');
        return (await one(db, `SELECT public.${fn}(${args}) AS result`, Object.values(params))).result;
      }),
  };
}

const nobody: CustomerIdentity = { tableSessionId: null, customerId: null, guestSessionId: null };

async function newOrder({ status = 'SERVED', updatedAt = new Date(), customerId = null as string | null } = {}) {
  const guest = `guest-${randomUUID()}`;
  const { id } = await one(
    db,
    `INSERT INTO orders (restaurant_id, order_number, status, subtotal_paise, total_amount_paise, guest_session_id, customer_id, updated_at)
     VALUES ($1, $2, $3, 1000, 1000, $4, $5, $6) RETURNING id`,
    [fx.restaurantId, ++orderNumber, status, guest, customerId, updatedAt.toISOString()]
  );
  return { id: id as string, owner: { ...nobody, guestSessionId: guest } };
}

type Order = Awaited<ReturnType<typeof newOrder>>;
const report = (
  order: Order,
  {
    category = 'MISSING_ITEM',
    description = 'No naan',
    key = randomUUID(),
    as = order.owner,
  }: { category?: SupportCategory; description?: string; key?: string; as?: CustomerIdentity } = {}
) => createSupportRequest(order.id, as, { category, description, idempotencyKey: key }, null);

const audit = (requestId: string) =>
  rows(
    db,
    `SELECT action, actor_user_id, metadata FROM staff_audit_logs
     WHERE entity_type = 'support_request' AND entity_id = $1 ORDER BY created_at`,
    [requestId]
  );

beforeAll(async () => {
  await setupSchema(db);
  const sql = readFileSync(
    path.resolve(__dirname, '../../supabase/migrations/00030_order_support_requests.sql'),
    'utf8'
  );
  await db.exec(sql);
  // Applied twice to prove it can be re-run.
  await db.exec(sql);
  fx = await seedAlertFixture(db);
}, 60_000);

beforeEach(() => {
  mocks.requireSupabaseDb.mockReturnValue(supabaseShim());
  mocks.notifyRestaurantStaff.mockResolvedValue([]);
});

afterAll(() => db.close());

describe('reporting an order issue', () => {
  it('saves the report, writes an audit row and notifies staff', async () => {
    const order = await newOrder();
    const { id, replayed } = await report(order);

    expect(replayed).toBe(false);
    expect(await audit(id)).toMatchObject([
      { action: 'SUPPORT_REQUEST_CREATED', actor_user_id: null, metadata: { orderId: order.id, category: 'MISSING_ITEM' } },
    ]);
    expect(mocks.notifyRestaurantStaff).toHaveBeenCalledWith(
      expect.objectContaining({ restaurantId: fx.restaurantId, roles: ['OWNER', 'MANAGER', 'WAITER'] })
    );
  });

  it('keeps the report when the staff notification fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.notifyRestaurantStaff.mockRejectedValue(new Error('down'));
    await expect(report(await newOrder())).resolves.toMatchObject({ replayed: false });
  });

  it('refuses an order the customer cannot view, with the same answer as a missing order', async () => {
    const order = await newOrder();
    for (const as of [nobody, { ...nobody, guestSessionId: 'someone-else' }, { ...nobody, customerId: randomUUID() }]) {
      await expect(report(order, { as })).rejects.toMatchObject({ statusCode: 404, message: 'Order not found.' });
      await expect(listCustomerSupportRequests(order.id, as)).rejects.toMatchObject({ statusCode: 404 });
    }
    await expect(report({ ...order, id: randomUUID() })).rejects.toMatchObject({ statusCode: 404 });
    await expect(report({ ...order, id: 'not-a-uuid' })).rejects.toMatchObject({ statusCode: 404 });
  });

  it('returns the first report when the same submission is repeated', async () => {
    const order = await newOrder();
    const first = await report(order, { key: 'same-key-1' });
    mocks.notifyRestaurantStaff.mockClear();

    expect(await report(order, { key: 'same-key-1' })).toEqual({ id: first.id, replayed: true });
    expect(mocks.notifyRestaurantStaff).not.toHaveBeenCalled();
    await expect(report(order, { key: 'same-key-1', description: 'Other text' })).rejects.toMatchObject({ statusCode: 409 });
  });

  it('allows one unresolved report per problem type', async () => {
    const order = await newOrder();
    const { id } = await report(order);
    await expect(report(order)).rejects.toMatchObject({ statusCode: 409 });

    await updateSupportRequest(fx.manager, id, { action: 'RESOLVE', expectedVersion: 1 }, null);
    await expect(report(order)).resolves.toMatchObject({ replayed: false });
    // The older report cannot come back next to the newer one.
    await expect(
      updateSupportRequest(fx.manager, id, { action: 'REOPEN', expectedVersion: 2 }, null)
    ).rejects.toMatchObject({ statusCode: 409 });
  });

  it('limits closed orders to 24 hours and cancelled orders to payment concerns', async () => {
    const old = new Date(Date.now() - 25 * 60 * 60 * 1000);
    await expect(report(await newOrder({ status: 'COMPLETED', updatedAt: old }))).rejects.toMatchObject({ statusCode: 409 });
    await expect(report(await newOrder({ status: 'COMPLETED' }))).resolves.toBeTruthy();
    // An order that is still open can be reported however old it is.
    await expect(report(await newOrder({ status: 'PREPARING', updatedAt: old }))).resolves.toBeTruthy();

    const cancelled = await newOrder({ status: 'CANCELLED' });
    await expect(report(cancelled)).rejects.toMatchObject({ statusCode: 409 });
    await expect(report(cancelled, { category: 'PAYMENT' })).resolves.toBeTruthy();
  });
});

describe('handling a request', () => {
  it('shows the customer replies but not notes, assignment or staff identity', async () => {
    const order = await newOrder();
    const { id } = await report(order);
    await updateSupportRequest(fx.manager, id, { action: 'ASSIGN', assigneeUserId: fx.waiter1.userId, expectedVersion: 1 }, null);
    await updateSupportRequest(fx.waiter1, id, { action: 'ADD_NOTE', message: 'SECRET kitchen forgot', expectedVersion: 2 }, null);
    await updateSupportRequest(fx.waiter1, id, { action: 'RESPOND', message: 'Naan is on the way', expectedVersion: 3 }, null);

    const view = await listCustomerSupportRequests(order.id, order.owner);
    expect(view.requests).toHaveLength(1);
    expect(view.requests[0]).toMatchObject({ status: 'IN_PROGRESS', description: 'No naan' });
    expect(view.requests[0].updates.map((u) => [u.kind, u.message])).toEqual([
      ['CREATED', null],
      ['RESPONDED', 'Naan is on the way'],
    ]);
    expect(view.reportableCategories).not.toContain('MISSING_ITEM');
    const json = JSON.stringify(view);
    for (const hidden of ['SECRET', fx.waiter1.userId, fx.waiter1.fullName!, 'ASSIGNED', 'version']) {
      expect(json).not.toContain(hidden);
    }

    const [staffView] = (await listStaffSupportRequests(fx.restaurantId, 'open')).filter((r) => r.id === id);
    expect(staffView).toMatchObject({ assignedToName: 'Ravi Waiter', order: { status: 'SERVED', paymentStatus: 'PENDING' } });
    expect(staffView.events.map((e) => [e.kind, e.actorName, e.isPublic])).toEqual([
      ['CREATED', 'Customer', true],
      ['ASSIGNED', 'Meera Manager', false],
      ['NOTE_ADDED', 'Ravi Waiter', false],
      ['RESPONDED', 'Ravi Waiter', true],
    ]);
  });

  it('resolves and reopens, with an audit row for each step and no message text in it', async () => {
    const { id } = await report(await newOrder());
    await updateSupportRequest(fx.manager, id, { action: 'RESOLVE', message: 'Private wording', expectedVersion: 1 }, null);
    await expect(
      updateSupportRequest(fx.manager, id, { action: 'RESPOND', message: 'Late', expectedVersion: 2 }, null)
    ).rejects.toMatchObject({ statusCode: 409 });
    expect((await listStaffSupportRequests(fx.restaurantId, 'resolved')).map((r) => r.id)).toContain(id);

    expect(
      await updateSupportRequest(fx.manager, id, { action: 'REOPEN', expectedVersion: 2 }, null)
    ).toEqual({ id, status: 'OPEN', version: 3 });
    expect((await one(db, 'SELECT resolved_at FROM support_requests WHERE id = $1', [id])).resolved_at).toBeNull();

    const logs = await audit(id);
    expect(logs.map((l) => l.action)).toEqual([
      'SUPPORT_REQUEST_CREATED', 'SUPPORT_REQUEST_RESOLVED', 'SUPPORT_REQUEST_REOPENED',
    ]);
    expect(JSON.stringify(logs)).not.toContain('Private wording');
  });

  it('refuses a change based on an outdated version and leaves no trace of it', async () => {
    const { id } = await report(await newOrder());
    await updateSupportRequest(fx.waiter1, id, { action: 'RESPOND', message: 'First', expectedVersion: 1 }, null);
    await expect(
      updateSupportRequest(fx.waiter2, id, { action: 'RESOLVE', expectedVersion: 1 }, null)
    ).rejects.toMatchObject({ statusCode: 409 });
    expect(await audit(id)).toHaveLength(2);
  });

  it('keeps restaurants apart and lets only active floor and management staff act', async () => {
    const { id } = await report(await newOrder());
    const resolve = { action: 'RESOLVE', expectedVersion: 1 } as const;
    const outsider = {
      ...fx.manager,
      restaurantId: fx.otherRestaurantId,
      userId: fx.otherTenantUserId,
      memberId: fx.otherTenantMemberId,
    };
    await expect(updateSupportRequest(outsider, id, resolve, null)).rejects.toMatchObject({ statusCode: 404 });
    expect(await listStaffSupportRequests(fx.otherRestaurantId, 'open')).toEqual([]);
    // A membership of another restaurant does not count here either.
    await expect(
      updateSupportRequest({ ...outsider, restaurantId: fx.restaurantId }, id, resolve, null)
    ).rejects.toMatchObject({ statusCode: 403 });

    const suspended = { ...fx.waiter1, userId: fx.suspendedUserId, memberId: fx.suspendedMemberId };
    for (const actor of [fx.kitchen, suspended]) {
      await expect(updateSupportRequest(actor, id, resolve, null)).rejects.toMatchObject({ statusCode: 403 });
    }
  });

  it('lets floor staff take only unassigned requests, and only for themselves', async () => {
    const { id } = await report(await newOrder());
    const assign = (actor: AlertFixture['manager'], assigneeUserId: string, expectedVersion: number) =>
      updateSupportRequest(actor, id, { action: 'ASSIGN', assigneeUserId, expectedVersion }, null);

    await expect(assign(fx.waiter1, fx.waiter2.userId, 1)).rejects.toMatchObject({ statusCode: 403 });
    for (const userId of [fx.kitchen.userId, fx.suspendedUserId, fx.otherTenantUserId]) {
      await expect(assign(fx.manager, userId, 1)).rejects.toMatchObject({ statusCode: 400 });
    }
    await expect(assign(fx.waiter1, fx.waiter1.userId, 1)).resolves.toMatchObject({ status: 'IN_PROGRESS' });
    await expect(assign(fx.waiter2, fx.waiter2.userId, 2)).rejects.toMatchObject({ statusCode: 403 });
    await expect(assign(fx.manager, fx.waiter2.userId, 2)).resolves.toMatchObject({ version: 3 });
  });

  it('notifies a signed-in customer about replies but not about notes', async () => {
    const customerId = fx.kitchen.userId;
    const order = await newOrder({ customerId });
    const { id } = await report(order, { as: { ...nobody, customerId } });
    await updateSupportRequest(fx.manager, id, { action: 'ADD_NOTE', message: 'Check stock', expectedVersion: 1 }, null);
    await updateSupportRequest(fx.manager, id, { action: 'RESPOND', message: 'Sorry!', expectedVersion: 2 }, null);

    expect(await rows(db, 'SELECT type, body, link FROM notifications WHERE user_id = $1', [customerId])).toEqual([
      {
        type: 'CUSTOMER_ORDER_STATUS',
        body: 'The restaurant replied to your report.',
        link: `/customer/orders/${order.id}`,
      },
    ]);
  });

  it('never changes the order or its payments', async () => {
    const order = await newOrder();
    const snapshot = () => one(db, 'SELECT to_jsonb(o) AS row FROM orders o WHERE id = $1', [order.id]);
    const before = await snapshot();
    const { id } = await report(order, { category: 'PAYMENT' });
    await updateSupportRequest(fx.manager, id, { action: 'RESOLVE', message: 'Refund due', expectedVersion: 1 }, null);
    expect(await snapshot()).toEqual(before);
    expect(await rows(db, 'SELECT 1 FROM payment_refunds')).toEqual([]);
  });
});

it('keeps the tables and functions away from browser roles', async () => {
  for (const role of ['anon', 'authenticated']) {
    for (const table of ['support_requests', 'support_request_events']) {
      const { allowed } = await one(
        db,
        `SELECT has_table_privilege($1, $2, 'SELECT') OR has_table_privilege($1, $2, 'INSERT')
             OR has_table_privilege($1, $2, 'UPDATE') OR has_table_privilege($1, $2, 'DELETE') AS allowed`,
        [role, `public.${table}`]
      );
      expect(allowed).toBe(false);
    }
    const functions = await rows(
      db,
      `SELECT has_function_privilege($1, oid, 'EXECUTE') AS allowed FROM pg_proc WHERE proname LIKE 'rpc\\_%\\_support\\_request'`,
      [role]
    );
    expect(functions).toEqual([{ allowed: false }, { allowed: false }]);
  }
});
