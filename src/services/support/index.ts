import 'server-only';
import type { z } from 'zod';
import type { ActiveMembershipContext } from '@/lib/auth/session';
import { requireSupabaseDb, unwrapData, unwrapList, unwrapMaybe } from '@/lib/db';
import { DomainError } from '@/lib/errors';
import type { createSupportRequestSchema, supportRequestActionSchema } from '@/lib/validations/schemas';
import { notifyRestaurantStaff, notifySupportCustomer } from '@/services/notifications';
import {
  reportableCategories,
  SUPPORT_CATEGORY_LABELS,
  SUPPORT_ROLES,
  type SupportEventKind,
} from '@/services/support/logic';
import type { DbOrderRow, DbSupportRequestEventRow, DbSupportRequestRow } from '@/types/database';

export interface CustomerIdentity {
  tableSessionId: string | null;
  customerId: string | null;
  guestSessionId: string | null;
}

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

function assertId(id: string, what: string) {
  if (!UUID.test(id)) throw new DomainError(`${what} not found.`, 404);
}

/** The customer's view of an order's requests. Never includes notes, assignment or staff identity. */
export async function listCustomerSupportRequests(orderId: string, identity: CustomerIdentity) {
  assertId(orderId, 'Order');
  const db = requireSupabaseDb();
  const order = unwrapMaybe(
    await db
      .from('orders')
      .select('id, restaurant_id, table_session_id, customer_id, guest_session_id, status, updated_at')
      .eq('id', orderId)
      .maybeSingle<
        Pick<
          DbOrderRow,
          'id' | 'restaurant_id' | 'table_session_id' | 'customer_id' | 'guest_session_id' | 'status' | 'updated_at'
        >
      >(),
    'supportFindOrder'
  );
  const ownsOrder =
    order &&
    ((identity.tableSessionId && order.table_session_id === identity.tableSessionId) ||
      (identity.customerId && order.customer_id === identity.customerId) ||
      (identity.guestSessionId && order.guest_session_id === identity.guestSessionId));
  if (!ownsOrder) throw new DomainError('Order not found.', 404);

  const requests = unwrapList(
    await db
      .from('support_requests')
      .select('id, category, description, status, created_at')
      .eq('restaurant_id', order.restaurant_id)
      .eq('order_id', order.id)
      .order('created_at', { ascending: false })
      .limit(20)
      .returns<Array<Pick<DbSupportRequestRow, 'id' | 'category' | 'description' | 'status' | 'created_at'>>>(),
    'listCustomerSupportRequests'
  );
  const events = requests.length
    ? unwrapList(
        await db
          .from('support_request_events')
          .select('id, request_id, kind, message, created_at')
          .eq('restaurant_id', order.restaurant_id)
          .eq('is_public', true)
          .in('request_id', requests.map((r) => r.id))
          .order('created_at', { ascending: true })
          .returns<
            Array<Pick<DbSupportRequestEventRow, 'id' | 'request_id' | 'kind' | 'message' | 'created_at'>>
          >(),
        'listCustomerSupportEvents'
      )
    : [];

  return {
    reportableCategories: reportableCategories({ status: order.status, updatedAt: order.updated_at }, requests),
    requests: requests.map((r) => ({
      id: r.id,
      category: r.category,
      description: r.description,
      status: r.status,
      createdAt: r.created_at,
      updates: events
        .filter((e) => e.request_id === r.id)
        .map((e) => ({ id: e.id, kind: e.kind, message: e.message, createdAt: e.created_at })),
    })),
  };
}

export async function createSupportRequest(
  orderId: string,
  identity: CustomerIdentity,
  input: z.infer<typeof createSupportRequestSchema>,
  ipAddress: string | null
) {
  assertId(orderId, 'Order');
  const { request, replayed } = unwrapData<{ request: DbSupportRequestRow; replayed: boolean }>(
    await requireSupabaseDb().rpc('rpc_create_support_request', {
      p_order_id: orderId,
      p_table_session_id: identity.tableSessionId,
      p_customer_id: identity.customerId,
      p_guest_session_id: identity.guestSessionId,
      p_category: input.category,
      p_description: input.description,
      p_idempotency_key: input.idempotencyKey,
      p_ip_address: ipAddress,
    }),
    'rpc_create_support_request'
  );

  if (!replayed) {
    // The report is saved. A failed notification must not make the customer send it again.
    try {
      await notifyRestaurantStaff({
        restaurantId: request.restaurant_id,
        roles: SUPPORT_ROLES,
        type: 'SUPPORT_REQUEST',
        title: `Order issue: ${SUPPORT_CATEGORY_LABELS[request.category]}`,
        body: request.description,
        link: '/admin/support',
        roleLinks: { WAITER: '/staff/support' },
      });
    } catch (error) {
      console.error('[Support request notification]', error);
    }
  }
  return { id: request.id, replayed };
}

const STAFF_PAGE_SIZE = 100;

