import 'server-only';
import { requireSupabaseDb, unwrapData, unwrapList, unwrapMaybe } from '@/lib/db';
import { DomainError } from '@/lib/errors';
import { mapFeedback, mapOrder } from '@/lib/supabase/mappers';
import { submitFeedbackSchema } from '@/lib/validations/schemas';
import { createOrTouchAlert } from '@/services/alerts';
import {
  computeFeedbackAnalytics,
  validateFeedbackEligibility,
} from '@/services/feedback/logic';
import { buildAlertDedupeKey } from '@/services/orders/logic';
import type {
  DbFeedbackRow,
  DbOrderRow,
  DbProfileRow,
  DbRestaurantRow,
  DbRestaurantTableRow,
} from '@/types/database';

const DEFAULT_FEEDBACK_PAGE_LIMIT = 20;
const MAX_FEEDBACK_PAGE_LIMIT = 50;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function encodeFeedbackCursor(createdAt: string, id: string): string {
  return Buffer.from(JSON.stringify({ createdAt, id }), 'utf8').toString('base64url');
}

export function decodeFeedbackCursor(cursor: string): { createdAt: string; id: string } {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as {
      createdAt?: unknown;
      id?: unknown;
    };
    if (
      typeof parsed?.createdAt !== 'string' ||
      typeof parsed?.id !== 'string' ||
      Number.isNaN(Date.parse(parsed.createdAt)) ||
      !UUID_RE.test(parsed.id)
    ) {
      throw new Error('Invalid cursor');
    }
    return { createdAt: parsed.createdAt, id: parsed.id };
  } catch {
    throw new DomainError('Invalid pagination cursor.', 400);
  }
}

