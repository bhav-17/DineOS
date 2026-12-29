import 'server-only';
import { randomBytes } from 'node:crypto';
import { requireSupabaseDb, unwrapData, unwrapList, unwrapMaybe } from '@/lib/db';
import { DomainError } from '@/lib/errors';
import { generateReceiptPdfBuffer } from '@/lib/receipts/pdf';
import {
  mapOrder,
  mapOrderItem,
  mapPayment,
  mapReceipt,
  mapRestaurant,
} from '@/lib/supabase/mappers';
import { resolveReceiptDocumentType } from '@/services/payments/logic';
import type { PricingRuleSnapshot } from '@/services/orders/pricing-rules';
import type {
  DbOrderItemRow,
  DbOrderRow,
  DbPaymentRow,
  DbProfileRow,
  DbReceiptRow,
  DbRestaurantRow,
  DbRestaurantTableRow,
  ReceiptSnapshotData,
} from '@/types/database';

export interface ReceiptRequester {
  staffRestaurantId?: string | null;
  customerId?: string | null;
  guestSessionId?: string | null;
  tableSessionId?: string | null;
}

export async function ensureReceiptForOrder(orderId: string) {
  const db = requireSupabaseDb();

  const orderRowRaw = unwrapMaybe(
    await db.from('orders').select('*').eq('id', orderId).maybeSingle<DbOrderRow>(),
    'receiptFindOrder'
  );

  if (!orderRowRaw) {
    throw new DomainError('Order not found for receipt generation.', 404);
  }
  const order = mapOrder(orderRowRaw);

  const [restRowRaw, tableRow, profileRow, itemRows, paymentRows, existingReceiptRow] =
    await Promise.all([
      unwrapMaybe(
        await db.from('restaurants').select('*').eq('id', order.restaurantId).maybeSingle<DbRestaurantRow>(),
        'receiptFindRestaurant'
      ),
      order.tableId
        ? unwrapMaybe(
            await db
              .from('restaurant_tables')
              .select('id, table_number')
              .eq('id', order.tableId)
              .maybeSingle<Pick<DbRestaurantTableRow, 'id' | 'table_number'>>(),
            'receiptFindTable'
          )
        : null,
      order.customerId
        ? unwrapMaybe(
            await db
              .from('profiles')
              .select('id, full_name, phone')
              .eq('id', order.customerId)
              .maybeSingle<Pick<DbProfileRow, 'id' | 'full_name' | 'phone'>>(),
            'receiptFindCustomer'
          )
        : null,
      unwrapList(
        await db.from('order_items').select('*').eq('order_id', order.id).returns<DbOrderItemRow[]>(),
        'receiptOrderItems'
      ),
      unwrapList(
        await db.from('payments').select('*').eq('order_id', order.id).returns<DbPaymentRow[]>(),
        'receiptOrderPayments'
      ),
      unwrapMaybe(
        await db.from('receipts').select('*').eq('order_id', order.id).maybeSingle<DbReceiptRow>(),
        'receiptFindExisting'
      ),
    ]);

  if (!restRowRaw) {
    throw new DomainError('Restaurant not found for receipt generation.', 404);
  }

  const restaurant = mapRestaurant(restRowRaw);
  const items = itemRows.map(mapOrderItem);
  const payments = paymentRows.map(mapPayment);
  const existing = existingReceiptRow ? mapReceipt(existingReceiptRow) : null;

  const paidPaise = payments
    .filter((p) => p.status === 'SUCCESS')
    .reduce((sum, p) => sum + p.amountPaise, 0);

  const settledMethod =
    payments.find((p) => p.status === 'SUCCESS')?.method ||
    order.preferredPaymentMethod ||
    'CASH';

  const taxConfig = restaurant.taxConfig;
  const frozenSnapshot = order.pricingSnapshot as Partial<PricingRuleSnapshot> | null | undefined;
  const frozenTax = frozenSnapshot?.tax;
  const frozenService = frozenSnapshot?.serviceCharge;
  const frozenItemsByMenuId = new Map(
    (frozenTax?.items ?? []).map((entry) => [entry.menuItemId ?? entry.name, entry])
  );
  const documentType = resolveReceiptDocumentType(taxConfig, order.paymentStatus);

  const effectiveTaxRate = frozenTax?.taxRatePercent ?? taxConfig.taxRatePercent;
  const effectiveCgstPercent = frozenTax?.cgstPercent ?? taxConfig.cgstPercent;
  const effectiveSgstPercent = frozenTax?.sgstPercent ?? taxConfig.sgstPercent;
  const effectiveServicePercent = frozenService?.ratePercent ?? taxConfig.serviceChargePercent;
  const effectivePricesIncludeTax =
    frozenTax != null ? frozenTax.mode === 'INCLUSIVE' : Boolean(taxConfig.pricesIncludeTax);

  const snapshot: ReceiptSnapshotData = {
    restaurant: {
      name: restaurant.name,
      legalName: taxConfig.legalName ?? null,
      gstin: taxConfig.gstin ?? null,
      address: restaurant.address,
      phone: restaurant.phone,
      email: restaurant.email ?? null,
      currency: restaurant.currency,
    },
    order: {
      id: order.id,
      orderNumber: order.orderNumber,
      tableNumber: tableRow?.table_number ?? null,
      createdAt: order.createdAt,
    },
    customer: {
      fullName: profileRow?.full_name ?? null,
      phone: profileRow?.phone ?? null,
    },
    items: items.map((it) => {
      const taxLine =
        (it.menuItemId ? frozenItemsByMenuId.get(it.menuItemId) : undefined) ??
        frozenItemsByMenuId.get(it.itemNameSnapshot);
      return {
        name: it.itemNameSnapshot,
        quantity: it.quantity,
        unitPricePaise: it.unitPriceSnapshotPaise,
        totalPricePaise: it.totalPricePaise,
        customizations:
          it.customizationSnapshot.length > 0
            ? it.customizationSnapshot.map((c) => `${c.groupName}: ${c.name}`).join(', ')
            : undefined,
        ...(taxLine
          ? {
              taxableAmountPaise: taxLine.taxableAmountPaise,
              taxRatePercent: taxLine.taxRatePercent,
              cgstPaise: taxLine.cgstPaise,
              sgstPaise: taxLine.sgstPaise,
              taxPaise: taxLine.taxAmountPaise,
              taxCategory: taxLine.taxCategory,
            }
          : {}),
      };
    }),
    financials: {
      subtotalPaise: order.subtotalPaise,
      taxPaise: frozenTax?.taxAmountPaise ?? order.taxAmountPaise,
      taxRatePercent: effectiveTaxRate,
      cgstPercent: effectiveCgstPercent,
      sgstPercent: effectiveSgstPercent,
      cgstPaise: frozenTax?.cgstPaise,
      sgstPaise: frozenTax?.sgstPaise,
      taxableAmountPaise: frozenTax?.taxableAmountPaise,
      pricesIncludeTax: effectivePricesIncludeTax,
      roundingMode: frozenTax?.roundingMode ?? taxConfig.roundingMode,
      serviceChargePaise: order.serviceChargePaise,
      serviceChargePercent: effectiveServicePercent,
      discountPaise: order.discountAmountPaise,
      totalPaise: order.totalAmountPaise,
      paidPaise,
      paymentMethod: settledMethod,
      paymentStatus: order.paymentStatus,
    },
  };

  const receiptNumber =
    existing?.receiptNumber ||
    `RCP-${order.orderNumber}-${randomBytes(2).toString('hex').toUpperCase()}`;
  const generatedAtIso = existing?.generatedAt ?? new Date().toISOString();

  let storagePath: string | null = existing?.storagePath ?? null;
  try {
    const pdfBuffer = await generateReceiptPdfBuffer({
      receiptNumber,
      documentType,
      generatedAtIso,
      snapshot,
    });
    const candidatePath = `${restaurant.id}/${receiptNumber}.pdf`;
    const { error } = await db.storage.from('receipts').upload(candidatePath, pdfBuffer, {
      contentType: 'application/pdf',
      upsert: true,
    });
    if (!error) {
      storagePath = candidatePath;
    }
  } catch (err) {
    console.error('[DineOS Storage Upload Warning]', err);
  }

  if (existing) {
    const updated = unwrapData<DbReceiptRow>(
      await db
        .from('receipts')
        .update({
          document_type: documentType,
          snapshot_data: snapshot,
          storage_path: storagePath,
        })
        .eq('id', existing.id)
        .select('*')
        .single<DbReceiptRow>(),
      'updateReceipt'
    );
    return mapReceipt(updated);
  }

  const created = unwrapData<DbReceiptRow>(
    await db
      .from('receipts')
      .insert({
        restaurant_id: restaurant.id,
        order_id: order.id,
        customer_id: order.customerId,
        receipt_number: receiptNumber,
        document_type: documentType,
        snapshot_data: snapshot,
        storage_path: storagePath,
        generated_at: generatedAtIso,
      })
      .select('*')
      .single<DbReceiptRow>(),
    'insertReceipt'
  );

  return mapReceipt(created);
}

