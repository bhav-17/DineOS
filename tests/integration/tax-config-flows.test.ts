import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
  mockRequireRestaurantAccess,
  mockDb,
} = vi.hoisted(() => ({
  mockRequireRestaurantAccess: vi.fn(),
  mockDb: {
    from: vi.fn(),
    rpc: vi.fn(),
    storage: {
      from: vi.fn(() => ({
        upload: vi.fn(async () => ({ error: null })),
      })),
    },
  },
}));

vi.mock('@/lib/auth/session', () => ({
  requireRestaurantAccess: mockRequireRestaurantAccess,
}));

vi.mock('@/lib/db', async () => {
  const actual = await vi.importActual<typeof import('@/lib/db')>('@/lib/db');
  return {
    ...actual,
    requireSupabaseDb: () => mockDb,
  };
});

vi.mock('@/lib/receipts/pdf', () => ({
  generateReceiptPdfBuffer: vi.fn(async () => Buffer.from('pdf')),
}));

import { PATCH as patchTaxConfig } from '@/app/api/admin/tax-config/route';
import { createOrderBillSplit, refundPaymentRecord } from '@/services/payments';
import { ensureReceiptForOrder } from '@/services/receipts';
import { PERMISSIONS } from '@/lib/permissions/rbac';

function makeQueryChain(result: { data?: unknown; error?: unknown }) {
  const chain: Record<string, unknown> = {};
  const resolve = async () => ({ data: result.data ?? null, error: result.error ?? null });
  for (const method of ['select', 'update', 'insert', 'eq', 'order', 'returns']) {
    chain[method] = vi.fn(() => chain);
  }
  chain.maybeSingle = vi.fn(resolve);
  chain.single = vi.fn(resolve);
  chain.then = (onFulfilled: (v: unknown) => unknown, onRejected?: (e: unknown) => unknown) =>
    resolve().then(onFulfilled, onRejected);
  return chain;
}