export async function getCustomerFeedbackWorkspace(params: {
  tableSessionId?: string | null;
  customerId?: string | null;
  guestSessionId?: string | null;
  cursor?: string | null;
  limit?: number | null;
}) {
  const db = requireSupabaseDb();
  const limit =
    params.limit == null
      ? DEFAULT_FEEDBACK_PAGE_LIMIT
      : Math.floor(Number(params.limit));

  if (!Number.isFinite(limit) || limit < 1 || limit > MAX_FEEDBACK_PAGE_LIMIT) {
    throw new DomainError(
      `Pagination limit must be between 1 and ${MAX_FEEDBACK_PAGE_LIMIT}.`,
      400
    );
  }

  const decodedCursor = params.cursor ? decodeFeedbackCursor(params.cursor) : null;
  const fetchLimit = limit + 1;
  const cursorFilter = decodedCursor
    ? `created_at.lt.${decodedCursor.createdAt},and(created_at.eq.${decodedCursor.createdAt},id.lt.${decodedCursor.id})`
    : null;

  const queries: Array<PromiseLike<DbOrderRow[]>> = [];
  if (params.tableSessionId) {
    let q = db
      .from('orders')
      .select('*')
      .eq('table_session_id', params.tableSessionId)
      .in('status', ['SERVED', 'COMPLETED']);
    if (cursorFilter) q = q.or(cursorFilter);
    queries.push(
      q
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .limit(fetchLimit)
        .returns<DbOrderRow[]>()
        .then((res) => unwrapList(res, 'fbOrdersBySession'))
    );
  }
  if (params.customerId) {
    let q = db
      .from('orders')
      .select('*')
      .eq('customer_id', params.customerId)
      .in('status', ['SERVED', 'COMPLETED']);
    if (cursorFilter) q = q.or(cursorFilter);
    queries.push(
      q
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .limit(fetchLimit)
        .returns<DbOrderRow[]>()
        .then((res) => unwrapList(res, 'fbOrdersByCustomer'))
    );
  }
  if (params.guestSessionId) {
    let q = db
      .from('orders')
      .select('*')
      .eq('guest_session_id', params.guestSessionId)
      .in('status', ['SERVED', 'COMPLETED']);
    if (cursorFilter) q = q.or(cursorFilter);
    queries.push(
      q
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .limit(fetchLimit)
        .returns<DbOrderRow[]>()
        .then((res) => unwrapList(res, 'fbOrdersByGuest'))
    );
  }

  if (queries.length === 0) return { orders: [], nextCursor: null, hasMore: false };

  const sets = await Promise.all(queries);
  const byId = new Map<string, DbOrderRow>();
  for (const list of sets) {
    for (const row of list) byId.set(row.id, row);
  }

  const sorted = Array.from(byId.values()).sort((a, b) => {
    const timeDiff = new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
    if (timeDiff !== 0) return timeDiff;
    const isoDiff = b.created_at.localeCompare(a.created_at);
    if (isoDiff !== 0) return isoDiff;
    return b.id.localeCompare(a.id);
  });

  const hasMore = sorted.length > limit;
  const eligibleOrders = sorted.slice(0, limit);
  const lastOrder = eligibleOrders[eligibleOrders.length - 1];
  const nextCursor =
    hasMore && lastOrder ? encodeFeedbackCursor(lastOrder.created_at, lastOrder.id) : null;

  if (eligibleOrders.length === 0) return { orders: [], nextCursor: null, hasMore: false };

  const orderIds = eligibleOrders.map((o) => o.id);
  const restIds = Array.from(new Set(eligibleOrders.map((o) => o.restaurant_id)));
  const tableIds = Array.from(
    new Set(eligibleOrders.map((o) => o.table_id).filter((id): id is string => Boolean(id)))
  );

  const [existingRows, restRows, tableRows] = await Promise.all([
    unwrapList(
      await db.from('feedback').select('*').in('order_id', orderIds).returns<DbFeedbackRow[]>(),
      'fbExisting'
    ),
    unwrapList(
      await db
        .from('restaurants')
        .select('id, name')
        .in('id', restIds)
        .returns<Array<Pick<DbRestaurantRow, 'id' | 'name'>>>(),
      'fbRestaurants'
    ),
    tableIds.length > 0
      ? unwrapList(
          await db
            .from('restaurant_tables')
            .select('id, table_number')
            .in('id', tableIds)
            .returns<Array<Pick<DbRestaurantTableRow, 'id' | 'table_number'>>>(),
          'fbTables'
        )
      : [],
  ]);

  const fbByOrder = new Map(existingRows.map((f) => [f.order_id, mapFeedback(f)]));
  const restMap = new Map(restRows.map((r) => [r.id, r.name]));
  const tableMap = new Map(tableRows.map((t) => [t.id, t.table_number]));

  return {
    orders: eligibleOrders.map((o) => ({
      id: o.id,
      orderNumber: Number(o.order_number),
      status: o.status,
      restaurantName: restMap.get(o.restaurant_id) ?? 'Restaurant',
      tableNumber: o.table_id ? (tableMap.get(o.table_id) ?? null) : null,
      createdAt: o.created_at,
      feedback: fbByOrder.get(o.id) ?? null,
    })),
    nextCursor,
    hasMore,
  };
}

