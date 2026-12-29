import { createHmac, timingSafeEqual } from 'node:crypto';
import type { BillSplitStatus, TaxConfig } from '@/types/database';

export interface SplitParticipantOrderRef {
  restaurantId: string;
  billSplitId: string;
}

export interface BillSplitOrderRef {
  id: string;
  restaurantId: string;
  orderId: string;
  status: BillSplitStatus;
}

export type SplitParticipantOrderValidation =
  | { ok: true }
  | {
      ok: false;
      reason:
        | 'missing-bill-split'
        | 'restaurant-mismatch'
        | 'order-mismatch'
        | 'cancelled-bill-split';
    };

/**
 * A split participant may only be paid against the order its parent bill
 * split was created for. Checking the participant's restaurant alone is not
 * enough: within one restaurant, a participant from order A's split must not
 * be attachable to a checkout (and payment record) for order B.
 */
export function validateSplitParticipantForOrder(
  participant: SplitParticipantOrderRef,
  billSplit: BillSplitOrderRef | null,
  order: { id: string; restaurantId: string }
): SplitParticipantOrderValidation {
  if (
    !participant.billSplitId?.trim() ||
    !billSplit ||
    !billSplit.id?.trim() ||
    billSplit.id !== participant.billSplitId
  ) {
    return { ok: false, reason: 'missing-bill-split' };
  }
  if (
    !order.restaurantId?.trim() ||
    participant.restaurantId !== order.restaurantId ||
    billSplit.restaurantId !== order.restaurantId
  ) {
    return { ok: false, reason: 'restaurant-mismatch' };
  }
  if (!order.id?.trim() || billSplit.orderId !== order.id) {
    return { ok: false, reason: 'order-mismatch' };
  }
  if (billSplit.status === 'CANCELLED') {
    return { ok: false, reason: 'cancelled-bill-split' };
  }
  return { ok: true };
}

export function verifyRazorpayPaymentSignature(
  razorpayOrderId: string,
  razorpayPaymentId: string,
  providedSignature: string,
  keySecret: string
): boolean {
  if (!razorpayOrderId || !razorpayPaymentId || !providedSignature || !keySecret) return false;
  const body = `${razorpayOrderId}|${razorpayPaymentId}`;
  const expectedHex = createHmac('sha256', keySecret).update(body).digest('hex');
  const providedBuf = Buffer.from(providedSignature.trim().toLowerCase(), 'utf8');
  const expectedBuf = Buffer.from(expectedHex.toLowerCase(), 'utf8');
  if (providedBuf.length !== expectedBuf.length) return false;
  return timingSafeEqual(providedBuf, expectedBuf);
}

export function verifyRazorpayWebhookSignature(
  rawBody: string | Buffer,
  providedSignature: string,
  webhookSecret: string
): boolean {
  if (!providedSignature || !webhookSecret) return false;
  const expectedHex = createHmac('sha256', webhookSecret).update(rawBody).digest('hex');
  const providedBuf = Buffer.from(providedSignature.trim().toLowerCase(), 'utf8');
  const expectedBuf = Buffer.from(expectedHex.toLowerCase(), 'utf8');
  if (providedBuf.length !== expectedBuf.length) return false;
  return timingSafeEqual(providedBuf, expectedBuf);
}

export interface OrderTotalsInput {
  subtotalPaise: number;
  taxAmountPaise: number;
  serviceChargePaise: number;
  discountAmountPaise: number;
  totalAmountPaise: number;
  cgstPaise?: number;
  sgstPaise?: number;
  itemTaxByOrderItemId?: Record<string, { taxAmountPaise: number; cgstPaise: number; sgstPaise: number }>;
}

export interface CalculatedSplitParticipant {
  participantName: string;
  subtotalPaise: number;
  taxPaise: number;
  taxOnlyPaise: number;
  cgstPaise: number;
  sgstPaise: number;
  serviceChargePaise: number;
  discountPaise: number;
  amountDuePaise: number;
  items: Array<{
    orderItemId: string;
    quantityAllocated: number;
    amountPaise: number;
  }>;
}

