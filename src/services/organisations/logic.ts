import type { AnalyticsReport } from '@/services/analytics/logic';

export interface BranchSummary {
  id: string;
  slug: string;
  name: string;
  address: string;
  phone: string;
  email: string | null;
  currency: string;
  timezone: string;
  openingHours: Record<string, string>;
  isActive: boolean;
  /** Role the viewer holds on this branch, or null when they hold none. */
  viewerRole: string | null;
  /** Switching needs an active membership and an active branch. */
  canSwitch: boolean;
  isCurrent: boolean;
}

export interface BranchAnalyticsEntry {
  branchId: string;
  branchName: string;
  branchSlug: string;
  isActive: boolean;
  analytics: Pick<
    AnalyticsReport,
    | 'verifiedRevenuePaise'
    | 'totalOrders'
    | 'validOrdersCount'
    | 'completedOrders'
    | 'cancelledOrders'
    | 'averageOrderValuePaise'
    | 'pendingOrdersCount'
    | 'pendingPaymentsCount'
    | 'pendingPaymentsAmountPaise'
    | 'lowStockCount'
    | 'averageRating'
    | 'feedbackCount'
  >;
}

/**
 * Which branches a viewer may see. The organisation owner sees every branch.
 * Everyone else only sees branches they hold an active membership on, so a
 * waiter or manager assigned to one location never learns about, switches to,
 * or reads analytics for a sibling branch.
 */
export function visibleBranchIds(input: {
  organisationOwnerUserId: string;
  viewerUserId: string;
  branchIds: readonly string[];
  memberBranchIds: readonly string[];
}): string[] {
  if (input.organisationOwnerUserId === input.viewerUserId) {
    return [...input.branchIds];
  }
  const member = new Set(input.memberBranchIds);
  return input.branchIds.filter((id) => member.has(id));
}

export function consolidateBranchAnalytics(entries: readonly BranchAnalyticsEntry[]) {
  const sum = (pick: (entry: BranchAnalyticsEntry) => number) =>
    entries.reduce((total, entry) => total + pick(entry), 0);

  const validOrdersCount = sum((e) => e.analytics.validOrdersCount);
  // averageOrderValuePaise is a rounded mean per branch, so the consolidated
  // mean is weighted by valid orders instead of averaging the averages.
  const weightedOrderValue = sum(
    (e) => e.analytics.averageOrderValuePaise * e.analytics.validOrdersCount
  );
  const feedbackCount = sum((e) => e.analytics.feedbackCount);
  const weightedRating = sum(
    (e) => (e.analytics.averageRating ?? 0) * e.analytics.feedbackCount
  );

  return {
    branchCount: entries.length,
    verifiedRevenuePaise: sum((e) => e.analytics.verifiedRevenuePaise),
    totalOrders: sum((e) => e.analytics.totalOrders),
    validOrdersCount,
    completedOrders: sum((e) => e.analytics.completedOrders),
    cancelledOrders: sum((e) => e.analytics.cancelledOrders),
    averageOrderValuePaise:
      validOrdersCount > 0 ? Math.round(weightedOrderValue / validOrdersCount) : 0,
    pendingOrdersCount: sum((e) => e.analytics.pendingOrdersCount),
    pendingPaymentsCount: sum((e) => e.analytics.pendingPaymentsCount),
    pendingPaymentsAmountPaise: sum((e) => e.analytics.pendingPaymentsAmountPaise),
    lowStockCount: sum((e) => e.analytics.lowStockCount),
    averageRating:
      feedbackCount > 0 ? Number((weightedRating / feedbackCount).toFixed(2)) : null,
    feedbackCount,
  };
}