export async function submitOrUpdateFeedback(
  rawInput: unknown,
  params: {
    tableSessionId?: string | null;
    customerId?: string | null;
    guestSessionId?: string | null;
  }
) {
  const parsed = submitFeedbackSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new DomainError(parsed.error.issues[0]?.message || 'Invalid feedback payload', 400);
  }
  const input = parsed.data;
  const db = requireSupabaseDb();

  const orderRowRaw = unwrapMaybe(
    await db.from('orders').select('*').eq('id', input.orderId).maybeSingle<DbOrderRow>(),
    'submitFbFindOrder'
  );

  if (!orderRowRaw) throw new DomainError('Order not found.', 404);
  const orderRow = mapOrder(orderRowRaw);

  const ownsOrder =
    Boolean(params.tableSessionId && orderRow.tableSessionId === params.tableSessionId) ||
    Boolean(params.customerId && orderRow.customerId === params.customerId) ||
    Boolean(params.guestSessionId && orderRow.guestSessionId === params.guestSessionId);

  if (!ownsOrder) {
    throw new DomainError('You can only rate orders from your own dining session or account.', 403);
  }

  const existingRaw = unwrapMaybe(
    await db.from('feedback').select('*').eq('order_id', orderRow.id).maybeSingle<DbFeedbackRow>(),
    'submitFbFindExisting'
  );
  const existing = existingRaw ? mapFeedback(existingRaw) : null;

  const check = validateFeedbackEligibility(orderRow.status, existing);
  if (!check.eligible) {
    throw new DomainError(check.reason || 'Order is not eligible for feedback.', 409);
  }

  const needsAlert = input.isComplaint || input.overallRating <= 2;
  const isIdenticalRetry =
    Boolean(existing) &&
    existing!.overallRating === input.overallRating &&
    existing!.foodRating === input.foodRating &&
    existing!.serviceRating === input.serviceRating &&
    existing!.waitTimeRating === input.waitTimeRating &&
    (existing!.review || null) === (input.review || null) &&
    existing!.isComplaint === input.isComplaint;

  let saved;
  if (existing && isIdenticalRetry) {
    // Identical retry of an already committed submission: do NOT increment edit_count
    saved = existing;
  } else if (existing) {
    const upd = unwrapData<DbFeedbackRow>(
      await db
        .from('feedback')
        .update({
          overall_rating: input.overallRating,
          food_rating: input.foodRating,
          service_rating: input.serviceRating,
          wait_time_rating: input.waitTimeRating,
          review: input.review || null,
          is_complaint: input.isComplaint,
          edit_count: existing.editCount + 1,
          alert_status: needsAlert ? 'PENDING' : 'NONE',
          updated_at: new Date().toISOString(),
        })
        .eq('id', existing.id)
        .select('*')
        .single<DbFeedbackRow>(),
      'updateFeedback'
    );
    saved = mapFeedback(upd);
  } else {
    const ins = unwrapData<DbFeedbackRow>(
      await db
        .from('feedback')
        .insert({
          restaurant_id: orderRow.restaurantId,
          order_id: orderRow.id,
          customer_id: params.customerId ?? null,
          guest_session_id: params.guestSessionId ?? null,
          overall_rating: input.overallRating,
          food_rating: input.foodRating,
          service_rating: input.serviceRating,
          wait_time_rating: input.waitTimeRating,
          review: input.review || null,
          is_complaint: input.isComplaint,
          alert_status: needsAlert ? 'PENDING' : 'NONE',
        })
        .select('*')
        .single<DbFeedbackRow>(),
      'insertFeedback'
    );
    saved = mapFeedback(ins);
  }

  if (needsAlert && saved.alertStatus !== 'COMPLETED') {
    saved = await attemptComplaintAlertCreation(saved, orderRow.orderNumber);
  }

  return saved;
}

async function attemptComplaintAlertCreation(
  feedback: ReturnType<typeof mapFeedback>,
  orderNumber: number
) {
  const db = requireSupabaseDb();
  const now = new Date().toISOString();
  try {
    await createOrTouchAlert({
      restaurantId: feedback.restaurantId,
      type: 'CUSTOMER_FEEDBACK',
      priority: 'HIGH',
      title: `Low rating (${feedback.overallRating}/5) on Order #${orderNumber}`,
      description: feedback.review || 'Guest flagged an issue in post-meal feedback.',
      relatedEntityType: 'feedback',
      relatedEntityId: feedback.id,
      dedupeKey: buildAlertDedupeKey('CUSTOMER_FEEDBACK', feedback.orderId),
    });

    const updated = unwrapMaybe(
      await db
        .from('feedback')
        .update({
          alert_status: 'COMPLETED',
          alert_last_attempt_at: now,
          alert_completed_at: now,
          alert_last_error: null,
        })
        .eq('id', feedback.id)
        .select('*')
        .maybeSingle<DbFeedbackRow>(),
      'markFeedbackAlertCompleted'
    );
    return updated ? mapFeedback(updated) : { ...feedback, alertStatus: 'COMPLETED' as const };
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message.slice(0, 500) : 'Alert creation failed';
    const nextRetryCount = (feedback.alertRetryCount ?? 0) + 1;
    try {
      const updated = unwrapMaybe(
        await db
          .from('feedback')
          .update({
            alert_status: 'FAILED',
            alert_retry_count: nextRetryCount,
            alert_last_attempt_at: now,
            alert_last_error: errorMessage,
          })
          .eq('id', feedback.id)
          .select('*')
          .maybeSingle<DbFeedbackRow>(),
        'markFeedbackAlertFailed'
      );
      if (updated) return mapFeedback(updated);
    } catch {
      // Never fail the already-committed feedback submission if status update also fails
    }
    return { ...feedback, alertStatus: 'FAILED' as const, alertRetryCount: nextRetryCount };
  }
}

