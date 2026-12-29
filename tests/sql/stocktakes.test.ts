import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { adjust, createIngredient, createOrderUsing, deduct, ledger, setupInventorySchema } from './inventory';
import { type Fixtures, type Json, one, rows, rpc, seed, setupSchema } from './setup';

const mocks = vi.hoisted(() => ({ requireSupabaseDb: vi.fn(), createOrTouchAlert: vi.fn() }));
vi.mock('@/lib/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/db')>()),
  requireSupabaseDb: mocks.requireSupabaseDb,
}));
vi.mock('@/services/alerts', () => ({ createOrTouchAlert: mocks.createOrTouchAlert }));

import type { ActiveMembershipContext } from '@/lib/auth/session';
import type { StocktakeDetail } from '@/services/inventory/stocktake-logic';
import { createStocktake, getStocktake, listStocktakes, updateStocktake } from '@/services/inventory/stocktakes';

const db = new PGlite({ extensions: { pgcrypto } });
let fx: Fixtures;
let actor: ActiveMembershipContext;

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
        const order: string[] = [];
        const params: unknown[] = [];
        let page = '';
        const run = async () =>
          (
            await rows(
              db,
              `SELECT to_jsonb(q) AS row FROM (SELECT ${columns} FROM ${table} WHERE ${where.join(' AND ')}
               ${order.length ? `ORDER BY ${order.join(', ')}` : ''} ${page}) q`,
              params
            )
          ).map((r) => r.row);
        const query = {
          eq: (c: string, v: unknown) => (where.push(`${c} = $${params.push(v)}`), query),
          in: (c: string, v: unknown[]) => (where.push(`${c} = ANY($${params.push(v)})`), query),
          order: (c: string, o: { ascending: boolean }) => (order.push(`${c} ${o.ascending ? 'ASC' : 'DESC'}`), query),
          limit: (n: number) => ((page = `LIMIT ${n}`), query),
          range: (from: number, to: number) => ((page = `LIMIT ${to - from + 1} OFFSET ${from}`), query),
          returns: () => settle(run),
          maybeSingle: () => settle(async () => (await run())[0] ?? null),
        };
        return query;
      },
    }),
    rpc: (fn: string, params: Record<string, unknown>) =>
      settle(async () => {
        const args = Object.keys(params).map((name, i) => `${name} => $${i + 1}`).join(', ');
        // PostgREST sends jsonb arguments as JSON; the driver would turn an array into a Postgres array.
        const values = Object.entries(params).map(([name, v]) => (name === 'p_counts' ? JSON.stringify(v) : v));
        return (await one(db, `SELECT public.${fn}(${args}) AS result`, values)).result;
      }),
  };
}

const start = async (...ingredientIds: string[]) => {
  const { id } = await createStocktake(actor, { requestId: randomUUID(), ingredientIds }, null);
  return getStocktake(actor.restaurantId, id);
};
const lineOf = (stocktake: StocktakeDetail, ingredientId: string) =>
  stocktake.lines.find((line) => line.ingredientId === ingredientId)!;
const count = (stocktake: StocktakeDetail, ingredientId: string, countedQuantity: number | null, note?: string) => {
  const line = lineOf(stocktake, ingredientId);
  return updateStocktake(
    actor,
    stocktake.id,
    { action: 'SAVE_COUNTS', counts: [{ lineId: line.id, expectedVersion: line.version, countedQuantity, note }] },
    null
  );
};
const move = (stocktake: StocktakeDetail, action: 'SUBMIT' | 'REOPEN' | 'CANCEL') =>
  updateStocktake(actor, stocktake.id, { action, expectedVersion: stocktake.version }, null);
const post = (stocktake: StocktakeDetail, confirmMaterialVariances = true) =>
  updateStocktake(
    actor,
    stocktake.id,
    { action: 'POST', expectedVersion: stocktake.version, confirmMaterialVariances },
    null
  );
const batchTotal = async (ingredientId: string) =>
  (
    await one(db, 'SELECT SUM(remaining_quantity)::float8 AS total FROM inventory_batches WHERE ingredient_id = $1', [
      ingredientId,
    ])
  ).total;

beforeAll(async () => {
  await setupSchema(db);
  await setupInventorySchema(db);
}, 60_000);
afterAll(() => db.close());

beforeEach(async () => {
  vi.clearAllMocks();
  mocks.requireSupabaseDb.mockReturnValue(supabaseShim());
  fx = await seed(db);
  await rows(db, "UPDATE profiles SET full_name = 'Asha' WHERE id = $1", [fx.userId]);
  actor = { restaurantId: fx.restaurantId, userId: fx.userId, memberId: fx.memberId, role: 'OWNER' } as ActiveMembershipContext;
});

