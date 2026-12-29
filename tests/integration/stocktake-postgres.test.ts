import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adjust, createIngredient, createOrderUsing, deduct, ledger, setupInventorySchema } from '../sql/inventory';
import { type Db, type Fixtures, one, rows, rpc, seed, setupSchema } from '../sql/setup';
import { assertDisposablePinTestDatabaseUrl, assertPinTestResetAllowed } from './pin-test-database-guard';

// Only an explicitly disposable PostgreSQL server. Never read DATABASE_URL.
const sourceUrl = process.env.PIN_TEST_DATABASE_URL;
const databaseName = `dineos_stocktake_${randomUUID().replaceAll('-', '')}`;
let admin: Client;
let first: Client;
let second: Client;
let observer: Client;
let fx: Fixtures;

const asDb = (client: Client): Db => ({
  query: (sql, params) => client.query(sql, params),
  exec: (sql) => client.query(sql),
});

async function connect(uri: string) {
  const client = new Client({ connectionString: uri, connectionTimeoutMillis: 3000 });
  await client.connect();
  return client;
}

const pid = async (client: Client) => (await one(asDb(client), 'SELECT pg_backend_pid() AS pid')).pid as number;

async function waitUntilBlocked(holder: number, waiter: number) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const { blocked } = await one(asDb(observer), 'SELECT $1::int = ANY(pg_blocking_pids($2::int)) AS blocked', [holder, waiter]);
    if (blocked) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('The second request never waited for the first one.');
}

/** A submitted stocktake that found `counted` of one ingredient. */
async function submitted(ingredientId: string, counted: number) {
  const db = asDb(observer);
  const actor = [fx.userId, fx.memberId];
  const { id } = await rpc(db, 'rpc_create_stocktake', [fx.restaurantId, ...actor, randomUUID(), [ingredientId], null, null]);
  const line = await one(db, 'SELECT id FROM stocktake_lines WHERE stocktake_id = $1', [id]);
  const { version } = await rpc(db, 'rpc_save_stocktake_counts', [
    fx.restaurantId, id, ...actor,
    JSON.stringify([{ lineId: line.id, expectedVersion: 1, countedQuantity: counted }]),
  ]);
  await rpc(db, 'rpc_transition_stocktake', [fx.restaurantId, id, ...actor, version, 'SUBMIT', false, null]);
  return { id: id as string, version: version + 1 };
}

const transition = (client: Client, s: { id: string; version: number }, action: string) =>
  rpc(asDb(client), 'rpc_transition_stocktake', [
    fx.restaurantId, s.id, fx.userId, fx.memberId, s.version, action, true, null,
  ]);

describe.skipIf(!sourceUrl)('stocktake races on real PostgreSQL', () => {
  beforeAll(async () => {
    const target = assertDisposablePinTestDatabaseUrl(sourceUrl!);
    assertPinTestResetAllowed();
    admin = await connect(target.connectionString);
    await admin.query(`CREATE DATABASE ${databaseName}`);
    const url = new URL(target.connectionString);
    url.pathname = `/${databaseName}`;
    [first, second, observer] = await Promise.all([0, 1, 2].map(() => connect(url.href)));
    await setupSchema(asDb(observer));
    await setupInventorySchema(asDb(observer));
    fx = await seed(asDb(observer));
  }, 60_000);

  afterAll(async () => {
    await Promise.all([first, second, observer].filter(Boolean).map((c) => c.end()));
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS ${databaseName} WITH (FORCE)`).catch(() => undefined);
      await admin.end();
    }
  });

  it('posts once when two managers post at the same time', async () => {
    const rice = await createIngredient(asDb(observer), fx, 10);
    const stocktake = await submitted(rice, 7);
    const pids = await Promise.all([pid(first), pid(second)]);
    await first.query('BEGIN');
    try {
      expect(await transition(first, stocktake, 'POST')).toMatchObject({ replayed: false, adjusted: 1 });
      const pending = transition(second, stocktake, 'POST');
      await waitUntilBlocked(pids[0], pids[1]);
      await first.query('COMMIT');
      expect(await pending).toMatchObject({ replayed: true, adjusted: 0 });
    } finally {
      await first.query('ROLLBACK');
    }
    const { balance, movements } = await ledger(asDb(observer), rice);
    expect(balance).toBe(7);
    expect(movements.filter((m) => m.type === 'ADJUSTMENT')).toHaveLength(1);
  });

  it('starts only one stocktake when two managers start at the same time', async () => {
    const rice = await createIngredient(asDb(observer), fx, 10);
    const create = (client: Client) =>
      rpc(asDb(client), 'rpc_create_stocktake', [fx.restaurantId, fx.userId, fx.memberId, randomUUID(), [rice], null, null]);
    const pids = await Promise.all([pid(first), pid(second)]);
    await first.query('BEGIN');
    try {
      const { id } = await create(first);
      const pending = expect(create(second)).rejects.toThrow(/still open/);
      await waitUntilBlocked(pids[0], pids[1]);
      await first.query('COMMIT');
      await pending;
      await transition(observer, { id, version: 1 }, 'CANCEL');
    } finally {
      await first.query('ROLLBACK');
    }
  });

  it('backs off while an order holds the stock, then keeps the sale when it is retried', async () => {
    const rice = await createIngredient(asDb(observer), fx, 10);
    const stocktake = await submitted(rice, 7);
    const { orderId } = await createOrderUsing(asDb(observer), fx, rice, 2);
    await first.query('BEGIN');
    try {
      await deduct(asDb(first), fx, orderId);
      await expect(transition(second, stocktake, 'POST')).rejects.toThrow(/RESTRO_ERR:409:Stock is being updated/);
      await first.query('COMMIT');
    } finally {
      await first.query('ROLLBACK');
    }
    await transition(second, stocktake, 'POST');
    expect((await ledger(asDb(observer), rice)).balance).toBe(5);
  });

  it('makes a stock change wait for the post and then adds to the new balance', async () => {
    const rice = await createIngredient(asDb(observer), fx, 10);
    const stocktake = await submitted(rice, 7);
    const pids = await Promise.all([pid(first), pid(second)]);
    await first.query('BEGIN');
    try {
      await transition(first, stocktake, 'POST');
      const pending = adjust(asDb(second), fx, rice, 'RESTOCK', 4);
      await waitUntilBlocked(pids[0], pids[1]);
      await first.query('COMMIT');
      await pending;
    } finally {
      await first.query('ROLLBACK');
    }
    expect((await ledger(asDb(observer), rice)).balance).toBe(11);
    const [batches] = await rows(
      asDb(observer),
      'SELECT SUM(remaining_quantity)::float8 AS total FROM inventory_batches WHERE ingredient_id = $1',
      [rice]
    );
    expect(batches.total).toBe(11);
  });
});
