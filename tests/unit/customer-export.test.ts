import { describe, expect, it } from 'vitest';
import {
  CUSTOMER_EXPORT_FORMAT,
  CUSTOMER_EXPORT_VERSION,
  buildCustomerExportPayload,
  exportCustomerData,
} from '@/services/customer-export';
import { vi } from 'vitest';

const dbMocks = vi.hoisted(() => ({
  from: vi.fn(),
}));

vi.mock('@/lib/db', async () => {
  const actual = await vi.importActual<typeof import('@/lib/db')>('@/lib/db');
  return {
    ...actual,
    requireSupabaseDb: () => ({ from: dbMocks.from }),
  };
});
import type {
  DbFeedbackRow,
  DbOrderItemRow,
  DbOrderRow,
  DbPaymentRow,
  DbReceiptRow,
} from '@/types/database';

function order(overrides: Partial<DbOrderRow>): DbOrderRow {
  return {
    id: 'ord-1',
    restaurant_id: 'rest-1',
    table_id: 'tbl-1',
    table_session_id: 'sess-1',
    customer_id: 'cust-1',
    guest_session_id: null,
    order_number: 101,
    status: 'COMPLETED',
    subtotal_paise: 50000,
    tax_amount_paise: 2500,
    service_charge_paise: 0,
    discount_amount_paise: 0,
    total_amount_paise: 52500,
    payment_status: 'SUCCESS',
    preferred_payment_method: 'UPI',
    special_instructions: null,
    inventory_deducted_at: '2026-12-20T10:00:00Z',
    inventory_restored_at: null,
    created_at: '2026-12-20T10:00:00Z',
    updated_at: '2026-12-20T10:30:00Z',
    ...overrides,
  };
}