export async function recoverPendingComplaintAlerts(restaurantId?: string) {
  const db = requireSupabaseDb();
  let query = db
    .from('feedback')
    .select('*')
    .in('alert_status', ['PENDING', 'FAILED'])
    .order('created_at', { ascending: true })
    .limit(50);

  if (restaurantId) {
    query = query.eq('restaurant_id', restaurantId);
  }

  const pendingRows = unwrapList(
    await query.returns<DbFeedbackRow[]>(),
    'listPendingComplaintAlerts'
  );

  let recovered = 0;
  let failed = 0;
  for (const row of pendingRows) {
    const fb = mapFeedback(row);
    if (!fb.isComplaint && fb.overallRating > 2) continue;

    const orderRow = unwrapMaybe(
      await db
        .from('orders')
        .select('order_number')
        .eq('id', fb.orderId)
        .maybeSingle<{ order_number: number }>(),
      'recoverAlertOrderLookup'
    );
    const updated = await attemptComplaintAlertCreation(fb, Number(orderRow?.order_number ?? 0));
    if (updated.alertStatus === 'COMPLETED') {
      recovered++;
    } else {
      failed++;
    }
  }

  return { processed: pendingRows.length, recovered, failed };
}

export async function listAdminFeedback(
  restaurantId: string,
  filters?: { from?: string; to?: string; complaintsOnly?: boolean }
) {
  const db = requireSupabaseDb();
  let query = db.from('feedback').select('*').eq('restaurant_id', restaurantId);

  if (filters?.from) {
    const dt = new Date(filters.from);
    if (!Number.isNaN(dt.getTime())) query = query.gte('created_at', dt.toISOString());
  }
  if (filters?.to) {
    const dt = new Date(filters.to);
    if (!Number.isNaN(dt.getTime())) {
      dt.setHours(23, 59, 59, 999);
      query = query.lte('created_at', dt.toISOString());
    }
  }
  if (filters?.complaintsOnly) {
    query = query.eq('is_complaint', true);
  }

  const fbRows = unwrapList(
    await query.order('created_at', { ascending: false }).limit(150).returns<DbFeedbackRow[]>(),
    'listAdminFeedback'
  ).map(mapFeedback);

  const orderIds = Array.from(new Set(fbRows.map((f) => f.orderId)));
  const customerIds = Array.from(
    new Set(fbRows.map((f) => f.customerId).filter((id): id is string => Boolean(id)))
  );

  const [orderRows, profileRows] = await Promise.all([
    orderIds.length > 0
      ? unwrapList(
          await db
            .from('orders')
            .select('id, order_number')
            .in('id', orderIds)
            .returns<Array<{ id: string; order_number: number }>>(),
          'adminFeedbackOrders'
        )
      : [],
    customerIds.length > 0
      ? unwrapList(
          await db
            .from('profiles')
            .select('id, full_name')
            .in('id', customerIds)
            .returns<Array<Pick<DbProfileRow, 'id' | 'full_name'>>>(),
          'adminFeedbackProfiles'
        )
      : [],
  ]);

  const orderMap = new Map(orderRows.map((o) => [o.id, Number(o.order_number)]));
  const profileMap = new Map(profileRows.map((p) => [p.id, p.full_name]));

  const rows = fbRows.map((f) => ({
    id: f.id,
    orderId: f.orderId,
    orderNumber: orderMap.get(f.orderId) ?? 0,
    customerName: f.customerId ? (profileMap.get(f.customerId) ?? null) : null,
    overallRating: f.overallRating,
    foodRating: f.foodRating,
    serviceRating: f.serviceRating,
    waitTimeRating: f.waitTimeRating,
    review: f.review,
    isComplaint: f.isComplaint,
    createdAt: f.createdAt,
    updatedAt: f.updatedAt,
  }));

  return {
    analytics: computeFeedbackAnalytics(rows),
    feedback: rows,
  };
}
