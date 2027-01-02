import type { CustomerContextPayload } from '@/components/customer/CustomerShell';
import type { KitchenProjectedTicket } from '@/services/orders/logic';
import type { RecoveryHistory, RecoveryRecord } from '@/services/service-recovery/logic';
import { buildRolePermissionMatrix } from '@/lib/permissions/rbac';

/** The time every screen is shown at. */
export const NOW = '2026-01-01T10:10:00.000Z';
const EARLIER = '2026-01-01T10:00:00.000Z';
const RESTAURANT_ID = 'test-restaurant';

const menuItem = {
  restaurantId: RESTAURANT_ID,
  categoryId: 'mains',
  description: 'Rice with vegetables and spices',
  pricePaise: 24900,
  imageUrl: null,
  dietaryType: 'VEG',
  prepTimeMinutes: 15,
  isAvailable: true,
  availabilityReason: 'AVAILABLE',
  isPopular: true,
  isRecommended: false,
  customizations: [],
};
const option = { priceDeltaPaise: 0, maxSelections: 1, isAvailable: true };
const categories = [{ id: 'mains', restaurantId: RESTAURANT_ID, name: 'Mains', description: null }];
const items = [
  { ...menuItem, id: 'biryani', name: 'Test Biryani' },
  {
    ...menuItem,
    id: 'curry',
    name: 'Test Curry',
    dietaryType: 'NON_VEG',
    isPopular: false,
    isRecommended: true,
    customizations: [
      { ...option, id: 'regular', groupName: 'Portion', optionType: 'VARIANT', name: 'Regular', isRequired: true },
      { ...option, id: 'large', groupName: 'Portion', optionType: 'VARIANT', name: 'Large', isRequired: true, priceDeltaPaise: 5000 },
      { ...option, id: 'raita', groupName: 'Extras', optionType: 'ADDON', name: 'Raita', isRequired: false },
    ],
  },
  { ...menuItem, id: 'soup', name: 'Test Soup', dietaryType: 'EGG', isAvailable: false, availabilityReason: 'MANUALLY_DISABLED' },
];

const context: CustomerContextPayload = {
  user: null,
  dining: {
    restaurant: {
      id: RESTAURANT_ID,
      slug: 'test-restaurant',
      name: 'Test Restaurant',
      address: '1 Test Street',
      phone: '+910000000000',
      currency: 'INR',
      isOpen: true,
      taxConfig: { taxRatePercent: 5, serviceChargePercent: 0 },
      paymentConfig: { allowCash: true, allowOnline: true },
      orderingPreferences: { allowGuestOrders: true, enableGames: true },
    },
    table: { id: 't1', tableNumber: 'T1', section: 'Main' },
    session: { id: 's1', openedAt: EARLIER, status: 'ACTIVE' },
  },
  openRequests: [],
};

const ticket = (id: number, status: KitchenProjectedTicket['status'], isOverdue = false): KitchenProjectedTicket => ({
  id: `order-${id}`,
  orderNumber: id,
  tableNumber: `T${id}`,
  tableSection: 'Main',
  status,
  specialInstructions: isOverdue ? 'No nuts' : null,
  createdAt: isOverdue ? '2026-01-01T09:40:00.000Z' : EARLIER,
  updatedAt: EARLIER,
  isOverdue,
  items: [
    { id: `item-${id}`, itemNameSnapshot: 'Test Biryani', quantity: 2, customizationSnapshot: [], specialInstructions: null },
  ],
});

const order = (id: number, status: string, paymentStatus: string) => ({
  id: `order-${id}`,
  tableId: 't1',
  tableSessionId: 's1',
  tableNumber: 'T1',
  orderNumber: id,
  status,
  totalAmountPaise: 26145,
  paymentStatus,
  preferredPaymentMethod: 'CASH',
  createdAt: EARLIER,
  items: [{ id: `item-${id}`, itemNameSnapshot: 'Test Biryani', quantity: 1 }],
});
const orders = [order(1, 'READY', 'PENDING'), order(2, 'SERVED', 'SUCCESS'), order(3, 'PREPARING', 'PENDING')];
const alert = (id: string, type: string, title: string) => ({
  id, type, title, priority: 'HIGH', status: 'OPEN', description: 'Table T1', relatedEntityId: null, createdAt: EARLIER,
});
const alerts = [
  alert('a1', 'CALL_WAITER', 'Table T1 needs a waiter'),
  alert('a2', 'PAYMENT_FAILED', 'Payment failed for order 1'),
  alert('a3', 'BILL_REQUEST', 'Table T1 wants the bill'),
];
const table = { tableNumber: 'T2', section: 'Patio', capacity: 4, isActive: true, activeSession: null };