describe('starting a stocktake', () => {
  it('snapshots every active ingredient of this restaurant only', async () => {
    const rice = await createIngredient(db, fx, 10);
    const retired = await createIngredient(db, fx, 5);
    await rows(db, 'UPDATE ingredients SET is_active = false WHERE id = $1', [retired]);
    await rows(
      db,
      "INSERT INTO ingredients (restaurant_id, name, unit, cost_per_unit_paise) VALUES ($1, 'Theirs', 'kg', 100)",
      [fx.otherRestaurantId]
    );

    const { id } = await createStocktake(actor, { requestId: randomUUID(), notes: 'Month end' }, null);
    const stocktake = await getStocktake(fx.restaurantId, id);
    expect(stocktake).toMatchObject({ status: 'DRAFT', notes: 'Month end', startedByName: 'Asha' });
    expect(stocktake.lines).toHaveLength(1);
    expect(stocktake.lines[0]).toMatchObject({
      ingredientId: rice, snapshotQuantity: 10, expectedQuantity: 10, countedQuantity: null, isMaterial: false,
    });
    expect(await listStocktakes(fx.restaurantId)).toMatchObject([{ id, status: 'DRAFT' }]);
  });

  it('returns the same stocktake for a retry and allows only one open at a time', async () => {
    const rice = await createIngredient(db, fx, 10);
    const input = { requestId: randomUUID(), ingredientIds: [rice] };
    const first = await createStocktake(actor, input, null);
    expect(first.replayed).toBe(false);
    expect(await createStocktake(actor, input, null)).toEqual({ id: first.id, replayed: true });
    await expect(createStocktake(actor, { ...input, requestId: randomUUID() }, null)).rejects.toMatchObject({ statusCode: 409 });

    await move(await getStocktake(fx.restaurantId, first.id), 'CANCEL');
    expect((await start(rice)).status).toBe('DRAFT');
  });

  it('leaves nothing behind when a selected ingredient belongs to another restaurant', async () => {
    const rice = await createIngredient(db, fx, 10);
    const { id: theirs } = await one(
      db,
      "INSERT INTO ingredients (restaurant_id, name, unit, cost_per_unit_paise) VALUES ($1, 'Theirs', 'kg', 100) RETURNING id",
      [fx.otherRestaurantId]
    );
    await expect(start(rice, theirs)).rejects.toMatchObject({ statusCode: 400 });
    expect(await listStocktakes(fx.restaurantId)).toEqual([]);
  });
});

describe('counting', () => {
  it('compares a count with the stock at that moment, so earlier sales are not missing stock', async () => {
    const rice = await createIngredient(db, fx, 10);
    const stocktake = await start(rice);
    await deduct(db, fx, (await createOrderUsing(db, fx, rice, 2)).orderId);

    const counted = await count(stocktake, rice, 8, 'Top shelf');
    expect(lineOf(counted, rice)).toMatchObject({
      snapshotQuantity: 10, expectedQuantity: 8, countedQuantity: 8, varianceQuantity: 0,
      note: 'Top shelf', countedByName: 'Asha', movedSinceCount: 0,
    });
    const cleared = await count(counted, rice, null);
    expect(lineOf(cleared, rice)).toMatchObject({ expectedQuantity: 10, countedQuantity: null, countedAt: null, note: 'Top shelf' });
  });

  it('does not move the comparison when only the note changes', async () => {
    const rice = await createIngredient(db, fx, 10);
    const counted = await count(await start(rice), rice, 9);
    await adjust(db, fx, rice, 'RESTOCK', 5);
    const line = lineOf(counted, rice);
    const noted = await updateStocktake(
      actor,
      counted.id,
      { action: 'SAVE_COUNTS', counts: [{ lineId: line.id, expectedVersion: line.version, note: 'Damp bag' }] },
      null
    );
    expect(lineOf(noted, rice)).toMatchObject({ expectedQuantity: 10, varianceQuantity: -1, movedSinceCount: 5, note: 'Damp bag' });
  });

  it('refuses a count made on an out-of-date line, without saving the rest of the request', async () => {
    const rice = await createIngredient(db, fx, 10);
    const oil = await createIngredient(db, fx, 10);
    const stocktake = await start(rice, oil);
    await count(stocktake, rice, 9);
    await expect(
      updateStocktake(
        actor,
        stocktake.id,
        {
          action: 'SAVE_COUNTS',
          counts: [oil, rice].map((id) => ({ lineId: lineOf(stocktake, id).id, expectedVersion: 1, countedQuantity: 1 })),
        },
        null
      )
    ).rejects.toMatchObject({ statusCode: 409 });
    const after = await getStocktake(fx.restaurantId, stocktake.id);
    expect([lineOf(after, rice).countedQuantity, lineOf(after, oil).countedQuantity]).toEqual([9, null]);
  });

  it.each([
    // expected, counted, large?  (one kg costs Rs 25)
    [100, 90, true], // exactly 10%
    [100, 90.001, false],
    [1000, 980, true], // exactly Rs 500
    [1000, 980.001, false],
    [0, 0.001, true], // stock where none was expected
    [0, 0, false],
  ])('expected %d, counted %d: large difference is %s', async (expected, counted, large) => {
    const rice = await createIngredient(db, fx, expected);
    expect(lineOf(await count(await start(rice), rice, counted), rice).isMaterial).toBe(large);
  });
});