export async function listReceiptsForAdmin(
  restaurantId: string,
  filters?: { search?: string; from?: string; to?: string }
) {
  const db = requireSupabaseDb();
  let query = db.from('receipts').select('*').eq('restaurant_id', restaurantId);

  if (filters?.from) {
    const fromDt = new Date(filters.from);
    if (!Number.isNaN(fromDt.getTime())) {
      query = query.gte('generated_at', fromDt.toISOString());
    }
  }
  if (filters?.to) {
    const toDt = new Date(filters.to);
    if (!Number.isNaN(toDt.getTime())) {
      toDt.setHours(23, 59, 59, 999);
      query = query.lte('generated_at', toDt.toISOString());
    }
  }

  const rows = unwrapList(
    await query.order('generated_at', { ascending: false }).limit(100).returns<DbReceiptRow[]>(),
    'listReceiptsForAdmin'
  ).map(mapReceipt);

  const q = filters?.search?.trim().toLowerCase();
  if (!q) return rows;

  return rows.filter(
    (r) =>
      r.receiptNumber.toLowerCase().includes(q) ||
      String(r.snapshotData.order.orderNumber).includes(q) ||
      (r.snapshotData.order.tableNumber || '').toLowerCase().includes(q)
  );
}

export async function listReceiptsForCustomer(
  requester: Omit<ReceiptRequester, 'staffRestaurantId'>,
  filters?: { search?: string; from?: string; to?: string }
) {
  const db = requireSupabaseDb();

  const candidateOrderIds = new Set<string>();
  const lookups: Promise<void>[] = [];

  if (requester.tableSessionId) {
    lookups.push(
      Promise.resolve(
        db
          .from('orders')
          .select('id')
          .eq('table_session_id', requester.tableSessionId)
          .returns<Array<{ id: string }>>()
      ).then((res) => {
        unwrapList(res, 'custReceiptsBySession').forEach((o) => candidateOrderIds.add(o.id));
      })
    );
  }
  if (requester.customerId) {
    lookups.push(
      Promise.resolve(
        db
          .from('orders')
          .select('id')
          .eq('customer_id', requester.customerId)
          .returns<Array<{ id: string }>>()
      ).then((res) => {
        unwrapList(res, 'custReceiptsByCustomer').forEach((o) => candidateOrderIds.add(o.id));
      })
    );
  }
  if (requester.guestSessionId) {
    lookups.push(
      Promise.resolve(
        db
          .from('orders')
          .select('id')
          .eq('guest_session_id', requester.guestSessionId)
          .returns<Array<{ id: string }>>()
      ).then((res) => {
        unwrapList(res, 'custReceiptsByGuest').forEach((o) => candidateOrderIds.add(o.id));
      })
    );
  }

  await Promise.all(lookups);
  if (candidateOrderIds.size === 0) return [];

  let query = db.from('receipts').select('*').in('order_id', Array.from(candidateOrderIds));
  if (filters?.from) {
    const fromDt = new Date(filters.from);
    if (!Number.isNaN(fromDt.getTime())) query = query.gte('generated_at', fromDt.toISOString());
  }
  if (filters?.to) {
    const toDt = new Date(filters.to);
    if (!Number.isNaN(toDt.getTime())) {
      toDt.setHours(23, 59, 59, 999);
      query = query.lte('generated_at', toDt.toISOString());
    }
  }

  const rows = unwrapList(
    await query.order('generated_at', { ascending: false }).limit(60).returns<DbReceiptRow[]>(),
    'listReceiptsForCustomer'
  ).map(mapReceipt);

  const q = filters?.search?.trim().toLowerCase();
  if (!q) return rows;

  return rows.filter(
    (r) =>
      r.receiptNumber.toLowerCase().includes(q) ||
      String(r.snapshotData.order.orderNumber).includes(q) ||
      r.snapshotData.restaurant.name.toLowerCase().includes(q)
  );
}

