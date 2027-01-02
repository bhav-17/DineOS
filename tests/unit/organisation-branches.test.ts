import { describe, expect, it } from 'vitest';
import {
  consolidateBranchAnalytics,
  visibleBranchIds,
  type BranchAnalyticsEntry,
} from '@/services/organisations/logic';
import { createBranchSchema } from '@/lib/validations/schemas';

const entry = (
  branchId: string,
  analytics: Partial<BranchAnalyticsEntry['analytics']>
): BranchAnalyticsEntry => ({
  branchId,
  branchName: branchId,
  branchSlug: branchId,
  isActive: true,
  analytics: {
    verifiedRevenuePaise: 0,
    totalOrders: 0,
    validOrdersCount: 0,
    completedOrders: 0,
    cancelledOrders: 0,
    averageOrderValuePaise: 0,
    pendingOrdersCount: 0,
    pendingPaymentsCount: 0,
    pendingPaymentsAmountPaise: 0,
    lowStockCount: 0,
    averageRating: null,
    feedbackCount: 0,
    ...analytics,
  },
});

describe('organisation branch visibility', () => {
  it('shows every branch to the organisation owner', () => {
    expect(
      visibleBranchIds({
        organisationOwnerUserId: 'owner',
        viewerUserId: 'owner',
        branchIds: ['a', 'b', 'c'],
        memberBranchIds: ['a'],
      })
    ).toEqual(['a', 'b', 'c']);
  });

  it('only shows assigned branches to staff', () => {
    expect(
      visibleBranchIds({
        organisationOwnerUserId: 'owner',
        viewerUserId: 'manager',
        branchIds: ['a', 'b', 'c'],
        memberBranchIds: ['b'],
      })
    ).toEqual(['b']);
  });

  it('ignores memberships outside the organisation', () => {
    expect(
      visibleBranchIds({
        organisationOwnerUserId: 'owner',
        viewerUserId: 'waiter',
        branchIds: ['a', 'b'],
        memberBranchIds: ['elsewhere'],
      })
    ).toEqual([]);
  });
});

describe('consolidated branch analytics', () => {
  it('sums branches and weights averages by volume', () => {
    const consolidated = consolidateBranchAnalytics([
      entry('a', {
        verifiedRevenuePaise: 10000,
        totalOrders: 10,
        validOrdersCount: 10,
        averageOrderValuePaise: 1000,
        averageRating: 5,
        feedbackCount: 2,
      }),
      entry('b', {
        verifiedRevenuePaise: 30000,
        totalOrders: 30,
        validOrdersCount: 30,
        averageOrderValuePaise: 2000,
        averageRating: 4,
        feedbackCount: 6,
        lowStockCount: 3,
      }),
    ]);

    expect(consolidated.branchCount).toBe(2);
    expect(consolidated.verifiedRevenuePaise).toBe(40000);
    expect(consolidated.totalOrders).toBe(40);
    expect(consolidated.averageOrderValuePaise).toBe(1750);
    expect(consolidated.averageRating).toBe(4.25);
    expect(consolidated.lowStockCount).toBe(3);
  });

  it('handles no authorised branches without dividing by zero', () => {
    const consolidated = consolidateBranchAnalytics([]);
    expect(consolidated.branchCount).toBe(0);
    expect(consolidated.averageOrderValuePaise).toBe(0);
    expect(consolidated.averageRating).toBeNull();
  });
});

describe('create branch validation', () => {
  it('normalises the slug and applies defaults', () => {
    const parsed = createBranchSchema.parse({
      name: 'Second Branch',
      slug: 'Second-Branch',
      address: '12 Market Road',
      phone: '9999999999',
    });
    expect(parsed.slug).toBe('second-branch');
    expect(parsed.currency).toBe('INR');
    expect(parsed.timezone).toBe('Asia/Kolkata');
  });

  it('rejects slugs that would break public branch URLs', () => {
    const parsed = createBranchSchema.safeParse({
      name: 'Second Branch',
      slug: 'second branch!',
      address: '12 Market Road',
      phone: '9999999999',
    });
    expect(parsed.success).toBe(false);
  });
});
