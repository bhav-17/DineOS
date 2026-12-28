import { NextResponse } from 'next/server';
import { requireRestaurantAccess } from '@/lib/auth/session';
import { requireSupabaseDb, unwrapList } from '@/lib/db';
import { jsonError } from '@/lib/http/responses';
import { PERMISSIONS } from '@/lib/permissions/rbac';
import { mapOrder, mapOrderItem } from '@/lib/supabase/mappers';
import type {
  DbOrderItemRow,
  DbOrderRow,
  DbReceiptRow,
  DbRestaurantTableRow,
  OrderItemModel,
} from '@/types/database';

export async function GET(request: Request) {
  try {
    const actor = await requireRestaurantAccess(['OWNER', 'MANAGER'], PERMISSIONS.ORDERS_VIEW);
    const url = new URL(request.url);
    const status = url.searchParams.get('status') || 'ALL';
    const paymentStatus = url.searchParams.get('paymentStatus') || 'ALL';
    const search = url.searchParams.get('search')?.trim().toLowerCase() || '';
    const from = url.searchParams.get('from');
    const to = url.searchParams.get('to');
    const page = Math.max(1, Number(url.searchParams.get('page') || 1));
    const pageSize = Math.min(100, Math.max(10, Number(url.searchParams.get('pageSize') || 25)));

    const db = requireSupabaseDb();
    let query = db
      .from('orders')
      .select('*', { count: 'exact' })
      .eq('restaurant_id', actor.restaurantId);

    if (status !== 'ALL') {
      query = query.eq('status', status);
    }
    if (paymentStatus !== 'ALL') {
      query = query.eq('payment_status', paymentStatus);
    }
    if (from) {
      const fromDt = new Date(from);
      if (!Number.isNaN(fromDt.getTime())) query = query.gte('created_at', fromDt.toISOString());
    }
    if (to) {
      const toDt = new Date(to);
      if (!Number.isNaN(toDt.getTime())) {
        toDt.setHours(23, 59, 59, 999);
        query = query.lte('created_at', toDt.toISOString());
      }
    }

    if (search) {
      const tableRows = unwrapList(
        await db
          .from('restaurant_tables')
          .select('id')
          .eq('restaurant_id', actor.restaurantId)
          .ilike('table_number', `%${search}%`)
          .returns<Array<Pick<DbRestaurantTableRow, 'id'>>>(),
        'adminOrdersSearchTables'
      );
      const tableIds = tableRows.map((table) => table.id);
      const searchClauses: string[] = [];

      if (/^\d+$/.test(search)) {
        searchClauses.push(`order_number.eq.${search}`);
      }
      if (tableIds.length > 0) {
        searchClauses.push(`table_id.in.(${tableIds.join(',')})`);
      }

      if (searchClauses.length > 0) {
        query = query.or(searchClauses.join(','));
      } else {
        query = query.eq('id', '00000000-0000-0000-0000-000000000000');
      }
    }

    const fromRow = (page - 1) * pageSize;
    const orderResult = await query
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .range(fromRow, fromRow + pageSize - 1)
      .returns<DbOrderRow[]>();
    const orderRowsRaw = unwrapList(orderResult, 'adminOrdersList');
    const total = orderResult.count ?? 0;
    const orderRows = orderRowsRaw.map(mapOrder);

    const allOrderIds = orderRows.map((o) => o.id);
    const tableIds = Array.from(
      new Set(orderRows.map((o) => o.tableId).filter((id): id is string => Boolean(id)))
    );

    const [tableRows, receiptRows] = await Promise.all([
      tableIds.length > 0
        ? unwrapList(
            await db
              .from('restaurant_tables')
              .select('id, table_number')
              .in('id', tableIds)
              .returns<Array<Pick<DbRestaurantTableRow, 'id' | 'table_number'>>>(),
            'adminOrdersTables'
          )
        : [],
      allOrderIds.length > 0
        ? unwrapList(
            await db
              .from('receipts')
              .select('id, order_id, receipt_number')
              .in('order_id', allOrderIds)
              .returns<Array<Pick<DbReceiptRow, 'id' | 'order_id' | 'receipt_number'>>>(),
            'adminOrdersReceipts'
          )
        : [],
    ]);

    const tableMap = new Map(tableRows.map((t) => [t.id, t.table_number]));
    const receiptMap = new Map(receiptRows.map((r) => [r.order_id, r]));

    const combined = orderRows.map((o) => {
      const rcp = receiptMap.get(o.id);
      return {
        id: o.id,
        orderNumber: o.orderNumber,
        status: o.status,
        subtotalPaise: o.subtotalPaise,
        taxAmountPaise: o.taxAmountPaise,
        serviceChargePaise: o.serviceChargePaise,
        discountAmountPaise: o.discountAmountPaise,
        totalAmountPaise: o.totalAmountPaise,
        paymentStatus: o.paymentStatus,
        preferredPaymentMethod: o.preferredPaymentMethod,
        specialInstructions: o.specialInstructions,
        createdAt: o.createdAt,
        tableNumber: o.tableId ? (tableMap.get(o.tableId) ?? null) : null,
        receiptId: rcp?.id ?? null,
        receiptNumber: rcp?.receipt_number ?? null,
      };
    });

    const paged = combined;

    const pagedIds = paged.map((o) => o.id);
    const itemRows =
      pagedIds.length > 0
        ? unwrapList(
            await db.from('order_items').select('*').in('order_id', pagedIds).returns<DbOrderItemRow[]>(),
            'adminOrdersItems'
          )
        : [];

    const itemsByOrder = new Map<string, OrderItemModel[]>();
    for (const item of itemRows) {
      const mapped = mapOrderItem(item);
      const arr = itemsByOrder.get(mapped.orderId) ?? [];
      arr.push(mapped);
      itemsByOrder.set(mapped.orderId, arr);
    }

    return NextResponse.json({
      orders: paged.map((o) => ({
        ...o,
        items: itemsByOrder.get(o.id) ?? [],
      })),
      total,
      page,
      pageSize,
    });
  } catch (err) {
    return jsonError(err);
  }
}