const supportUpdates = [
  { id: 'e1', kind: 'CREATED', message: null, createdAt: EARLIER },
  { id: 'e2', kind: 'RESPONDED', message: 'Your naan is on the way.', createdAt: EARLIER },
];
const supportRequest = {
  id: 'support-1', category: 'MISSING_ITEM', description: 'The naan is missing.', status: 'IN_PROGRESS', createdAt: EARLIER,
};

const stocktakeSummary = {
  id: 'stocktake-1', status: 'DRAFT', notes: 'Cold room only', createdAt: EARLIER, startedByName: 'Test Owner',
};
const stocktakeLine = {
  id: 'line-1', ingredientId: 'rice', ingredientName: 'Basmati rice', unit: 'kg', snapshotQuantity: 10, expectedQuantity: 8,
  countedQuantity: 5, varianceQuantity: -3, varianceCostPaise: -36000, isMaterial: true, movedSinceCount: -1,
  note: 'Damp bag', countedByName: 'Test Owner', countedAt: EARLIER, version: 2,
};
export const stocktake = {
  ...stocktakeSummary, version: 4, submittedAt: null, submittedByName: null, postedAt: null, postedByName: null,
  cancelledAt: null, cancelledByName: null,
  lines: [
    stocktakeLine,
    { ...stocktakeLine, id: 'line-2', ingredientName: 'Sunflower oil', unit: 'l', snapshotQuantity: 8, varianceQuantity: 0.5,
      countedQuantity: 8.5, varianceCostPaise: 9000, isMaterial: false, movedSinceCount: 0, note: null },
    { ...stocktakeLine, id: 'line-3', ingredientName: 'Paneer', expectedQuantity: 10, countedQuantity: null, varianceQuantity: null,
      varianceCostPaise: null, isMaterial: false, movedSinceCount: null, note: null, countedByName: null, countedAt: null },
  ],
};

const recovery: RecoveryRecord = {
  id: 'recovery-1', orderNumber: 2, category: 'COMPLIMENTARY_ITEM', reason: 'Starter arrived late',
  details: 'Free dessert for the table', valuePaise: 15000, status: 'ACTIVE', feedbackRating: 2,
  createdAt: EARLIER, createdBy: 'Asha Rao', cancelledAt: null, cancelledBy: null, cancelReason: null,
};
const recoveryHistory: RecoveryHistory = {
  hasMore: true,
  records: [recovery, {
    ...recovery, id: 'recovery-2', category: 'GOODWILL_CREDIT', valuePaise: null, feedbackRating: null,
    status: 'CANCELLED', cancelledAt: NOW, cancelledBy: 'Asha Rao', cancelReason: 'Wrong order',
  }],
};