describe('tax config API, immutable receipts, split bills, and refunds integration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('enforces OWNER/MANAGER + PRICING_MANAGE permissions, restaurant scoping, and audit logging on PATCH /api/admin/tax-config', async () => {
    mockRequireRestaurantAccess.mockResolvedValue({
      userId: 'user-waiter',
      memberId: 'mem-waiter',
      restaurantId: 'rest-1',
      role: 'WAITER',
      permissions: [],
    });

    const forbiddenRes = await patchTaxConfig(
      new Request('http://localhost/api/admin/tax-config', {
        method: 'PATCH',
        body: JSON.stringify({ taxRatePercent: 5 }),
      })
    );
    expect(forbiddenRes.status).toBe(403);

    mockRequireRestaurantAccess.mockResolvedValue({
      userId: 'user-mgr',
      memberId: 'mem-mgr',
      restaurantId: 'rest-1',
      role: 'MANAGER',
      permissions: [PERMISSIONS.PRICING_MANAGE],
    });

    const auditInsertSpy = vi.fn(() => makeQueryChain({ data: null }));
    const updateEqSpy = vi.fn(() =>
      makeQueryChain({
        data: {
          tax_config: {
            taxRatePercent: 12,
            cgstPercent: 6,
            sgstPercent: 6,
            serviceChargePercent: 10,
            pricesIncludeTax: true,
            roundingMode: 'HALF_UP',
          },
        },
      })
    );

    mockDb.from.mockImplementation((table: string) => {
      if (table === 'restaurants') {
        return {
          select: vi.fn(() =>
            makeQueryChain({
              data: { tax_config: { taxRatePercent: 5, serviceChargePercent: 10 } },
            })
          ),
          update: vi.fn(() => ({ eq: updateEqSpy })),
        };
      }
      if (table === 'staff_audit_logs') {
        return { insert: auditInsertSpy };
      }
      return makeQueryChain({ data: null });
    });

    const okRes = await patchTaxConfig(
      new Request('http://localhost/api/admin/tax-config', {
        method: 'PATCH',
        body: JSON.stringify({
          taxRatePercent: 12,
          cgstPercent: 6,
          sgstPercent: 6,
          pricesIncludeTax: true,
          roundingMode: 'HALF_UP',
          taxRules: [],
        }),
      })
    );

    expect(okRes.status).toBe(200);
    expect(updateEqSpy).toHaveBeenCalledWith('id', 'rest-1');
    expect(auditInsertSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        restaurant_id: 'rest-1',
        action: 'RESTAURANT_TAX_CONFIG_UPDATED',
      })
    );
  });

  it('uses immutable order.pricingSnapshot.tax on receipts even after restaurant taxConfig changes', async () => {
    const frozenOrderRow = {
      id: 'ord-1',
      restaurant_id: 'rest-1',
      table_id: null,
      table_session_id: 'sess-1',
      customer_id: null,
      guest_session_id: 'guest-1',
      order_number: 101,
      status: 'COMPLETED',
      subtotal_paise: 10000,
      tax_amount_paise: 500,
      service_charge_paise: 0,
      discount_amount_paise: 0,
      total_amount_paise: 10500,
      payment_status: 'SUCCESS',
      preferred_payment_method: 'CASH',
      special_instructions: null,
      pricing_snapshot: {
        serviceCharge: { ratePercent: 0, appliesAfterDiscount: true, amountPaise: 0 },
        discount: null,
        tax: {
          mode: 'EXCLUSIVE',
          roundingMode: 'HALF_UP',
          taxRatePercent: 5,
          cgstPercent: 2.5,
          sgstPercent: 2.5,
          taxableAmountPaise: 10000,
          cgstPaise: 250,
          sgstPaise: 250,
          taxAmountPaise: 500,
          effectiveAt: '2026-12-01T00:00:00Z',
          items: [
            {
              menuItemId: 'm1',
              categoryId: 'c1',
              name: 'Dosa',
              quantity: 1,
              grossLinePaise: 10000,
              discountSharePaise: 0,
              taxableAmountPaise: 10000,
              taxRatePercent: 5,
              cgstPercent: 2.5,
              sgstPercent: 2.5,
              cgstPaise: 250,
              sgstPaise: 250,
              taxAmountPaise: 500,
              taxCategory: 'STANDARD',
              ruleId: null,
            },
          ],
        },
        rounding: 'NEAREST_PAISE',
      },
      created_at: '2026-12-01T00:00:00Z',
      updated_at: '2026-12-01T00:00:00Z',
    };

    const updatedRestRow = {
      id: 'rest-1',
      slug: 'spice',
      name: 'Spice',
      logo_url: null,
      address: 'Mumbai',
      phone: '9999999999',
      email: null,
      currency: 'INR',
      timezone: 'Asia/Kolkata',
      is_open: true,
      opening_hours: {},
      tax_config: { taxRatePercent: 18, cgstPercent: 9, sgstPercent: 9, serviceChargePercent: 0 },
      payment_config: { allowCash: true, allowOnline: false },
      ordering_preferences: {},
      language_config: { defaultLanguage: 'en', enabledLanguages: ['en'] },
      onboarding_progress: {},
      is_active: true,
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-12-29T00:00:00Z',
    };

    mockDb.from.mockImplementation((table: string) => {
      if (table === 'orders') return makeQueryChain({ data: frozenOrderRow });
      if (table === 'restaurants') return makeQueryChain({ data: updatedRestRow });
      if (table === 'order_items') {
        return makeQueryChain({
          data: [
            {
              id: 'oi-1',
              restaurant_id: 'rest-1',
              order_id: 'ord-1',
              menu_item_id: 'm1',
              item_name_snapshot: 'Dosa',
              quantity: 1,
              unit_price_snapshot_paise: 10000,
              customization_snapshot: [],
              total_price_paise: 10000,
              created_at: '2026-12-01T00:00:00Z',
            },
          ],
        });
      }
      if (table === 'payments') return makeQueryChain({ data: [] });
      if (table === 'receipts') {
        return {
          select: vi.fn(() => makeQueryChain({ data: null })),
          insert: vi.fn((payload: Record<string, unknown>) =>
            makeQueryChain({
              data: {
                id: 'rcp-1',
                ...payload,
              },
            })
          ),
        };
      }
      return makeQueryChain({ data: null });
    });

    const receipt = await ensureReceiptForOrder('ord-1');
    expect(receipt.snapshotData.financials.taxRatePercent).toBe(5);
    expect(receipt.snapshotData.financials.cgstPaise).toBe(250);
    expect(receipt.snapshotData.financials.sgstPaise).toBe(250);
    expect(receipt.snapshotData.items[0].taxPaise).toBe(500);
  });

  it('wires immutable order tax breakdown into createOrderBillSplit and refundPaymentRecord', async () => {
    const orderRow = {
      id: 'ord-2',
      restaurant_id: 'rest-1',
      table_id: 't1',
      table_session_id: 'sess-1',
      customer_id: null,
      guest_session_id: 'guest-1',
      order_number: 102,
      status: 'SERVED',
      subtotal_paise: 15000,
      tax_amount_paise: 1800,
      service_charge_paise: 0,
      discount_amount_paise: 0,
      total_amount_paise: 16800,
      payment_status: 'PENDING',
      preferred_payment_method: 'CASH',
      special_instructions: null,
      pricing_snapshot: {
        tax: {
          mode: 'EXCLUSIVE',
          roundingMode: 'HALF_UP',
          taxRatePercent: 12,
          cgstPercent: 6,
          sgstPercent: 6,
          taxableAmountPaise: 15000,
          cgstPaise: 900,
          sgstPaise: 900,
          taxAmountPaise: 1800,
          effectiveAt: '2026-12-29T00:00:00Z',
          items: [
            { menuItemId: 'm1', name: 'Water', taxAmountPaise: 0, cgstPaise: 0, sgstPaise: 0 },
            { menuItemId: 'm2', name: 'Coffee', taxAmountPaise: 1800, cgstPaise: 900, sgstPaise: 900 },
          ],
        },
      },
      created_at: '2026-12-29T00:00:00Z',
      updated_at: '2026-12-29T00:00:00Z',
    };

    const oi1 = '11111111-1111-4111-8111-111111111111';
    const oi2 = '22222222-2222-4222-8222-222222222222';

    mockDb.from.mockImplementation((table: string) => {
      if (table === 'orders') return makeQueryChain({ data: orderRow });
      if (table === 'order_items') {
        return makeQueryChain({
          data: [
            {
              id: oi1,
              restaurant_id: 'rest-1',
              order_id: 'ord-2',
              menu_item_id: 'm1',
              item_name_snapshot: 'Water',
              quantity: 1,
              unit_price_snapshot_paise: 5000,
              customization_snapshot: [],
              total_price_paise: 5000,
              created_at: '2026-12-29T00:00:00Z',
            },
            {
              id: oi2,
              restaurant_id: 'rest-1',
              order_id: 'ord-2',
              menu_item_id: 'm2',
              item_name_snapshot: 'Coffee',
              quantity: 1,
              unit_price_snapshot_paise: 10000,
              customization_snapshot: [],
              total_price_paise: 10000,
              created_at: '2026-12-29T00:00:00Z',
            },
          ],
        });
      }
      if (table === 'payments') {
        return makeQueryChain({
          data: {
            id: 'pay-1',
            restaurant_id: 'rest-1',
            order_id: 'ord-2',
            split_participant_id: null,
            amount_paise: 16800,
            method: 'CASH',
            status: 'SUCCESS',
            idempotency_key: 'idem-1',
            razorpay_order_id: null,
            razorpay_payment_id: null,
            razorpay_signature: null,
            confirmed_by: null,
            confirmed_at: null,
            failure_reason: null,
            refunded_amount_paise: 0,
            created_at: '2026-12-29T00:00:00Z',
            updated_at: '2026-12-29T00:00:00Z',
          },
        });
      }
      return makeQueryChain({ data: null });
    });

    mockDb.rpc.mockImplementation(async (fn: string, args: Record<string, unknown>) => {
      if (fn === 'rpc_create_bill_split') {
        return {
          data: {
            billSplit: {
              id: 'split-1',
              restaurant_id: 'rest-1',
              order_id: 'ord-2',
              split_type: 'ITEM_BASED',
              total_amount_paise: 16800,
              status: 'OPEN',
              created_by: null,
              settled_at: null,
              created_at: '2026-12-29T00:00:00Z',
              updated_at: '2026-12-29T00:00:00Z',
            },
            participants: (args.p_participants as Array<Record<string, unknown>>).map((p, idx) => ({
              id: `part-${idx}`,
              restaurant_id: 'rest-1',
              bill_split_id: 'split-1',
              participant_name: p.participantName,
              customer_id: null,
              guest_session_id: null,
              subtotal_paise: p.subtotalPaise,
              tax_paise: p.taxPaise,
              discount_paise: p.discountPaise,
              amount_due_paise: p.amountDuePaise,
              amount_paid_paise: 0,
              payment_method: null,
              payment_status: 'PENDING',
              created_at: '2026-12-29T00:00:00Z',
              updated_at: '2026-12-29T00:00:00Z',
            })),
          },
          error: null,
        };
      }
      if (fn === 'rpc_refund_payment') {
        return {
          data: {
            id: 'pay-1',
            restaurant_id: 'rest-1',
            order_id: 'ord-2',
            split_participant_id: null,
            amount_paise: 16800,
            method: 'CASH',
            status: 'PARTIALLY_REFUNDED',
            idempotency_key: 'idem-1',
            razorpay_order_id: null,
            razorpay_payment_id: null,
            razorpay_signature: null,
            confirmed_by: null,
            confirmed_at: null,
            failure_reason: null,
            refunded_amount_paise: 8400,
            created_at: '2026-12-29T00:00:00Z',
            updated_at: '2026-12-29T00:00:00Z',
          },
          error: null,
        };
      }
      return { data: null, error: null };
    });

    const splitResult = await createOrderBillSplit(
      'ord-2',
      {
        splitType: 'ITEM_BASED',
        participants: [
          { participantName: 'Alice', items: [{ orderItemId: oi1, quantityAllocated: 1 }] },
          { participantName: 'Bob', items: [{ orderItemId: oi2, quantityAllocated: 1 }] },
        ],
      },
      { guestSessionId: 'guest-1' }
    );

    expect(splitResult.participants[0].taxOnlyPaise).toBe(0);
    expect(splitResult.participants[1].taxOnlyPaise).toBe(1800);
    expect(splitResult.participants[1].cgstPaise).toBe(900);
    expect(splitResult.participants[1].sgstPaise).toBe(900);

    const refundResult = await refundPaymentRecord(
      {
        userId: 'user-mgr',
        memberId: 'mem-mgr',
        restaurantId: 'rest-1',
        role: 'MANAGER',
        permissions: [PERMISSIONS.PAYMENTS_REFUND],
      },
      'pay-1',
      {
        requestKey: '33333333-3333-4333-8333-333333333333',
        amountPaise: 8400,
        reason: 'Partial item void',
      }
    );

    expect(refundResult.taxBreakdown).toMatchObject({
      refundAmountPaise: 8400,
      taxPaise: 900,
      cgstPaise: 450,
      sgstPaise: 450,
    });
  });
});
