import 'server-only';
import { v5 as uuidv5 } from 'uuid';
import { ORDER_STATUS_LABELS } from '@/services/orders/logic';
import { requireSupabaseDb, unwrapList, unwrapMaybe, unwrapVoid } from '@/lib/db';
import type { MemberRole } from '@/lib/permissions/rbac';
import { mapNotification } from '@/lib/supabase/mappers';
import type { DbNotificationRow, DbOrderRow, DbSupportRequestRow } from '@/types/database';
import { notificationDelivery, parseWorkflowPreferences, resolvePreferences, workflowForNotification } from './preferences';

const customerType = 'CUSTOMER_ORDER_STATUS';

export async function notifyOrderCustomer(
  order: Pick<DbOrderRow, 'id' | 'status' | 'restaurant_id' | 'customer_id' | 'order_number'>
) {
  if (!order.customer_id || order.status === 'PLACED' || order.status === 'COMPLETED') return;

  try {
    // A retry must leave the original timestamp and read state intact.
    unwrapVoid(await requireSupabaseDb().from('notifications').upsert({
      id: uuidv5(`dineos:order:${order.id}:${order.status}`, uuidv5.URL),
      restaurant_id: order.restaurant_id,
      user_id: order.customer_id,
      type: customerType,
      title: `Order #${order.order_number}`,
      body: ORDER_STATUS_LABELS[order.status],
      link: `/customer/orders/${order.id}`,
    }, { onConflict: 'id', ignoreDuplicates: true }), 'notifyOrderCustomer');
  } catch (error) {
    console.error('[Customer order notification]', error);
  }
}

const supportUpdates = {
  RESPOND: 'The restaurant replied to your report.',
  RESOLVE: 'Your report was marked as resolved.',
  REOPEN: 'Your report was reopened.',
};

/** Points at the order, without the message text. Guests have no account and see updates on the order page. */
export async function notifySupportCustomer(
  request: Pick<DbSupportRequestRow, 'id' | 'order_id' | 'restaurant_id' | 'customer_id' | 'version'>,
  action: keyof typeof supportUpdates
) {
  if (!request.customer_id) return;
  try {
    unwrapVoid(await requireSupabaseDb().from('notifications').upsert({
      id: uuidv5(`dineos:support:${request.id}:${request.version}`, uuidv5.URL),
      restaurant_id: request.restaurant_id,
      user_id: request.customer_id,
      // The customer feed only lists this type.
      type: customerType,
      title: 'Order issue',
      body: supportUpdates[action],
      link: `/customer/orders/${request.order_id}`,
    }, { onConflict: 'id', ignoreDuplicates: true }), 'notifySupportCustomer');
  } catch (error) {
    console.error('[Customer support notification]', error);
  }
}

export async function notifyRestaurantStaff(params: {
  restaurantId: string;
  roles: MemberRole[];
  type: string;
  title: string;
  body: string;
  link?: string;
  roleLinks?: Partial<Record<MemberRole, string>>;
}) {
  const db = requireSupabaseDb();
  const recipients = unwrapList(
    await db
      .from('restaurant_members')
      .select('user_id, role, notification_preferences')
      .eq('restaurant_id', params.restaurantId)
      .eq('status', 'ACTIVE')
      .in('role', params.roles)
      .returns<Array<{ user_id: string; role: MemberRole; notification_preferences: unknown }>>(),
    'notifyStaffRecipients'
  );

  const restaurant = unwrapMaybe(await db.from('restaurants').select('notification_preferences')
    .eq('id', params.restaurantId).maybeSingle<{ notification_preferences: unknown }>(), 'notificationRestaurantDefaults');
  const defaults = parseWorkflowPreferences(restaurant?.notification_preferences);
  const uniqueUsers = Array.from(new Set(recipients.filter(recipient => {
    const workflow = workflowForNotification(recipient.role, params.type);
    const effective = resolvePreferences(workflow, defaults, parseWorkflowPreferences(recipient.notification_preferences));
    return notificationDelivery(params.type, effective).inApp;
  }).map(r => r.user_id)));
  if (uniqueUsers.length === 0) return [];

  const inserted = unwrapList(
    await db
      .from('notifications')
      .insert(
        uniqueUsers.map((userId) => ({
          restaurant_id: params.restaurantId,
          user_id: userId,
          type: params.type,
          title: params.title,
          body: params.body,
          link: params.roleLinks?.[recipients.find(r => r.user_id === userId)?.role ?? 'OWNER'] ?? params.link ?? null,
          is_read: false,
        }))
      )
      .select('*')
      .returns<DbNotificationRow[]>(),
    'notifyStaffInsert'
  );

  return inserted.map(mapNotification);
}

export async function listUserNotifications(userId: string, restaurantId: string | null) {
  const db = requireSupabaseDb();
  const rows = unwrapList(
    await db
      .from('notifications')
      .select('*')
      .eq('user_id', userId)
      .filter('type', restaurantId === null ? 'eq' : 'neq', customerType)
      .match(restaurantId === null ? {} : { restaurant_id: restaurantId })
      .order('created_at', { ascending: false })
      .limit(40)
      .returns<DbNotificationRow[]>(),
    'listUserNotifications'
  );
  return rows.map(mapNotification);
}

export async function markNotificationRead(userId: string, notificationId: string, restaurantId: string | null) {
  const db = requireSupabaseDb();
  const updated = unwrapMaybe(
    await db
      .from('notifications')
      .update({ is_read: true, read_at: new Date().toISOString() })
      .eq('id', notificationId)
      .eq('user_id', userId)
      .filter('type', restaurantId === null ? 'eq' : 'neq', customerType)
      .match(restaurantId === null ? {} : { restaurant_id: restaurantId })
      .select('*')
      .maybeSingle<DbNotificationRow>(),
    'markNotificationRead'
  );
  return updated ? mapNotification(updated) : null;
}

export async function markAllNotificationsRead(userId: string, restaurantId: string | null) {
  const db = requireSupabaseDb();
  unwrapVoid(
    await db
      .from('notifications')
      .update({ is_read: true, read_at: new Date().toISOString() })
      .eq('user_id', userId)
      .filter('type', restaurantId === null ? 'eq' : 'neq', customerType)
      .match(restaurantId === null ? {} : { restaurant_id: restaurantId })
      .eq('is_read', false),
    'markAllNotificationsRead'
  );
}