export async function getAuthorizedReceipt(
  receiptId: string,
  requester: ReceiptRequester
) {
  const db = requireSupabaseDb();

  const receiptRow = unwrapMaybe(
    await db.from('receipts').select('*').eq('id', receiptId).maybeSingle<DbReceiptRow>(),
    'getAuthorizedReceipt'
  );

  if (!receiptRow) {
    throw new DomainError('Receipt not found.', 404);
  }
  const receipt = mapReceipt(receiptRow);

  const orderRow = unwrapMaybe(
    await db
      .from('orders')
      .select('table_session_id, customer_id, guest_session_id')
      .eq('id', receipt.orderId)
      .maybeSingle<Pick<DbOrderRow, 'table_session_id' | 'customer_id' | 'guest_session_id'>>(),
    'getAuthorizedReceiptOrder'
  );

  const isStaff =
    Boolean(requester.staffRestaurantId && receipt.restaurantId === requester.staffRestaurantId);
  const isCustomer =
    Boolean(requester.tableSessionId && orderRow?.table_session_id === requester.tableSessionId) ||
    Boolean(requester.customerId && orderRow?.customer_id === requester.customerId) ||
    Boolean(requester.guestSessionId && orderRow?.guest_session_id === requester.guestSessionId);

  if (!isStaff && !isCustomer) {
    throw new DomainError('You do not have permission to view this receipt.', 403);
  }

  let signedPdfUrl: string | null = null;
  if (receipt.storagePath) {
    const { data } = await db.storage
      .from('receipts')
      .createSignedUrl(receipt.storagePath, 300);
    signedPdfUrl = data?.signedUrl ?? null;
  }

  return {
    receipt,
    signedPdfUrl,
  };
}

export async function getReceiptPdfBufferForRequester(
  receiptId: string,
  requester: ReceiptRequester
) {
  const { receipt } = await getAuthorizedReceipt(receiptId, requester);
  const pdf = await generateReceiptPdfBuffer({
    receiptNumber: receipt.receiptNumber,
    documentType: receipt.documentType,
    generatedAtIso: receipt.generatedAt,
    snapshot: receipt.snapshotData,
  });

  return {
    receipt,
    pdf,
  };
}
