import 'server-only';
import type { PostgrestError } from '@supabase/supabase-js';
import type { z } from 'zod';
import type { ActiveMembershipContext } from '@/lib/auth/session';
import { requireSupabaseDb, unwrapData, unwrapList, unwrapMaybe } from '@/lib/db';
import { DomainError } from '@/lib/errors';
import type { createStocktakeSchema, StocktakeAction } from '@/lib/validations/schemas';
import { createOrTouchAlert } from '@/services/alerts';
import { buildAlertDedupeKey } from '@/services/orders/logic';
import type { DbStocktakeLineRow, DbStocktakeRow } from '@/types/database';
import type { StocktakeDetail, StocktakeSummary } from './stocktake-logic';

const HISTORY_LIMIT = 50;
const PAGE_SIZE = 1000;

const STOCKTAKE_COLUMNS =
  'id, restaurant_id, status, notes, version, started_by, submitted_by, posted_by, cancelled_by, created_at, submitted_at, posted_at, cancelled_at';
const LINE_COLUMNS =
  'id, stocktake_id, ingredient_id, ingredient_name, unit, unit_cost_paise, snapshot_quantity, expected_quantity, counted_quantity, variance_quantity, variance_cost_paise, is_material, note, counted_by, counted_at, version';

/** Supabase returns at most 1000 rows per request. */
async function readAll<T>(
  read: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: PostgrestError | null }>,
  context: string
): Promise<T[]> {
  const all: T[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const page = unwrapList(await read(from, from + PAGE_SIZE - 1), context);
    all.push(...page);
    if (page.length < PAGE_SIZE) return all;
  }
}

async function loadNames(userIds: Array<string | null>) {
  const ids = [...new Set(userIds.filter((id): id is string => id !== null))];
  const profiles = ids.length
    ? unwrapList(
        await requireSupabaseDb()
          .from('profiles')
          .select('id, full_name')
          .in('id', ids)
          .returns<Array<{ id: string; full_name: string | null }>>(),
        'stocktakeNames'
      )
    : [];
  const names = new Map(profiles.map((p) => [p.id, p.full_name?.trim() || null]));
  return (id: string | null) => (id ? (names.get(id) ?? null) : null);
}

const mapSummary = (row: DbStocktakeRow, nameOf: (id: string | null) => string | null): StocktakeSummary => ({
  id: row.id,
  status: row.status,
  notes: row.notes,
  createdAt: row.created_at,
  startedByName: nameOf(row.started_by),
});

const toNumber = (value: number | string | null) => (value === null ? null : Number(value));

export async function listStocktakes(restaurantId: string): Promise<StocktakeSummary[]> {
  const stocktakes = unwrapList(
    await requireSupabaseDb()
      .from('stocktakes')
      .select(STOCKTAKE_COLUMNS)
      .eq('restaurant_id', restaurantId)
      .order('created_at', { ascending: false })
      .limit(HISTORY_LIMIT)
      .returns<DbStocktakeRow[]>(),
    'listStocktakes'
  );
  const nameOf = await loadNames(stocktakes.map((s) => s.started_by));
  return stocktakes.map((row) => mapSummary(row, nameOf));
}