describe('buildCustomerExportPayload (#117)', () => {
  it('returns an empty export structure for a customer with no dining history', () => {
    const payload = buildCustomerExportPayload({
      profile: {
        id: 'cust-empty',
        email: 'empty@example.com',
        fullName: 'Empty Diner',
        phone: null,
      },
      orders: [],
      orderItems: [],
      payments: [],
      receipts: [],
      feedback: [],
      restaurants: [],
      generatedAt: '2026-12-27T12:00:00.000Z',
    });

    expect(payload.format).toBe(CUSTOMER_EXPORT_FORMAT);
    expect(payload.version).toBe(CUSTOMER_EXPORT_VERSION);
    expect(payload.generatedAt).toBe('2026-12-27T12:00:00.000Z');
    expect(payload.orders).toEqual([]);
    expect(payload.feedback).toEqual([]);
    expect(payload.restaurants).toEqual([]);
    expect(payload.pagination.exportedOrders).toBe(0);
    expect(payload.pagination.truncated).toBe(false);
  });

  it('exports across multiple restaurants while excluding unlinked guest sessions, other customers, and secrets', () => {
    const orders: DbOrderRow[] = [
      order({ id: 'ord-r1', restaurant_id: 'rest-1', customer_id: 'cust-1', order_number: 1 }),
      order({ id: 'ord-r2', restaurant_id: 'rest-2', customer_id: 'cust-1', order_number: 2 }),
      // Unlinked guest order must NEVER be included even if guest_session_id is present.
      order({
        id: 'ord-guest',
        restaurant_id: 'rest-1',
        customer_id: null,
        guest_session_id: 'guest-999',
        order_number: 3,
      }),
      // Another customer's order must NEVER leak.
      order({ id: 'ord-other', restaurant_id: 'rest-3', customer_id: 'cust-2', order_number: 4 }),
    ];

    const orderItems: DbOrderItemRow[] = [
      {
        id: 'item-1',
        restaurant_id: 'rest-1',
        order_id: 'ord-r1',
        menu_item_id: 'm-1',
        item_name_snapshot: 'Masala Dosa',
        quantity: 2,
        unit_price_snapshot_paise: 15000,
        customization_snapshot: [],
        special_instructions: 'Extra crisp',
        total_price_paise: 30000,
        created_at: '2026-12-20T10:00:00Z',
      },
      {
        id: 'item-other',
        restaurant_id: 'rest-3',
        order_id: 'ord-other',
        menu_item_id: 'm-9',
        item_name_snapshot: 'Other Customer Item',
        quantity: 1,
        unit_price_snapshot_paise: 10000,
        customization_snapshot: [],
        special_instructions: null,
        total_price_paise: 10000,
        created_at: '2026-12-20T10:00:00Z',
      },
    ];

    const payments: DbPaymentRow[] = [
      {
        id: 'pay-1',
        restaurant_id: 'rest-1',
        order_id: 'ord-r1',
        split_participant_id: null,
        amount_paise: 52500,
        method: 'UPI',
        status: 'SUCCESS',
        idempotency_key: 'SECRET_IDEMPOTENCY',
        razorpay_order_id: 'SECRET_RZP_ORDER',
        razorpay_payment_id: 'SECRET_RZP_PAYMENT',
        razorpay_signature: 'SECRET_RZP_SIGNATURE',
        confirmed_by: 'staff-secret-id',
        confirmed_at: '2026-12-20T10:05:00Z',
        failure_reason: null,
        refunded_amount_paise: 0,
        created_at: '2026-12-20T10:05:00Z',
        updated_at: '2026-12-20T10:05:00Z',
      },
    ];

    const receipts: DbReceiptRow[] = [
      {
        id: 'rcpt-1',
        restaurant_id: 'rest-1',
        order_id: 'ord-r1',
        customer_id: 'cust-1',
        receipt_number: 'RCPT-001',
        document_type: 'PAYMENT_RECEIPT',
        snapshot_data: {} as DbReceiptRow['snapshot_data'],
        storage_path: '/internal/bucket/secret-path.pdf',
        generated_at: '2026-12-20T10:06:00Z',
      },
      {
        id: 'rcpt-other',
        restaurant_id: 'rest-1',
        order_id: 'ord-r1',
        customer_id: 'cust-2',
        receipt_number: 'RCPT-LEAK',
        document_type: 'PAYMENT_RECEIPT',
        snapshot_data: {} as DbReceiptRow['snapshot_data'],
        storage_path: '/internal/other.pdf',
        generated_at: '2026-12-20T10:06:00Z',
      },
    ];

    const feedback: DbFeedbackRow[] = [
      {
        id: 'fb-1',
        restaurant_id: 'rest-2',
        order_id: 'ord-r2',
        customer_id: 'cust-1',
        guest_session_id: null,
        overall_rating: 5,
        food_rating: 5,
        service_rating: 5,
        wait_time_rating: 4,
        review: 'Loved the food!',
        is_complaint: false,
        edit_count: 0,
        created_at: '2026-12-21T12:00:00Z',
        updated_at: '2026-12-21T12:00:00Z',
      },
      {
        id: 'fb-other',
        restaurant_id: 'rest-3',
        order_id: 'ord-other',
        customer_id: 'cust-2',
        guest_session_id: null,
        overall_rating: 1,
        food_rating: 1,
        service_rating: 1,
        wait_time_rating: 1,
        review: 'OTHER_CUSTOMER_FEEDBACK',
        is_complaint: true,
        edit_count: 0,
        created_at: '2026-12-21T12:00:00Z',
        updated_at: '2026-12-21T12:00:00Z',
      },
    ];

    const payload = buildCustomerExportPayload({
      profile: { id: 'cust-1', email: 'c1@example.com', fullName: 'Diner One', phone: '+9199999' },
      orders,
      orderItems,
      payments,
      receipts,
      feedback,
      restaurants: [
        { id: 'rest-1', name: 'Spice Garden', slug: 'spice-garden', currency: 'INR' },
        { id: 'rest-2', name: 'Coastal Kitchen', slug: 'coastal-kitchen', currency: 'INR' },
        { id: 'rest-3', name: 'Secret Bistro', slug: 'secret-bistro', currency: 'INR' },
      ],
    });

    expect(payload.orders.map((o) => o.id)).toEqual(['ord-r1', 'ord-r2']);
    expect(payload.restaurants.map((r) => r.id)).toEqual(['rest-1', 'rest-2']);
    expect(payload.feedback.map((f) => f.id)).toEqual(['fb-1']);
    expect(payload.orders[0].items.map((i) => i.name)).toEqual(['Masala Dosa']);
    expect(payload.orders[0].receipts.map((r) => r.receiptNumber)).toEqual(['RCPT-001']);

    const raw = JSON.stringify(payload);
    expect(raw).not.toContain('SECRET_RZP_SIGNATURE');
    expect(raw).not.toContain('SECRET_RZP_ORDER');
    expect(raw).not.toContain('SECRET_IDEMPOTENCY');
    expect(raw).not.toContain('staff-secret-id');
    expect(raw).not.toContain('/internal/bucket/secret-path.pdf');
    expect(raw).not.toContain('OTHER_CUSTOMER_FEEDBACK');
    expect(raw).not.toContain('Secret Bistro');
    expect(raw).not.toContain('ord-guest');
  });

  it('records pagination truncation metadata for bounded large histories', () => {
    const manyOrders = Array.from({ length: 3 }, (_, i) =>
      order({ id: `ord-${i}`, customer_id: 'cust-1', order_number: i + 1 })
    );
    const payload = buildCustomerExportPayload({
      profile: { id: 'cust-1', email: 'c1@example.com', fullName: 'Diner', phone: null },
      orders: manyOrders,
      orderItems: [],
      payments: [],
      receipts: [],
      feedback: [],
      restaurants: [{ id: 'rest-1', name: 'Spice Garden', slug: 'spice-garden', currency: 'INR' }],
      pageSize: 2,
      maxOrders: 3,
      truncated: true,
    });

    expect(payload.pagination).toEqual({
      pageSize: 2,
      maxOrders: 3,
      exportedOrders: 3,
      truncated: true,
      maxFeedback: 3,
      exportedFeedback: 0,
      feedbackTruncated: false,
    });
  });

  it('detects order and feedback truncation even at exact page boundaries', async () => {
    const ordersDataset = Array.from({ length: 5 }, (_, i) =>
      order({ id: `ord-b-${i}`, customer_id: 'cust-1', order_number: i + 1 })
    );
    const feedbackDataset: DbFeedbackRow[] = Array.from({ length: 5 }, (_, i) => ({
      id: `fb-b-${i}`,
      restaurant_id: 'rest-1',
      order_id: `ord-b-${i}`,
      customer_id: 'cust-1',
      guest_session_id: null,
      overall_rating: 5,
      food_rating: 5,
      service_rating: 5,
      wait_time_rating: 5,
      review: `Review ${i}`,
      is_complaint: false,
      edit_count: 0,
      created_at: `2026-12-2${i % 8}T10:00:00Z`,
      updated_at: `2026-12-2${i % 8}T10:00:00Z`,
    }));

    dbMocks.from.mockImplementation((table: string) => {
      const chain: Record<string, unknown> = {
        select: () => chain,
        eq: () => chain,
        in: () => {
          if (table === 'restaurants') {
            return Promise.resolve({
              data: [{ id: 'rest-1', name: 'Spice Garden', slug: 'spice-garden', currency: 'INR' }],
              error: null,
            });
          }
          return Promise.resolve({ data: [], error: null });
        },
        order: () => chain,
        range: (from: number, to: number) => {
          if (table === 'orders') {
            return Promise.resolve({ data: ordersDataset.slice(from, to + 1), error: null });
          }
          if (table === 'feedback') {
            return Promise.resolve({ data: feedbackDataset.slice(from, to + 1), error: null });
          }
          return Promise.resolve({ data: [], error: null });
        },
      };
      return chain;
    });

    // Exact page boundary: pageSize=2, maxOrders=4, maxFeedback=4, actual=5 rows each.
    const exported = await exportCustomerData(
      {
        id: 'cust-1',
        email: 'c1@example.com',
        fullName: 'Diner One',
        phone: null,
        emailConfirmedAt: null,
      },
      { pageSize: 2, maxOrders: 4, maxFeedback: 4 }
    );

    expect(exported.orders).toHaveLength(4);
    expect(exported.feedback).toHaveLength(4);
    expect(exported.pagination).toEqual({
      pageSize: 2,
      maxOrders: 4,
      exportedOrders: 4,
      truncated: true,
      maxFeedback: 4,
      exportedFeedback: 4,
      feedbackTruncated: true,
    });
  });

  it('includes receipts with customer_id === null belonging to owned orders while excluding other customers', async () => {
    const ownedOrder = order({ id: 'ord-null-rcpt', customer_id: 'cust-1', order_number: 7 });
    const receiptFilters: string[] = [];

    dbMocks.from.mockImplementation((table: string) => {
      const chain: Record<string, unknown> = {
        select: () => chain,
        eq: (col: string) => {
          if (table === 'receipts') receiptFilters.push(`eq:${col}`);
          return chain;
        },
        in: () => {
          if (table === 'receipts') {
            const nullOwnerReceipt: DbReceiptRow = {
              id: 'rcpt-null',
              restaurant_id: 'rest-1',
              order_id: 'ord-null-rcpt',
              customer_id: null,
              receipt_number: 'RCPT-NULL-001',
              document_type: 'PAYMENT_RECEIPT',
              snapshot_data: {} as DbReceiptRow['snapshot_data'],
              storage_path: '/internal/null.pdf',
              generated_at: '2026-12-20T10:06:00Z',
            };
            const otherOwnerReceipt: DbReceiptRow = {
              id: 'rcpt-other-cust',
              restaurant_id: 'rest-1',
              order_id: 'ord-null-rcpt',
              customer_id: 'cust-2',
              receipt_number: 'RCPT-OTHER-002',
              document_type: 'PAYMENT_RECEIPT',
              snapshot_data: {} as DbReceiptRow['snapshot_data'],
              storage_path: '/internal/other.pdf',
              generated_at: '2026-12-20T10:07:00Z',
            };
            return Promise.resolve({ data: [nullOwnerReceipt, otherOwnerReceipt], error: null });
          }
          if (table === 'restaurants') {
            return Promise.resolve({
              data: [{ id: 'rest-1', name: 'Spice Garden', slug: 'spice-garden', currency: 'INR' }],
              error: null,
            });
          }
          return Promise.resolve({ data: [], error: null });
        },
        order: () => chain,
        range: () => {
          if (table === 'orders') return Promise.resolve({ data: [ownedOrder], error: null });
          return Promise.resolve({ data: [], error: null });
        },
      };
      return chain;
    });

    const exported = await exportCustomerData({
      id: 'cust-1',
      email: 'c1@example.com',
      fullName: 'Diner One',
      phone: null,
      emailConfirmedAt: null,
    });

    expect(receiptFilters).toEqual([]);
    expect(exported.orders).toHaveLength(1);
    expect(exported.orders[0].receipts.map((r) => r.receiptNumber)).toEqual(['RCPT-NULL-001']);
  });
});