function distributeInt(total: number, weights: number[]): number[] {
  const n = weights.length;
  if (n === 0) return [];
  const weightSum = weights.reduce((s, w) => s + w, 0);
  if (weightSum <= 0) {
    const base = Math.floor(total / n);
    let rem = total - base * n;
    return weights.map(() => {
      const extra = rem > 0 ? 1 : 0;
      if (rem > 0) rem -= 1;
      return base + extra;
    });
  }

  const rawShares = weights.map((w) => (total * w) / weightSum);
  const floors = rawShares.map((v) => Math.floor(v));
  const rem = total - floors.reduce((s, f) => s + f, 0);
  const order = rawShares
    .map((v, idx) => ({ idx, frac: v - floors[idx] }))
    .sort((a, b) => b.frac - a.frac);

  for (let i = 0; i < rem; i++) {
    floors[order[i % n].idx] += 1;
  }
  return floors;
}

function resolveOrderCgstSgst(totals: OrderTotalsInput): { cgst: number; sgst: number } {
  const cgst = totals.cgstPaise ?? Math.round(totals.taxAmountPaise / 2);
  const sgst = totals.sgstPaise ?? Math.max(0, totals.taxAmountPaise - cgst);
  return { cgst, sgst };
}

export function calculateEqualSplit(
  totals: OrderTotalsInput,
  participantNames: string[]
): CalculatedSplitParticipant[] {
  if (participantNames.length < 2) {
    throw new Error('At least 2 participants are required for an equal split.');
  }
  const weights = participantNames.map(() => 1);
  const totalsDue = distributeInt(totals.totalAmountPaise, weights);
  const subtotals = distributeInt(totals.subtotalPaise, weights);
  const taxOnly = distributeInt(totals.taxAmountPaise, weights);
  const serviceCharges = distributeInt(totals.serviceChargePaise, weights);
  const { cgst, sgst } = resolveOrderCgstSgst(totals);
  const cgsts = distributeInt(cgst, weights);
  const sgsts = distributeInt(sgst, weights);
  const discounts = distributeInt(totals.discountAmountPaise, weights);

  return participantNames.map((name, idx) => ({
    participantName: name,
    subtotalPaise: subtotals[idx],
    taxOnlyPaise: taxOnly[idx],
    cgstPaise: cgsts[idx],
    sgstPaise: sgsts[idx],
    serviceChargePaise: serviceCharges[idx],
    taxPaise: taxOnly[idx] + serviceCharges[idx],
    discountPaise: discounts[idx],
    amountDuePaise: totalsDue[idx],
    items: [],
  }));
}

