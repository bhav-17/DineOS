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

  let saved;
  if (existing) {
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
        })
        .select('*')
        .single<DbFeedbackRow>(),
      'insertFeedback'
    );
    saved = mapFeedback(ins);
  }

  if (input.isComplaint || input.overallRating <= 2) {
    await createOrTouchAlert({
      restaurantId: orderRow.restaurantId,
      type: 'CUSTOMER_FEEDBACK',
      priority: 'HIGH',
      title: `Low rating (${input.overallRating}/5) on Order #${orderRow.orderNumber}`,
      description: input.review || 'Guest flagged an issue in post-meal feedback.',
      relatedEntityType: 'feedback',
      relatedEntityId: saved.id,
      dedupeKey: buildAlertDedupeKey('CUSTOMER_FEEDBACK', orderRow.id),
    });
  }

  return saved;
}

export async function listAdminFeedback(
  restaurantId: string,
  filters?: {
    from?: string;
    to?: string;
    complaintsOnly?: boolean;
    cursor?: string | null;
    limit?: number | null;
  }
) {
  const db = requireSupabaseDb();
  const limit =
    filters?.limit == null ? 25 : Math.floor(Number(filters.limit));

  if (!Number.isFinite(limit) || limit < 1 || limit > 100) {
    throw new DomainError('Pagination limit must be between 1 and 100.', 400);
  }

  const decodedCursor = filters?.cursor ? decodeFeedbackCursor(filters.cursor) : null;

  const parseDateStartUtc = (val: string) => {
    const isoDay = /^\d{4}-\d{2}-\d{2}$/.test(val) ? `${val}T00:00:00.000Z` : val;
    const dt = new Date(isoDay);
    if (Number.isNaN(dt.getTime())) {
      throw new DomainError('Invalid date filter.', 400);
    }
    return dt;
  };

  const fromIso = filters?.from ? parseDateStartUtc(filters.from).toISOString() : null;
  let toExclusiveIso: string | null = null;
  if (filters?.to) {
    const toStart = parseDateStartUtc(filters.to);
    toStart.setUTCDate(toStart.getUTCDate() + 1);
    toExclusiveIso = toStart.toISOString();
  }

  let pageQuery = db.from('feedback').select('*').eq('restaurant_id', restaurantId);
  let analyticsQuery = db
    .from('feedback')
    .select('overall_rating, food_rating, service_rating, wait_time_rating, is_complaint')
    .eq('restaurant_id', restaurantId);

  if (fromIso) {
    pageQuery = pageQuery.gte('created_at', fromIso);
    analyticsQuery = analyticsQuery.gte('created_at', fromIso);
  }
  if (toExclusiveIso) {
    pageQuery = pageQuery.lt('created_at', toExclusiveIso);
    analyticsQuery = analyticsQuery.lt('created_at', toExclusiveIso);
  }
  if (filters?.complaintsOnly) {
    pageQuery = pageQuery.eq('is_complaint', true);
    analyticsQuery = analyticsQuery.eq('is_complaint', true);
  }

  if (decodedCursor) {
    pageQuery = pageQuery.or(
      `created_at.lt.${decodedCursor.createdAt},and(created_at.eq.${decodedCursor.createdAt},id.lt.${decodedCursor.id})`
    );
  }

  type AnalyticsRow = Pick<
    DbFeedbackRow,
    'overall_rating' | 'food_rating' | 'service_rating' | 'wait_time_rating' | 'is_complaint'
  >;

  const fetchAllAnalyticsRows = async (): Promise<AnalyticsRow[]> => {
    const batchSize = 1000;
    const all: AnalyticsRow[] = [];
    for (let offset = 0; ; offset += batchSize) {
      let batchQuery = db
        .from('feedback')
        .select('overall_rating, food_rating, service_rating, wait_time_rating, is_complaint')
        .eq('restaurant_id', restaurantId)
        .order('created_at', { ascending: false })
        .order('id', { ascending: false });

      if (fromIso) batchQuery = batchQuery.gte('created_at', fromIso);
      if (toExclusiveIso) batchQuery = batchQuery.lt('created_at', toExclusiveIso);
      if (filters?.complaintsOnly) batchQuery = batchQuery.eq('is_complaint', true);

      const batch = unwrapList(
        await batchQuery.range(offset, offset + batchSize - 1).returns<AnalyticsRow[]>(),
        'listAdminFeedbackAnalytics'
      );
      all.push(...batch);
      if (batch.length < batchSize) break;
    }
    return all;
  };

  const [rawPageRows, rawAnalyticsRows] = await Promise.all([
    unwrapList(
      await pageQuery
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .limit(limit + 1)
        .returns<DbFeedbackRow[]>(),
      'listAdminFeedback'
    ),
    fetchAllAnalyticsRows(),
  ]);

  const hasMore = rawPageRows.length > limit;
  const fbRows = rawPageRows.slice(0, limit).map(mapFeedback);
  const lastRow = fbRows[fbRows.length - 1];
  const nextCursor =
    hasMore && lastRow ? encodeFeedbackCursor(lastRow.createdAt, lastRow.id) : null;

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

  const analytics = computeFeedbackAnalytics(
    rawAnalyticsRows.map((r) => ({
      overallRating: Number(r.overall_rating),
      foodRating: Number(r.food_rating),
      serviceRating: Number(r.service_rating),
      waitTimeRating: Number(r.wait_time_rating),
      isComplaint: Boolean(r.is_complaint),
    }))
  );

  return {
    analytics,
    feedback: rows,
    pagination: {
      nextCursor,
      hasMore,
      limit,
    },
  };
}
