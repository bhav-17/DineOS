import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildStaffMember, buildTable } from '../fixtures/factories';
import { one, rows, seed, setupSchema, type Fixtures } from './setup';

const mocks = vi.hoisted(() => ({ auth: vi.fn(), rpc: vi.fn() }));
vi.mock('@/lib/auth/session', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth/session')>()),
  requireRestaurantAccess: mocks.auth,
}));
vi.mock('@/lib/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/db')>()),
  requireSupabaseDb: () => ({ rpc: mocks.rpc }),
}));

import { GET, POST } from '@/app/api/kitchen/orders/[orderId]/print/route';
import { AuthError } from '@/lib/auth/session';
import { PERMISSIONS } from '@/lib/permissions/rbac';
import { sanitizeAuditLogMetadata } from '@/services/audit/logic';

const db = new PGlite({ extensions: { pgcrypto } });
let fx: Fixtures;
let orderId: string;
const table = buildTable();
const cook = buildStaffMember({ role: 'KITCHEN' });
const ctx = () => ({ params: Promise.resolve({ orderId }) });
const path = 'http://localhost/api/kitchen/orders/print';
const preview = (stationTicketId?: string) =>
  GET(new Request(stationTicketId ? path + '?stationTicketId=' + stationTicketId : path), ctx());
const print = (input: unknown) => POST(new Request(path, {
  method: 'POST', body: JSON.stringify(input),
}), ctx());
const request = (stationTicketId: string | null = null, reprintReason: string | null = null) => ({
  stationTicketId, requestId: randomUUID(), reprintReason,
});

beforeAll(async () => {
  await setupSchema(db);
  for (const file of ['00022_preparation_station_routing.sql', '00046_kitchen_ticket_printing.sql']) {
    await db.exec(readFileSync('supabase/migrations/' + file, 'utf8'));
  }
  fx = await seed(db);
  await db.query('INSERT INTO restaurant_tables (restaurant_id,table_number,qr_token) VALUES ($1,$2,$3)',
    [fx.restaurantId, table.table_number, table.qr_token]);
  await db.query("UPDATE restaurant_members SET role = 'KITCHEN' WHERE id = $1", [fx.memberId]);
  mocks.rpc.mockImplementation(async (name, args: Record<string, unknown>) => {
    const params = Object.keys(args).map((arg, i) => `${arg} => $${i + 1}`).join(', ');
    try {
      const row = await one(db, `SELECT public.${name}(${params}) AS ticket`, Object.values(args));
      return { data: row.ticket, error: null };
    } catch (error) {
      return { data: null, error };
    }
  });
}, 60_000);

beforeEach(async () => {
  await db.exec('DELETE FROM staff_audit_logs; DELETE FROM orders; DELETE FROM preparation_stations;');
  mocks.auth.mockReset().mockResolvedValue({
    userId: fx.userId, restaurantId: fx.restaurantId, memberId: fx.memberId, role: cook.role,
  });
  mocks.rpc.mockClear();
  orderId = await fx.order();
  await db.query(`UPDATE orders SET special_instructions = 'Serve together', guest_session_id = 'secret',
    table_id = (SELECT id FROM restaurant_tables WHERE restaurant_id = $1) WHERE id = $2`, [fx.restaurantId, orderId]);
});

afterAll(() => db.close());

async function addItem(name: string) {
  await db.query(`INSERT INTO order_items (restaurant_id,order_id,item_name_snapshot,quantity,
    unit_price_snapshot_paise,total_price_paise,special_instructions,customization_snapshot)
    VALUES ($1,$2,$3,2,500,1000,'No nuts',$4)`, [fx.restaurantId, orderId, name,
    JSON.stringify([{ groupName: 'Spice', name: 'Mild', priceDeltaPaise: 30, secret: 'private' }])]);
}

async function addStation(name: string) {
  const station = await one(db, 'INSERT INTO preparation_stations (restaurant_id,name) VALUES ($1,$2) RETURNING id',
    [fx.restaurantId, name]);
  await addItem(name + ' dish');
  await db.query('UPDATE preparation_stations SET is_active = false WHERE id = $1', [station.id]);
  const ticket = await one(db, 'SELECT id FROM preparation_station_tickets WHERE station_id = $1', [station.id]);
  return { stationId: station.id, ticketId: ticket.id };
}