export function calculateItemBasedSplit(
  totals: OrderTotalsInput,
  orderItems: Array<{ id: string; quantity: number; totalPricePaise: number }>,
  participants: Array<{
    participantName: string;
    items: Array<{ orderItemId: string; quantityAllocated: number }>;
  }>
): CalculatedSplitParticipant[] {
  if (participants.length < 2) {
    throw new Error('At least 2 participants are required for an item-based split.');
  }

  const orderItemMap = new Map(orderItems.map((oi) => [oi.id, oi]));
  const allocatedByOrderItem = new Map<string, number>();

  const participantSubtotals = participants.map((p) => {
    let sub = 0;
    const itemEntries: Array<{ orderItemId: string; quantityAllocated: number; amountPaise: number }> = [];

    for (const alloc of p.items) {
      const target = orderItemMap.get(alloc.orderItemId);
      if (!target) {
        throw new Error('One or more split items do not belong to this order.');
      }
      if (alloc.quantityAllocated <= 0) {
        throw new Error('Allocated quantity must be greater than zero.');
      }
      const prevAlloc = allocatedByOrderItem.get(alloc.orderItemId) ?? 0;
      const nextAlloc = prevAlloc + alloc.quantityAllocated;
      if (nextAlloc > target.quantity + 0.0001) {
        throw new Error(
          `Over-allocation detected: total allocated quantity exceeds ordered quantity (${target.quantity}).`
        );
      }
      allocatedByOrderItem.set(alloc.orderItemId, nextAlloc);

      const lineSharePaise = Math.round(
        (target.totalPricePaise * alloc.quantityAllocated) / target.quantity
      );
      sub += lineSharePaise;
      itemEntries.push({
        orderItemId: alloc.orderItemId,
        quantityAllocated: alloc.quantityAllocated,
        amountPaise: lineSharePaise,
      });
    }

    return { name: p.participantName, sub, itemEntries };
  });

  // Verify full order quantity is accounted for
  for (const oi of orderItems) {
    const totalAlloc = allocatedByOrderItem.get(oi.id) ?? 0;
    if (Math.abs(totalAlloc - oi.quantity) > 0.001) {
      throw new Error(
        `All ordered item quantities must be allocated across participants (item ${oi.id} allocated ${totalAlloc} of ${oi.quantity}).`
      );
    }
  }

  const weights = participantSubtotals.map((p) => p.sub);
  const taxWeights = totals.itemTaxByOrderItemId
    ? participantSubtotals.map((p) =>
        p.itemEntries.reduce((sum, entry) => {
          const itemTax = totals.itemTaxByOrderItemId![entry.orderItemId]?.taxAmountPaise ?? 0;
          const orderedQty = orderItemMap.get(entry.orderItemId)?.quantity ?? 1;
          return sum + Math.round((itemTax * entry.quantityAllocated) / orderedQty);
        }, 0)
      )
    : weights;
  const effectiveTaxWeights = taxWeights.some((w) => w > 0) ? taxWeights : weights;

  const dueShares = distributeInt(totals.totalAmountPaise, weights);
  const taxOnlyShares = distributeInt(totals.taxAmountPaise, effectiveTaxWeights);
  const serviceShares = distributeInt(totals.serviceChargePaise, weights);
  const { cgst, sgst } = resolveOrderCgstSgst(totals);
  const cgstShares = distributeInt(cgst, effectiveTaxWeights);
  const sgstShares = distributeInt(sgst, effectiveTaxWeights);
  const discountShares = distributeInt(totals.discountAmountPaise, weights);
  const subtotalShares = distributeInt(totals.subtotalPaise, weights);

  return participantSubtotals.map((p, idx) => ({
    participantName: p.name,
    subtotalPaise: subtotalShares[idx],
    taxOnlyPaise: taxOnlyShares[idx],
    cgstPaise: cgstShares[idx],
    sgstPaise: sgstShares[idx],
    serviceChargePaise: serviceShares[idx],
    taxPaise: taxOnlyShares[idx] + serviceShares[idx],
    discountPaise: discountShares[idx],
    amountDuePaise: dueShares[idx],
    items: p.itemEntries,
  }));
}

export function calculateCustomSplit(
  totals: OrderTotalsInput,
  participants: Array<{ participantName: string; amountDuePaise: number }>
): CalculatedSplitParticipant[] {
  if (participants.length < 2) {
    throw new Error('At least 2 participants are required for a custom split.');
  }
  const sum = participants.reduce((s, p) => s + p.amountDuePaise, 0);
  if (participants.some((p) => p.amountDuePaise <= 0)) {
    throw new Error('Every participant amount must be greater than zero.');
  }
  if (sum !== totals.totalAmountPaise) {
    throw new Error(
      `Custom split amounts (${sum} paise) must exactly equal the order total (${totals.totalAmountPaise} paise).`
    );
  }

  const weights = participants.map((p) => p.amountDuePaise);
  const subtotals = distributeInt(totals.subtotalPaise, weights);
  const taxOnly = distributeInt(totals.taxAmountPaise, weights);
  const serviceCharges = distributeInt(totals.serviceChargePaise, weights);
  const { cgst, sgst } = resolveOrderCgstSgst(totals);
  const cgsts = distributeInt(cgst, weights);
  const sgsts = distributeInt(sgst, weights);
  const discounts = distributeInt(totals.discountAmountPaise, weights);

  return participants.map((p, idx) => ({
    participantName: p.participantName,
    subtotalPaise: subtotals[idx],
    taxOnlyPaise: taxOnly[idx],
    cgstPaise: cgsts[idx],
    sgstPaise: sgsts[idx],
    serviceChargePaise: serviceCharges[idx],
    taxPaise: taxOnly[idx] + serviceCharges[idx],
    discountPaise: discounts[idx],
    amountDuePaise: p.amountDuePaise,
    items: [],
  }));
}

export interface ProportionalRefundTaxResult {
  refundAmountPaise: number;
  taxPaise: number;
  cgstPaise: number;
  sgstPaise: number;
  serviceChargePaise: number;
  taxableAmountPaise: number;
}