export async function getStocktake(restaurantId: string, stocktakeId: string): Promise<StocktakeDetail> {
  const db = requireSupabaseDb();
  const row = unwrapMaybe(
    await db
      .from('stocktakes')
      .select(STOCKTAKE_COLUMNS)
      .eq('restaurant_id', restaurantId)
      .eq('id', stocktakeId)
      .maybeSingle<DbStocktakeRow>(),
    'getStocktake'
  );
  if (!row) throw new DomainError('Stocktake not found.', 404);

  const isOpen = row.status === 'DRAFT' || row.status === 'SUBMITTED';
  const [lines, balances] = await Promise.all([
    readAll<DbStocktakeLineRow>(
      (from, to) =>
        db
          .from('stocktake_lines')
          .select(LINE_COLUMNS)
          .eq('restaurant_id', restaurantId)
          .eq('stocktake_id', stocktakeId)
          .order('ingredient_name', { ascending: true })
          .order('id', { ascending: true })
          .range(from, to)
          .returns<DbStocktakeLineRow[]>(),
      'stocktakeLines'
    ),
    isOpen
      ? readAll<{ ingredient_id: string; current_quantity: number | string }>(
          (from, to) =>
            db
              .from('inventory')
              .select('ingredient_id, current_quantity')
              .eq('restaurant_id', restaurantId)
              .order('ingredient_id', { ascending: true })
              .range(from, to)
              .returns<Array<{ ingredient_id: string; current_quantity: number | string }>>(),
          'stocktakeBalances'
        )
      : [],
  ]);
  const onHand = new Map(balances.map((b) => [b.ingredient_id, Number(b.current_quantity)]));
  const nameOf = await loadNames([
    row.started_by, row.submitted_by, row.posted_by, row.cancelled_by, ...lines.map((l) => l.counted_by),
  ]);

  return {
    ...mapSummary(row, nameOf),
    version: row.version,
    submittedAt: row.submitted_at,
    submittedByName: nameOf(row.submitted_by),
    postedAt: row.posted_at,
    postedByName: nameOf(row.posted_by),
    cancelledAt: row.cancelled_at,
    cancelledByName: nameOf(row.cancelled_by),
    lines: lines.map((line) => {
      const expected = Number(line.expected_quantity);
      const current = onHand.get(line.ingredient_id);
      return {
        id: line.id,
        ingredientId: line.ingredient_id,
        ingredientName: line.ingredient_name,
        unit: line.unit,
        snapshotQuantity: Number(line.snapshot_quantity),
        expectedQuantity: expected,
        countedQuantity: toNumber(line.counted_quantity),
        varianceQuantity: toNumber(line.variance_quantity),
        varianceCostPaise: toNumber(line.variance_cost_paise),
        isMaterial: line.is_material,
        movedSinceCount:
          line.counted_quantity === null || current === undefined ? null : Number((current - expected).toFixed(3)),
        note: line.note,
        countedByName: nameOf(line.counted_by),
        countedAt: line.counted_at,
        version: line.version,
      };
    }),
  };
}

export async function createStocktake(
  actor: ActiveMembershipContext,
  input: z.infer<typeof createStocktakeSchema>,
  ipAddress: string | null
) {
  return unwrapData<{ id: string; replayed: boolean }>(
    await requireSupabaseDb().rpc('rpc_create_stocktake', {
      p_restaurant_id: actor.restaurantId,
      p_actor_user_id: actor.userId,
      p_actor_member_id: actor.memberId,
      p_request_id: input.requestId,
      p_ingredient_ids: input.ingredientIds ?? null,
      p_notes: input.notes || null,
      p_ip_address: ipAddress,
    }),
    'rpc_create_stocktake'
  );
}

export async function updateStocktake(
  actor: ActiveMembershipContext,
  stocktakeId: string,
  input: StocktakeAction,
  ipAddress: string | null
): Promise<StocktakeDetail> {
  const db = requireSupabaseDb();
  const target = {
    p_restaurant_id: actor.restaurantId,
    p_stocktake_id: stocktakeId,
    p_actor_user_id: actor.userId,
    p_actor_member_id: actor.memberId,
  };

  if (input.action === 'SAVE_COUNTS') {
    unwrapData(
      await db.rpc('rpc_save_stocktake_counts', { ...target, p_counts: input.counts }),
      'rpc_save_stocktake_counts'
    );
    return getStocktake(actor.restaurantId, stocktakeId);
  }

  const result = unwrapData<{
    lowStock: Array<{ ingredientId: string; name: string; unit: string; quantity: number; threshold: number }>;
  }>(
    await db.rpc('rpc_transition_stocktake', {
      ...target,
      p_expected_version: input.expectedVersion,
      p_action: input.action,
      p_confirm_material: input.action === 'POST' && input.confirmMaterialVariances,
      p_ip_address: ipAddress,
    }),
    'rpc_transition_stocktake'
  );

  // The stock is already posted, so a failed alert must not look like a failed post.
  const alerts = await Promise.allSettled(
    result.lowStock.map((item) =>
      createOrTouchAlert({
        restaurantId: actor.restaurantId,
        type: 'LOW_STOCK',
        title: `Low stock: ${item.name}`,
        description: `${item.name} is at ${Number(item.quantity).toFixed(3)} ${item.unit} (threshold ${Number(item.threshold).toFixed(3)} ${item.unit})`,
        relatedEntityType: 'ingredient',
        relatedEntityId: item.ingredientId,
        dedupeKey: buildAlertDedupeKey('LOW_STOCK', item.ingredientId),
      })
    )
  );
  for (const alert of alerts) {
    if (alert.status === 'rejected') console.error('[DineOS] Low stock alert after stocktake failed', alert.reason);
  }
  return getStocktake(actor.restaurantId, stocktakeId);
}