export async function listStaffSupportRequests(restaurantId: string, view: 'open' | 'resolved') {
  const db = requireSupabaseDb();
  const base = db.from('support_requests').select('*').eq('restaurant_id', restaurantId);
  const requests = unwrapList(
    await (view === 'open'
      ? base.neq('status', 'RESOLVED').order('created_at', { ascending: true })
      : base.eq('status', 'RESOLVED').order('resolved_at', { ascending: false })
    )
      .limit(STAFF_PAGE_SIZE)
      .returns<DbSupportRequestRow[]>(),
    'listStaffSupportRequests'
  );
  if (requests.length === 0) return [];

  const [events, orders] = await Promise.all([
    db
      .from('support_request_events')
      .select('*')
      .eq('restaurant_id', restaurantId)
      .in('request_id', requests.map((r) => r.id))
      .order('created_at', { ascending: true })
      .returns<DbSupportRequestEventRow[]>()
      .then((res) => unwrapList(res, 'listStaffSupportEvents')),
    db
      .from('orders')
      .select('id, order_number, status, payment_status, table_id')
      .eq('restaurant_id', restaurantId)
      .in('id', [...new Set(requests.map((r) => r.order_id))])
      .returns<Array<Pick<DbOrderRow, 'id' | 'order_number' | 'status' | 'payment_status' | 'table_id'>>>()
      .then((res) => unwrapList(res, 'listStaffSupportOrders')),
  ]);

  const tableIds = [...new Set(orders.map((o) => o.table_id).filter((id): id is string => Boolean(id)))];
  // The customer's account id is on CREATED events, so only staff events are looked up by name.
  const staffIds = [
    ...new Set(
      [
        ...requests.map((r) => r.assigned_to),
        ...events.filter((e) => e.kind !== 'CREATED').map((e) => e.actor_user_id),
      ].filter((id): id is string => Boolean(id))
    ),
  ];
  const [tables, profiles] = await Promise.all([
    tableIds.length
      ? db
          .from('restaurant_tables')
          .select('id, table_number')
          .eq('restaurant_id', restaurantId)
          .in('id', tableIds)
          .returns<Array<{ id: string; table_number: string }>>()
          .then((res) => unwrapList(res, 'listStaffSupportTables'))
      : [],
    staffIds.length
      ? db
          .from('profiles')
          .select('id, full_name')
          .in('id', staffIds)
          .returns<Array<{ id: string; full_name: string | null }>>()
          .then((res) => unwrapList(res, 'listStaffSupportProfiles'))
      : [],
  ]);
  const orderById = new Map(orders.map((o) => [o.id, o]));
  const tableById = new Map(tables.map((t) => [t.id, t.table_number]));
  const nameById = new Map(profiles.map((p) => [p.id, p.full_name?.trim()]));
  const staffName = (id: string | null, kind?: SupportEventKind) =>
    kind === 'CREATED' ? 'Customer' : id ? nameById.get(id) || 'Staff member' : 'Former staff';

  return requests.map((r) => {
    const order = orderById.get(r.order_id);
    return {
      id: r.id,
      category: r.category,
      description: r.description,
      status: r.status,
      version: r.version,
      createdAt: r.created_at,
      resolvedAt: r.resolved_at,
      assignedTo: r.assigned_to,
      assignedToName: r.assigned_to ? staffName(r.assigned_to) : null,
      order: {
        orderNumber: Number(order?.order_number ?? 0),
        status: order?.status ?? null,
        paymentStatus: order?.payment_status ?? null,
        tableNumber: order?.table_id ? (tableById.get(order.table_id) ?? null) : null,
      },
      events: events
        .filter((e) => e.request_id === r.id)
        .map((e) => ({
          id: e.id,
          kind: e.kind,
          isPublic: e.is_public,
          message: e.message,
          actorName: staffName(e.actor_user_id, e.kind),
          createdAt: e.created_at,
        })),
    };
  });
}

export async function updateSupportRequest(
  actor: ActiveMembershipContext,
  requestId: string,
  input: z.infer<typeof supportRequestActionSchema>,
  ipAddress: string | null
) {
  assertId(requestId, 'Support request');
  const db = requireSupabaseDb();
  const updated = unwrapData<DbSupportRequestRow>(
    await db.rpc('rpc_update_support_request', {
      p_restaurant_id: actor.restaurantId,
      p_request_id: requestId,
      p_actor_user_id: actor.userId,
      p_actor_member_id: actor.memberId,
      p_expected_version: input.expectedVersion,
      p_action: input.action,
      p_message: 'message' in input ? (input.message ?? null) : null,
      p_assignee_user_id: input.action === 'ASSIGN' ? input.assigneeUserId : null,
      p_ip_address: ipAddress,
    }),
    'rpc_update_support_request'
  );

  if (updated.customer_id && input.action !== 'ASSIGN' && input.action !== 'ADD_NOTE') {
    await notifySupportCustomer(updated, input.action);
  }
  return { id: updated.id, status: updated.status, version: updated.version };
}

export type StaffSupportRequest = Awaited<ReturnType<typeof listStaffSupportRequests>>[number];
export type CustomerSupportWorkspace = Awaited<ReturnType<typeof listCustomerSupportRequests>>;
