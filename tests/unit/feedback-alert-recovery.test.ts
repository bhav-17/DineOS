import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  createOrTouchAlert: vi.fn(),
  failStatusUpdate: false,
  feedbackRows: new Map<string, Record<string, unknown>>(),
  orderRow: {
    id: '11111111-1111-4111-8111-111111111111',
    restaurant_id: '22222222-2222-4222-8222-222222222222',
    table_id: '33333333-3333-4333-8333-333333333333',
    table_session_id: '44444444-4444-4444-8444-444444444444',
    customer_id: '55555555-5555-4555-8555-555555555555',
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
    inventory_deducted_at: null,
    inventory_restored_at: null,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  },
}));

vi.mock('@/services/alerts', () => ({
  createOrTouchAlert: mocks.createOrTouchAlert,
}));

vi.mock('@/lib/db', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/db')>();
  return {
    ...actual,
    requireSupabaseDb: () => ({
      from: (table: string) => {
        if (table === 'orders') {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: mocks.orderRow, error: null }),
              }),
            }),
          };
        }
        if (table === 'feedback') {
          return {
            select: () => ({
              eq: (_col: string, val: string) => ({
                maybeSingle: async () => ({
                  data: mocks.feedbackRows.get(val) ?? null,
                  error: null,
                }),
              }),
              in: () => ({
                order: () => ({
                  limit: () => ({
                    eq: () => ({
                      returns: async () => ({
                        data: Array.from(
                          new Map(
                            Array.from(mocks.feedbackRows.values())
                              .filter((r) => r.alert_status === 'PENDING' || r.alert_status === 'FAILED')
                              .map((r) => [String(r.id), r])
                          ).values()
                        ),
                        error: null,
                      }),
                    }),
                  }),
                }),
              }),
            }),
            insert: (payload: Record<string, unknown>) => ({
              select: () => ({
                single: async () => {
                  const row: Record<string, unknown> = {
                    id: '66666666-6666-4666-8666-666666666666',
                    edit_count: 0,
                    alert_retry_count: 0,
                    created_at: new Date().toISOString(),
                    updated_at: new Date().toISOString(),
                    ...payload,
                  };
                  mocks.feedbackRows.set(String(row.order_id), row);
                  mocks.feedbackRows.set(String(row.id), row);
                  return { data: row, error: null };
                },
              }),
            }),
            update: (payload: Record<string, unknown>) => ({
              eq: (_col: string, id: string) => ({
                select: () => ({
                  single: async () => {
                    const existing = mocks.feedbackRows.get(id) ?? {};
                    const updated = { ...existing, ...payload };
                    mocks.feedbackRows.set(String(updated.order_id), updated);
                    mocks.feedbackRows.set(String(updated.id), updated);
                    return { data: updated, error: null };
                  },
                  maybeSingle: async () => {
                    if (mocks.failStatusUpdate) {
                      return { data: null, error: { message: 'Status update unavailable' } };
                    }
                    const existing = mocks.feedbackRows.get(id) ?? {};
                    const updated = { ...existing, ...payload };
                    mocks.feedbackRows.set(String(updated.order_id), updated);
                    mocks.feedbackRows.set(String(updated.id), updated);
                    return { data: updated, error: null };
                  },
                }),
              }),
            }),
          };
        }
        throw new Error(`Unexpected table: ${table}`);
      },
    }),
  };
});

import { recoverPendingComplaintAlerts, submitOrUpdateFeedback } from '@/services/feedback';