/** Responses for the API calls the screens make. Any call missing here fails the test. */
export const api: Record<string, unknown> = {
  '/api/customer/context': context,
  '/api/customer/favourites': { authenticated: false, menuItemIds: [] },
  '/api/customer/menu': {
    restaurant: context.dining!.restaurant,
    table: context.dining!.table,
    canOrder: true,
    categories,
    items,
  },
  '/api/customer/orders/order-2': {
    order: {
      ...order(2, 'SERVED', 'SUCCESS'),
      restaurantName: 'Test Restaurant',
      subtotalPaise: 24900,
      taxAmountPaise: 1245,
      serviceChargePaise: 0,
      discountAmountPaise: 0,
      specialInstructions: null,
      updatedAt: EARLIER,
      items: [{
        id: 'item-2', itemNameSnapshot: 'Test Biryani', quantity: 1, unitPriceSnapshotPaise: 24900,
        customizationSnapshot: [], specialInstructions: null, totalPricePaise: 24900,
      }],
      history: [{ id: 'h1', previousStatus: 'READY', newStatus: 'SERVED', notes: null, changedAt: EARLIER }],
    },
  },
  '/api/customer/orders/order-2/support-requests': {
    requests: [{ ...supportRequest, updates: supportUpdates }],
    reportableCategories: ['INCORRECT_ITEM', 'DELAY', 'PAYMENT', 'OTHER'],
  },
  '/api/customer/orders/order-2/receipt-email': {
    orderId: 'order-2',
    restaurantId: RESTAURANT_ID,
    eligible: true,
    ineligibleReason: null,
    verifiedEmail: true,
    verifiedEmailMasked: 'd***r@example.com',
    hasActivePending: false,
    canSend: true,
    cooldownRemainingSeconds: 0,
    latestDelivery: null,
    deliveries: [],
  },
  '/api/admin/inventory/stocktakes': { stocktakes: [stocktakeSummary] },
  '/api/admin/inventory/stocktakes/stocktake-1': { stocktake },
  '/api/staff/support-requests': {
    requests: [{
      ...supportRequest,
      version: 2,
      resolvedAt: null,
      assignedTo: null,
      assignedToName: null,
      order: { orderNumber: 2, status: 'SERVED', paymentStatus: 'SUCCESS', tableNumber: 'T1' },
      events: supportUpdates.map((e, i) => ({ ...e, isPublic: true, actorName: i ? 'Test Staff' : 'Customer' })),
    }],
    currentUserId: 'test-user',
    canAssignOthers: true,
    assignableStaff: [{ userId: 'test-user', fullName: 'Test Staff', role: 'WAITER' }],
  },
  '/api/kitchen/orders': {
    tickets: [ticket(1, 'PLACED', true), ticket(2, 'ACCEPTED'), ticket(3, 'PREPARING'), ticket(4, 'READY')],
    stations: [{ id: 'grill', name: 'Grill', isActive: true }],
    overdueThresholdMinutes: 15,
    stockAlerts: [{ id: 'stock', title: 'Rice is low', description: '2 kg left', createdAt: EARLIER }],
    notificationEvents: [{ id: 'late', type: 'ORDER_DELAYED', title: 'Order 1 is overdue' }],
  },
  '/api/staff/floor': {
    tables: [
      {
        ...table,
        id: 't1',
        tableNumber: 'T1',
        section: 'Main',
        activeSession: {
          id: 's1', openedAt: EARLIER, participantCount: 2, orders, unpaidAmountPaise: 52290, readyCount: 1, activeCount: 2,
        },
        alerts,
      },
      { ...table, id: 't2', alerts: [] },
      { ...table, id: 't3', tableNumber: 'T3', isActive: false, alerts: [] },
    ],
    orders,
    alerts,
  },
  '/api/notifications': {
    notifications: [{ id: 'n1', title: 'New order', message: 'Order 1', link: null, isRead: false, createdAt: EARLIER }],
    unreadCount: 1,
  },
  '/api/tables': {
    tables: [
      {
        ...table,
        id: 't1',
        tableNumber: 'T1',
        qrToken: 'test-token-1',
        activeSession: {
          id: 's1', openedAt: EARLIER, participantCount: 2, orderCount: 3, openOrdersCount: 2, unpaidAmountPaise: 52290,
        },
      },
      { ...table, id: 't2', qrToken: 'test-token-2' },
      { ...table, id: 't3', tableNumber: 'T3', isActive: false, qrToken: 'test-token-3' },
    ],
  },
  '/api/admin/menu': { categories, items },
  '/api/admin/service-recovery': recoveryHistory,
  '/api/admin/orders': {
    orders: [
      {
        id: 'order-1',
        orderNumber: 42,
        tableNumber: 'T1',
        status: 'PREPARING',
        paymentStatus: 'PENDING',
        totalAmountPaise: 52290,
        createdAt: EARLIER,
        receiptId: null,
        items: [],
      },
    ],
    total: 1,
  },
  '/api/admin/payments': {
    payments: [
      {
        id: 'pay-1',
        orderId: 'order-1',
        orderNumber: 42,
        method: 'UPI',
        status: 'SUCCESS',
        amountPaise: 52290,
        refundedAmountPaise: 0,
        pendingRefundPaise: 0,
        razorpayPaymentId: 'pay_test_1',
        razorpayOrderId: 'order_test_1',
        failureReason: null,
        confirmedAt: EARLIER,
        createdAt: EARLIER,
        latestRefund: null,
      },
    ],
  },
  '/api/staff/alerts': {
    alerts: [
      {
        id: 'alert-1',
        type: 'LOW_STOCK',
        priority: 'HIGH',
        status: 'OPEN',
        title: 'Basmati rice below reorder level',
        description: '2 kg remaining, threshold is 5 kg.',
        assignedTo: null,
        assignedToName: null,
        createdAt: EARLIER,
      },
    ],
    assignableStaff: [],
    currentActor: { canAssignOthers: false },
  },
  '/api/staff': {
    members: [
      {
        id: 'member-owner',
        userId: 'user-owner',
        fullName: 'Test Owner',
        email: 'owner@test.example',
        phone: null,
        role: 'OWNER',
        status: 'ACTIVE',
        hasPin: true,
        permissions: [],
        isSystemRole: true,
        permissionsVersion: 1,
        department: null,
        assignedSection: null,
        lastActiveAt: EARLIER,
      },
      {
        id: 'member-waiter',
        userId: 'user-waiter',
        fullName: 'Test Waiter',
        email: 'waiter@test.example',
        phone: null,
        role: 'WAITER',
        status: 'ACTIVE',
        hasPin: false,
        permissions: [],
        isSystemRole: false,
        permissionsVersion: 1,
        department: 'Floor',
        assignedSection: 'Main',
        lastActiveAt: null,
      },
    ],
    invitations: [
      {
        id: 'invite-1',
        email: 'cook@test.example',
        fullName: 'Test Cook',
        phone: null,
        role: 'KITCHEN',
        status: 'PENDING',
        expiresAt: '2026-01-08T10:00:00.000Z',
      },
    ],
    currentMemberId: 'member-owner',
  },
  '/api/staff/permissions': buildRolePermissionMatrix('OWNER'),
  '/api/staff/permissions/history': { history: [] },
  '/api/admin/payment-reconciliation': {
    from: '2026-01-01',
    to: '2026-01-31',
    timeZone: 'Asia/Kolkata',
    rows: [
      {
        id: 'pay-1',
        orderId: 'order-1',
        orderNumber: 42,
        method: 'UPI',
        provider: 'razorpay',
        group: 'SUCCESS',
        amountPaise: 52290,
        refundedAmountPaise: 0,
        netAmountPaise: 52290,
        createdAt: EARLIER,
        confirmedAt: EARLIER,
        providerPaymentReference: 'pay_test_1',
        providerOrderReference: 'order_test_1',
        providerState: 'captured',
        disagreement: false,
        providerObservedAt: null,
        missingReference: false,
      },
    ],
    groups: [
      {
        status: 'SUCCESS',
        method: 'UPI',
        provider: 'razorpay',
        count: 1,
        amountPaise: 52290,
        refundedAmountPaise: 0,
        netAmountPaise: 52290,
      },
    ],
  },
  '/api/admin/inventory': {
    ingredients: [
      {
        id: 'rice',
        name: 'Basmati rice',
        sku: 'RICE-5',
        unit: 'kg',
        costPerUnitPaise: 12000,
        supplier: 'Test Supplier',
        currentQuantity: 4,
        lowStockThreshold: 5,
        isLowStock: true,
      },
    ],
    recipes: [],
    movements: [],
    menuItems: [{ id: 'biryani', name: 'Test Biryani' }],
  },
  '/api/admin/inventory/wastage': {
    totals: { eventCount: 1, quantityByUnit: [{ unit: 'kg', quantity: 0.5 }], estimatedCostPaise: 6000, costedEvents: 1 },
    byIngredient: [
      { key: 'rice', label: 'Basmati rice', unit: 'kg', eventCount: 1, quantity: 0.5, estimatedCostPaise: 6000, costedEvents: 1 },
    ],
    byReason: [
      { key: 'SPOILAGE', label: 'Spoilage', unit: 'kg', eventCount: 1, quantity: 0.5, estimatedCostPaise: 6000, costedEvents: 1 },
    ],
    events: [
      {
        id: 'w1',
        ingredientId: 'rice',
        ingredientName: 'Basmati rice',
        unit: 'kg',
        reason: 'SPOILAGE',
        quantity: 0.5,
        notes: 'Damp bag',
        actor: 'Test Owner',
        createdAt: EARLIER,
        costPerUnitPaise: 12000,
      },
    ],
  },
  '/api/admin/analytics': {
    analytics: {
      verifiedRevenuePaise: 52290,
      completedOrders: 1,
      totalOrders: 3,
      cancelledOrders: 0,
      pendingOrdersCount: 2,
      averageOrderValuePaise: 17430,
      pendingPaymentsCount: 2,
      pendingPaymentsAmountPaise: 104580,
      averageRating: 4.5,
      feedbackCount: 2,
      lowStockCount: 1,
      seriesOverTime: [{ date: '2026-01-01', revenuePaise: 52290, ordersCount: 3 }],
      paymentMethodDistribution: [{ method: 'UPI', count: 1, amountPaise: 52290 }],
      popularMenuItems: [{ name: 'Test Biryani', quantity: 3, revenuePaise: 74700 }],
      categoryPerformance: [{ category: 'Mains', quantity: 3, revenuePaise: 74700 }],
      peakHours: Array.from({ length: 24 }, (_, hour) => ({ hour, orders: hour === 10 ? 3 : 0 })),
      kitchenPreparation: null,
      weekdayDemand: null,
    },
  },
  '/api/admin/analytics/financial': {
    anchor: '2026-01-01',
    start: '2025-12-31',
    end: '2026-01-01',
    timeZone: 'Asia/Kolkata',
    summary: {
      grossCapturedPaise: 52290,
      refundsPaise: 0,
      netCollectedPaise: 52290,
      cashNetPaise: 0,
      onlineNetPaise: 52290,
      orderCount: 1,
      cancelledOrderCount: 0,
      orderValuePaise: 52290,
      averageOrderValuePaise: 52290,
    },
  },
  '/api/admin/preparation-stations': {
    stations: [
      { id: 'st-1', name: 'Hot kitchen', displayOrder: 0, isActive: true },
      { id: 'st-2', name: 'Cold station', displayOrder: 1, isActive: false },
    ],
    menuItems: [{ id: 'biryani', name: 'Test Biryani' }],
    kitchenMembers: [],
    menuMappings: [],
    staffMappings: [],
  },
  '/api/admin/promo-codes': {
    promoCodes: [
      {
        id: 'promo-1',
        code: 'WELCOME10',
        discountRuleId: 'rule-1',
        discountRuleLabel: 'Welcome discount',
        discountRuleType: 'PERCENTAGE',
        discountRuleValue: 10,
        discountRuleEnabled: true,
        discountRuleRequiresPromoCode: true,
        status: 'ACTIVE',
        globalUsageLimit: 100,
        perCustomerUsageLimit: 1,
        usageCount: 3,
        startsAt: null,
        endsAt: null,
        minimumSubtotalPaise: null,
        requiresCustomer: false,
        createdAt: EARLIER,
      },
    ],
    discountRules: [
      { id: 'rule-1', label: 'Welcome discount', enabled: true, type: 'PERCENTAGE', value: 10, requiresPromoCode: true },
    ],
  },
  '/api/admin/analytics-reports': {
    schedules: [
      {
        id: 'sched-1',
        frequency: 'WEEKLY',
        send_time: '09:00:00',
        weekday: 1,
        month_day: null,
        period_days: 7,
        report_types: ['OVERVIEW'],
        is_active: true,
        next_run_at: '2026-01-05T03:30:00.000Z',
        recipient: { memberId: 'member-owner', name: 'Test Owner', email: 'owner@test.example', role: 'OWNER' },
      },
    ],
    recipients: [
      { memberId: 'member-owner', name: 'Test Owner', email: 'owner@test.example', role: 'OWNER' },
    ],
  },
  '/api/admin/procurement/replenishment': {
    suggestions: [
      {
        ingredientId: 'rice',
        ingredientName: 'Basmati rice',
        unit: 'kg',
        supplierId: 'sup-1',
        supplierName: 'Test Supplier',
        supplierMatchAmbiguous: false,
        currentQuantity: 4,
        reorderThreshold: 5,
        openOrderQuantity: 0,
        recentAverageDailyUsage: 0.5,
        usageHistorySufficient: true,
        usageOrderCount: 12,
        incompatibleOpenOrderUnits: [],
        costPerUnitPaise: 12000,
        targetQuantity: 10,
        suggestedQuantity: 6,
        draftCreated: false,
      },
    ],
  },
  '/api/admin/audit-logs': {
    logs: [
      {
        id: 'log-1',
        createdAt: EARLIER,
        actorName: 'Test Owner',
        action: 'menu.item.update',
        entityType: 'menu_item',
        entityId: 'biryani',
        metadata: { pricePaise: 24900 },
      },
    ],
    total: 1,
    page: 1,
    pageSize: 25,
    filterOptions: { actions: ['menu.item.update'], actors: [{ userId: 'user-owner', name: 'Test Owner' }] },
  },
};

export const handover = {
  timezone: 'Asia/Kolkata',
  shifts: [{ id: 'morning', startsAt: '2026-01-01T02:30:00Z', endsAt: '2026-01-01T10:30:00Z' }],
  hasMore: false,
  notes: [{
    id: 'supply', content: 'Only two cartons of oat milk left. The replacement order arrives at 5 pm.',
    area: 'INVENTORY', status: 'ACKNOWLEDGED', author: 'Dev Patel', createdAt: '2026-01-01T08:30:00Z',
    acknowledgedBy: 'Asha Rao', acknowledgedAt: EARLIER, shiftStart: null, resolvedBy: null, resolvedAt: null,
  }],
};
