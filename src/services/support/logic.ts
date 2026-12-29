import type { MemberRole } from '@/lib/permissions/rbac';
import type { OrderStatus } from '@/services/orders/logic';

export const SUPPORT_CATEGORIES = ['MISSING_ITEM', 'INCORRECT_ITEM', 'DELAY', 'PAYMENT', 'OTHER'] as const;
export type SupportCategory = (typeof SUPPORT_CATEGORIES)[number];
export type SupportStatus = 'OPEN' | 'IN_PROGRESS' | 'RESOLVED';
export type SupportEventKind =
  | 'CREATED'
  | 'ASSIGNED'
  | 'RESPONDED'
  | 'NOTE_ADDED'
  | 'RESOLVED'
  | 'REOPENED';

/** Kitchen staff are left out: requests can hold payment concerns. */
export const SUPPORT_ROLES: MemberRole[] = ['OWNER', 'MANAGER', 'WAITER'];

/** Staff-facing labels. Customer labels are translated in src/lib/i18n/messages.ts. */
export const SUPPORT_CATEGORY_LABELS: Record<SupportCategory, string> = {
  MISSING_ITEM: 'Missing item',
  INCORRECT_ITEM: 'Incorrect item',
  DELAY: 'Delayed order',
  PAYMENT: 'Payment concern',
  OTHER: 'Other issue',
};

export const SUPPORT_STATUS_LABELS: Record<SupportStatus, string> = {
  OPEN: 'Open',
  IN_PROGRESS: 'In progress',
  RESOLVED: 'Resolved',
};

export const CLOSED_ORDER_REPORT_HOURS = 24;

/**
 * Problem types a customer can still report for an order. Only decides what the form
 * offers; rpc_create_support_request() enforces the same rules on submission.
 */
export function reportableCategories(
  order: { status: OrderStatus; updatedAt: Date | string },
  requests: ReadonlyArray<{ category: SupportCategory; status: SupportStatus }>,
  nowMs = Date.now()
): SupportCategory[] {
  const isClosed = order.status === 'COMPLETED' || order.status === 'CANCELLED';
  const closedForMs = nowMs - new Date(order.updatedAt).getTime();
  if (isClosed && closedForMs > CLOSED_ORDER_REPORT_HOURS * 60 * 60 * 1000) return [];

  const unresolved = new Set(requests.filter((r) => r.status !== 'RESOLVED').map((r) => r.category));
  return SUPPORT_CATEGORIES.filter(
    (category) => !unresolved.has(category) && (order.status !== 'CANCELLED' || category === 'PAYMENT')
  );
}