describe('Complaint Alert Recovery (#139)', () => {
  beforeEach(() => {
    mocks.feedbackRows.clear();
    mocks.createOrTouchAlert.mockReset();
    mocks.failStatusUpdate = false;
  });

  it('preserves feedback when alert creation fails, does not increment edit_count on retry, and recovers alert', async () => {
    mocks.createOrTouchAlert.mockRejectedValueOnce(new Error('DB timeout'));

    const payload = {
      orderId: mocks.orderRow.id,
      overallRating: 1,
      foodRating: 1,
      serviceRating: 2,
      waitTimeRating: 2,
      review: 'Cold food',
      isComplaint: true,
    };
    const identity = {
      tableSessionId: mocks.orderRow.table_session_id,
      customerId: mocks.orderRow.customer_id,
      guestSessionId: null,
    };

    // 1. Initial submission: feedback succeeds, alert fails
    const first = await submitOrUpdateFeedback(payload, identity);
    expect(first.editCount).toBe(0);
    expect(first.alertStatus).toBe('FAILED');
    expect(first.alertRetryCount).toBe(1);

    // 2. Identical retry: edit_count stays 0, alert recovers
    mocks.createOrTouchAlert.mockResolvedValueOnce({ id: 'alert-1' });
    const retry = await submitOrUpdateFeedback(payload, identity);
    expect(retry.editCount).toBe(0);
    expect(retry.alertStatus).toBe('COMPLETED');
    expect(mocks.createOrTouchAlert).toHaveBeenCalledTimes(2);
  });

  it('recovers pending/failed complaint alerts via recoverPendingComplaintAlerts', async () => {
    mocks.createOrTouchAlert.mockRejectedValueOnce(new Error('Transient error'));

    await submitOrUpdateFeedback(
      {
        orderId: mocks.orderRow.id,
        overallRating: 2,
        foodRating: 2,
        serviceRating: 2,
        waitTimeRating: 2,
        review: 'Slow service',
        isComplaint: false,
      },
      {
        tableSessionId: mocks.orderRow.table_session_id,
        customerId: mocks.orderRow.customer_id,
        guestSessionId: null,
      }
    );

    mocks.createOrTouchAlert.mockResolvedValueOnce({ id: 'alert-2' });
    const rec = await recoverPendingComplaintAlerts(mocks.orderRow.restaurant_id);
    expect(rec).toEqual({ processed: 1, recovered: 1, failed: 0 });
  });

  it('does not throw when alert creation fails even if status update is unavailable', async () => {
    mocks.createOrTouchAlert.mockRejectedValueOnce(new Error('Alert DB down'));
    mocks.failStatusUpdate = true;
    const res = await submitOrUpdateFeedback(
      {
        orderId: mocks.orderRow.id,
        overallRating: 1,
        foodRating: 1,
        serviceRating: 1,
        waitTimeRating: 1,
        review: 'Terrible',
        isComplaint: true,
      },
      {
        tableSessionId: mocks.orderRow.table_session_id,
        customerId: mocks.orderRow.customer_id,
        guestSessionId: null,
      }
    );
    expect(res.id).toBeTruthy();
    expect(res.alertStatus).toBe('FAILED');
  });

  it('uses deterministic order-based dedupeKey during recovery to prevent duplicate alerts', async () => {
    mocks.createOrTouchAlert.mockRejectedValueOnce(new Error('Temp error'));
    await submitOrUpdateFeedback(
      {
        orderId: mocks.orderRow.id,
        overallRating: 1,
        foodRating: 1,
        serviceRating: 1,
        waitTimeRating: 1,
        review: 'Burnt',
        isComplaint: true,
      },
      {
        tableSessionId: mocks.orderRow.table_session_id,
        customerId: mocks.orderRow.customer_id,
        guestSessionId: null,
      }
    );

    mocks.createOrTouchAlert.mockResolvedValue({ id: 'alert-deduped' });
    await recoverPendingComplaintAlerts(mocks.orderRow.restaurant_id);
    expect(mocks.createOrTouchAlert).toHaveBeenLastCalledWith(
      expect.objectContaining({
        dedupeKey: `customer_feedback:${mocks.orderRow.id}`,
      })
    );
  });

  it('includes SQL backfill in migration for existing eligible feedback without alerts', () => {
    const sql = fs.readFileSync(
      path.join(process.cwd(), 'supabase/migrations/00029_recoverable_complaint_alerts.sql'),
      'utf8'
    );
    expect(sql).toContain("SET alert_status = 'PENDING'");
    expect(sql).toContain('f.is_complaint = true OR f.overall_rating <= 2');
    expect(sql).toContain('NOT EXISTS');
    expect(sql).toContain('FROM public.alerts a');
  });
});