describe('kitchen print API and SQL permission boundary', () => {
  it('previews only kitchen fields and never logs a preview', async () => {
    await addItem('Soup');
    const response = await preview();
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(await response.json()).toEqual({ ticket: {
      orderNumber: expect.any(Number), tableNumber: 'T1', stationName: null,
      note: 'Serve together', printed: false,
      items: [{ name: 'Soup', quantity: 2, note: 'No nuts', modifiers: [{ group: 'Spice', name: 'Mild' }] }],
    } });
    expect(await rows(db, 'SELECT * FROM staff_audit_logs')).toEqual([]);
  });

  it('records one first print and one reasoned reprint across retries without changing lifecycle', async () => {
    await addItem('Soup');
    const before = await rows(db, 'SELECT * FROM orders');
    const initial = request();
    expect((await print(request(null, 'LOST'))).status).toBe(409);
    expect((await print(initial)).status).toBe(200);
    expect((await print(initial)).status).toBe(200);
    expect((await print(request())).status).toBe(409);
    expect((await preview()).status).toBe(200);
    expect((await (await preview()).json()).ticket.printed).toBe(true);
    const retry = request(null, 'UNREADABLE');
    expect((await print(retry)).status).toBe(200);
    expect((await print(retry)).status).toBe(200);
    const logs = await rows(db, 'SELECT * FROM staff_audit_logs ORDER BY created_at');
    expect(logs.map(log => log.action)).toEqual(['KITCHEN_TICKET_PRINT', 'KITCHEN_TICKET_REPRINT']);
    expect(logs[1]).toMatchObject({
      actor_user_id: fx.userId, actor_member_id: fx.memberId, restaurant_id: fx.restaurantId,
      entity_id: orderId, created_at: expect.any(Date),
      metadata: { orderId, reprintReason: 'UNREADABLE', requestId: retry.requestId },
    });
    expect(sanitizeAuditLogMetadata(logs[1].metadata)).toEqual({
      orderId, orderNumber: before[0].order_number, reprintReason: 'UNREADABLE',
    });
    expect(await rows(db, 'SELECT * FROM orders')).toEqual(before);
    expect(await rows(db, 'SELECT * FROM order_status_history')).toEqual([]);
  });

  it('rejects unassigned stations, legacy bypass and revoked access before returning data or auditing', async () => {
    const grill = await addStation('Grill');
    const cold = await addStation('Cold');
    await db.query('INSERT INTO preparation_station_members VALUES ($1,$2,$3)',
      [fx.restaurantId, grill.stationId, fx.memberId]);
    expect((await preview()).status).toBe(403);
    expect((await print(request())).status).toBe(403);
    expect((await preview(cold.ticketId)).status).toBe(403);
    expect((await print(request(cold.ticketId))).status).toBe(403);
    expect(await rows(db, 'SELECT * FROM staff_audit_logs')).toEqual([]);
    const before = await rows(db, 'SELECT * FROM preparation_station_tickets');
    const result = await print(request(grill.ticketId));
    expect(result.status).toBe(200);
    const body = await result.json();
    expect(body.ticket.stationName).toBe('Grill');
    expect(body.ticket.items.map((item: { name: string }) => item.name)).toEqual(['Grill dish']);
    expect(await rows(db, 'SELECT * FROM preparation_station_tickets')).toEqual(before);
    await db.exec('DELETE FROM preparation_station_members');
    expect((await print(request(grill.ticketId, 'LOST'))).status).toBe(403);
    expect(await rows(db, 'SELECT * FROM staff_audit_logs')).toHaveLength(1);
  });

  it('rejects forged inputs and wrong tenants or role before printing', async () => {
    await addItem('Soup');
    expect((await print({ ...request(), restaurantId: fx.otherRestaurantId })).status).toBe(400);
    expect((await print(request(null, 'free text'))).status).toBe(400);
    expect((await print({ ...request(), requestId: null })).status).toBe(400);
    expect((await preview('invalid')).status).toBe(400);
    expect(mocks.rpc).not.toHaveBeenCalled();
    mocks.auth.mockResolvedValueOnce({ ...await mocks.auth(), restaurantId: fx.otherRestaurantId });
    expect((await print(request())).status).toBe(403);
    mocks.auth.mockRejectedValueOnce(new AuthError('Access denied', 403));
    expect((await print(request())).status).toBe(403);
    expect(mocks.auth).toHaveBeenLastCalledWith(['KITCHEN', 'MANAGER', 'OWNER'], PERMISSIONS.ORDERS_VIEW);
    expect(await rows(db, 'SELECT * FROM staff_audit_logs')).toEqual([]);
  });

  it('only grants the RPC to the service role', async () => {
    const privileges = await one(db, `SELECT
      has_function_privilege('authenticated', 'public.rpc_kitchen_ticket_print(uuid,uuid,uuid,uuid,uuid,uuid,text)', 'execute') AS staff,
      has_function_privilege('anon', 'public.rpc_kitchen_ticket_print(uuid,uuid,uuid,uuid,uuid,uuid,text)', 'execute') AS guest,
      has_function_privilege('service_role', 'public.rpc_kitchen_ticket_print(uuid,uuid,uuid,uuid,uuid,uuid,text)', 'execute') AS server`);
    expect(privileges).toEqual({ staff: false, guest: false, server: true });
  });
});