describe('posting', () => {
  it('writes one movement per difference and keeps stock that moved after the count', async () => {
    const rice = await createIngredient(db, fx, 10);
    const oil = await createIngredient(db, fx, 4);
    const salt = await createIngredient(db, fx, 3);
    const sugar = await createIngredient(db, fx, 6);
    let stocktake = await start(rice, oil, salt, sugar);
    stocktake = await count(stocktake, rice, 7); // 3 missing
    stocktake = await count(stocktake, oil, 5.5); // 1.5 more than recorded
    stocktake = await count(stocktake, salt, 3); // matches
    stocktake = await move(stocktake, 'SUBMIT'); // sugar was not counted
    await deduct(db, fx, (await createOrderUsing(db, fx, rice, 2)).orderId);

    const posted = await post(stocktake);
    expect(posted).toMatchObject({ status: 'POSTED', postedByName: 'Asha' });
    const riceLedger = await ledger(db, rice);
    expect(riceLedger.balance).toBe(5); // 10 - 2 sold - 3 missing
    expect(riceLedger.movements.at(-1)).toEqual({ type: 'ADJUSTMENT', delta: -3, after: 5 });
    expect(await batchTotal(rice)).toBe(5);
    expect((await ledger(db, oil)).balance).toBe(5.5);
    expect(await batchTotal(oil)).toBe(5.5);
    for (const [id, balance] of [[salt, 3], [sugar, 6]] as const) {
      const { balance: actual, movements } = await ledger(db, id);
      expect(actual).toBe(balance);
      expect(movements.filter((m) => m.type === 'ADJUSTMENT')).toEqual([]);
    }

    const linked = await rows(
      db,
      `SELECT l.ingredient_id AS id, m.quantity_delta::float8 AS delta, m.notes, m.performed_by
       FROM stocktake_lines l JOIN stock_movements m ON m.id = l.movement_id WHERE l.stocktake_id = $1`,
      [stocktake.id]
    );
    expect(linked).toHaveLength(2);
    expect(linked.find((l) => l.id === rice)).toMatchObject({
      delta: -3, performed_by: fx.userId, notes: `Stocktake ${stocktake.id.slice(0, 8)}: counted 7.000, expected 10.000`,
    });
    const audit = await rows(
      db,
      "SELECT action FROM staff_audit_logs WHERE entity_type = 'stocktake' AND entity_id = $1 ORDER BY created_at",
      [stocktake.id]
    );
    expect(audit.map((a) => a.action)).toEqual(['STOCKTAKE_STARTED', 'STOCKTAKE_SUBMITTED', 'STOCKTAKE_POSTED']);
  });

  it('asks for confirmation of large differences and changes nothing until it is given', async () => {
    const rice = await createIngredient(db, fx, 10);
    const stocktake = await move(await count(await start(rice), rice, 5), 'SUBMIT');
    await expect(post(stocktake, false)).rejects.toMatchObject({ statusCode: 400 });
    expect((await ledger(db, rice)).balance).toBe(10);
    expect((await post(stocktake)).status).toBe('POSTED');
  });

  it('does not move stock twice when the post is repeated', async () => {
    const rice = await createIngredient(db, fx, 10);
    const stocktake = await move(await count(await start(rice), rice, 8), 'SUBMIT');
    await post(stocktake);
    expect((await post(stocktake)).status).toBe('POSTED');
    expect((await ledger(db, rice)).balance).toBe(8);
  });

  it('posts nothing at all when one ingredient would drop below zero', async () => {
    const rice = await createIngredient(db, fx, 10);
    const oil = await createIngredient(db, fx, 10);
    let stocktake = await start(rice, oil);
    stocktake = await count(stocktake, rice, 8);
    stocktake = await count(stocktake, oil, 2);
    stocktake = await move(stocktake, 'SUBMIT');
    await adjust(db, fx, oil, 'WASTAGE', 5);

    await expect(post(stocktake)).rejects.toMatchObject({ statusCode: 409 });
    expect((await ledger(db, rice)).balance).toBe(10);
    expect((await ledger(db, oil)).balance).toBe(5);
    expect((await getStocktake(fx.restaurantId, stocktake.id)).status).toBe('SUBMITTED');
  });

  it('raises a low stock alert, and a failed alert does not undo or hide the post', async () => {
    const rice = await createIngredient(db, fx, 10, 6);
    const stocktake = await move(await count(await start(rice), rice, 5), 'SUBMIT');
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mocks.createOrTouchAlert.mockRejectedValue(new Error('alerts are down'));
    expect((await post(stocktake)).status).toBe('POSTED');
    expect(mocks.createOrTouchAlert).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'LOW_STOCK', relatedEntityId: rice, dedupeKey: `low_stock:${rice}` })
    );
    log.mockRestore();
  });
});