/**
 * Proportionally allocates tax, CGST/SGST, and service charge for partial refunds,
 * full refunds, cancellations, or item voids while clamping cumulative tax to the
 * order's immutable tax amount.
 */
export function allocateProportionalTaxForRefund(input: {
  orderTotalPaise: number;
  orderTaxPaise: number;
  orderCgstPaise?: number;
  orderSgstPaise?: number;
  orderServiceChargePaise?: number;
  refundAmountPaise: number;
  alreadyRefundedPaise?: number;
  alreadyRefundedTaxPaise?: number;
}): ProportionalRefundTaxResult {
  const orderTotal = Math.max(0, Math.round(input.orderTotalPaise));
  const orderTax = Math.max(0, Math.round(input.orderTaxPaise));
  const orderService = Math.max(0, Math.round(input.orderServiceChargePaise ?? 0));
  const alreadyRefunded = Math.max(0, Math.round(input.alreadyRefundedPaise ?? 0));
  const alreadyRefundedTax = Math.min(orderTax, Math.max(0, Math.round(input.alreadyRefundedTaxPaise ?? 0)));
  const remainingRefundable = Math.max(0, orderTotal - alreadyRefunded);
  const refundAmountPaise = Math.min(remainingRefundable, Math.max(0, Math.round(input.refundAmountPaise)));

  if (orderTotal <= 0 || refundAmountPaise <= 0) {
    return {
      refundAmountPaise: 0,
      taxPaise: 0,
      cgstPaise: 0,
      sgstPaise: 0,
      serviceChargePaise: 0,
      taxableAmountPaise: 0,
    };
  }

  const isFullRemainingRefund = refundAmountPaise === remainingRefundable;
  const remainingTax = Math.max(0, orderTax - alreadyRefundedTax);
  const taxPaise = isFullRemainingRefund
    ? remainingTax
    : Math.min(remainingTax, Math.round((orderTax * refundAmountPaise) / orderTotal));

  const orderCgst = input.orderCgstPaise ?? Math.round(orderTax / 2);
  const cgstPaise = orderTax > 0 ? Math.round((taxPaise * orderCgst) / orderTax) : 0;
  const sgstPaise = Math.max(0, taxPaise - cgstPaise);
  const serviceChargePaise = Math.min(
    Math.max(0, refundAmountPaise - taxPaise),
    Math.round((orderService * refundAmountPaise) / orderTotal)
  );
  const taxableAmountPaise = Math.max(0, refundAmountPaise - taxPaise - serviceChargePaise);

  return {
    refundAmountPaise,
    taxPaise,
    cgstPaise,
    sgstPaise,
    serviceChargePaise,
    taxableAmountPaise,
  };
}

/**
 * Computes proportional tax/CGST/SGST/service-charge for cancelled orders or voided items
 * using the order's immutable tax breakdown.
 */
export function allocateOrderVoidTaxBreakdown(input: {
  orderTotalPaise: number;
  orderTaxPaise: number;
  orderCgstPaise?: number;
  orderSgstPaise?: number;
  orderServiceChargePaise?: number;
  voidedAmountPaise: number;
}): ProportionalRefundTaxResult {
  return allocateProportionalTaxForRefund({
    orderTotalPaise: input.orderTotalPaise,
    orderTaxPaise: input.orderTaxPaise,
    orderCgstPaise: input.orderCgstPaise,
    orderSgstPaise: input.orderSgstPaise,
    orderServiceChargePaise: input.orderServiceChargePaise,
    refundAmountPaise: input.voidedAmountPaise,
  });
}

export function resolveReceiptDocumentType(
  taxConfig: Pick<TaxConfig, 'gstin' | 'legalName'>,
  paymentStatus: string
): 'ORDER_CONFIRMATION' | 'PAYMENT_RECEIPT' | 'GST_TAX_INVOICE' {
  if (paymentStatus !== 'SUCCESS') {
    return 'ORDER_CONFIRMATION';
  }
  if (taxConfig.gstin?.trim() && taxConfig.legalName?.trim()) {
    return 'GST_TAX_INVOICE';
  }
  return 'PAYMENT_RECEIPT';
}