describe('states and access', () => {
  it('allows only the steps that fit the current state', async () => {
    const rice = await createIngredient(db, fx, 10);
    const draft = await start(rice);
    await expect(move(draft, 'SUBMIT')).rejects.toMatchObject({ statusCode: 400 }); // nothing counted
    await expect(post(draft)).rejects.toMatchObject({ statusCode: 409 });
    const counted = await count(draft, rice, 9);
    await expect(move(draft, 'SUBMIT')).rejects.toMatchObject({ statusCode: 409 }); // out of date

    const submitted = await move(counted, 'SUBMIT');
    await expect(count(submitted, rice, 8)).rejects.toMatchObject({ statusCode: 409 });
    const reopened = await move(submitted, 'REOPEN');
    expect(reopened).toMatchObject({ status: 'DRAFT', submittedAt: null, submittedByName: null });
    expect(lineOf(reopened, rice).countedQuantity).toBe(9);

    const cancelled = await move(reopened, 'CANCEL');
    expect(cancelled).toMatchObject({ status: 'CANCELLED', cancelledByName: 'Asha' });
    await expect(post(cancelled)).rejects.toMatchObject({ statusCode: 409 });
    expect((await ledger(db, rice)).balance).toBe(10);
  });

  it('checks the member again in the database', async () => {
    const rice = await createIngredient(db, fx, 10);
    const stocktake = await count(await start(rice), rice, 5);
    for (const change of ["role = 'KITCHEN'", "role = 'MANAGER', status = 'SUSPENDED'"]) {
      await rows(db, `UPDATE restaurant_members SET ${change} WHERE id = $1`, [fx.memberId]);
      await expect(start(rice)).rejects.toMatchObject({ statusCode: 403 });
      await expect(count(stocktake, rice, 4)).rejects.toMatchObject({ statusCode: 403 });
      await expect(move(stocktake, 'SUBMIT')).rejects.toMatchObject({ statusCode: 403 });
    }
  });

  it('hides stocktakes from other restaurants and from browser roles', async () => {
    const rice = await createIngredient(db, fx, 10);
    const stocktake = await count(await start(rice), rice, 5);
    const other = await seed(db);
    const outsider = { ...actor, restaurantId: other.restaurantId, userId: other.userId, memberId: other.memberId };
    await expect(getStocktake(other.restaurantId, stocktake.id)).rejects.toMatchObject({ statusCode: 404 });
    await expect(
      updateStocktake(outsider, stocktake.id, { action: 'CANCEL', expectedVersion: stocktake.version }, null)
    ).rejects.toMatchObject({ statusCode: 404 });
    const line = lineOf(stocktake, rice);
    await expect(
      updateStocktake(
        outsider,
        stocktake.id,
        { action: 'SAVE_COUNTS', counts: [{ lineId: line.id, expectedVersion: line.version, countedQuantity: 1 }] },
        null
      )
    ).rejects.toMatchObject({ statusCode: 404 });

    const access = await one(
      db,
      `SELECT has_table_privilege('authenticated', 'stocktakes', 'SELECT') AS stocktakes,
              has_table_privilege('anon', 'stocktake_lines', 'SELECT') AS lines,
              has_function_privilege('authenticated',
                'rpc_transition_stocktake(uuid,uuid,uuid,uuid,int,text,boolean,text)', 'EXECUTE') AS post`
    );
    expect(access).toEqual({ stocktakes: false, lines: false, post: false });
    await expect(rpc(db, 'rpc_transition_stocktake', [
      fx.restaurantId, stocktake.id, fx.userId, fx.memberId, null, 'CANCEL', false, null,
    ])).rejects.toThrow(/409/);
  });
});
