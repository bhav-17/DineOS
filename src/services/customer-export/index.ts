import { requireSupabaseDb, unwrapList } from '@/lib/db';
import type { AuthenticatedUser } from '@/lib/auth/session';
import type {
  DbFeedbackRow,
  DbOrderItemRow,
  DbOrderRow,
  DbPaymentRow,
  DbReceiptRow,
  DbRestaurantRow,
} from '@/types/database';

export const CUSTOMER_EXPORT_FORMAT = 'dineos-customer-data-export';
export const CUSTOMER_EXPORT_VERSION = 1;
export const DEFAULT_EXPORT_PAGE_SIZE = 100;
export const MAX_EXPORT_ORDERS = 5000;

export interface ExportRestaurant {
  id: string;
  name: string;
  slug: string;
  currency: string;
}

export interface ExportOrderItem {
  id: string;
  menuItemId: string | null;
  name: string;
  quantity: number;
  unitPricePaise: number;
  totalPricePaise: number;
  specialInstructions: string | null;
  customizations: DbOrderItemRow['customization_snapshot'];
}

export interface ExportPaymentSummary {
  id: string;
  amountPaise: number;
  method: DbPaymentRow['method'];
  status: DbPaymentRow['status'];
  createdAt: string;
}

export interface ExportReceiptMetadata {
  id: string;
  receiptNumber: string;
  documentType: DbReceiptRow['document_type'];
  generatedAt: string;
}

export interface ExportOrder {
  id: string;
  restaurantId: string;
  restaurantName: string | null;
  orderNumber: number;
  status: DbOrderRow['status'];
  paymentStatus: DbOrderRow['payment_status'];
  subtotalPaise: number;
  taxAmountPaise: number;
  serviceChargePaise: number;
  discountAmountPaise: number;
  totalAmountPaise: number;
  specialInstructions: string | null;
  createdAt: string;
  items: ExportOrderItem[];
  payments: ExportPaymentSummary[];
  receipts: ExportReceiptMetadata[];
}

export interface ExportFeedback {
  id: string;
  restaurantId: string;
  orderId: string;
  overallRating: number;
  foodRating: number;
  serviceRating: number;
  waitTimeRating: number;
  review: string | null;
  isComplaint: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CustomerDataExportPayload {
  format: typeof CUSTOMER_EXPORT_FORMAT;
  version: typeof CUSTOMER_EXPORT_VERSION;
  generatedAt: string;
  pagination: {
    pageSize: number;
    maxOrders: number;
    exportedOrders: number;
    truncated: boolean;
    maxFeedback: number;
    exportedFeedback: number;
    feedbackTruncated: boolean;
  };
  profile: {
    id: string;
    email: string | null;
    fullName: string | null;
    phone: string | null;
  };
  restaurants: ExportRestaurant[];
  orders: ExportOrder[];
  feedback: ExportFeedback[];
}

export interface BuildCustomerExportInput {
  profile: Pick<AuthenticatedUser, 'id' | 'email' | 'fullName' | 'phone'>;
  orders: DbOrderRow[];
  orderItems: DbOrderItemRow[];
  payments: DbPaymentRow[];
  receipts: DbReceiptRow[];
  feedback: DbFeedbackRow[];
  restaurants: Pick<DbRestaurantRow, 'id' | 'name' | 'slug' | 'currency'>[];
  pageSize?: number;
  maxOrders?: number;
  truncated?: boolean;
  maxFeedback?: number;
  feedbackTruncated?: boolean;
  generatedAt?: string;
}

/**
 * Pure serializer enforcing strict per-customer ownership boundaries and stripping
 * internal/staff/payment-provider fields. Never infers guest-session ownership from
 * display name, email, or phone number similarity.
 */
export function buildCustomerExportPayload(
  input: BuildCustomerExportInput
): CustomerDataExportPayload {
  const ownerId = input.profile.id;
  const restaurantMap = new Map<string, ExportRestaurant>();
  for (const r of input.restaurants) {
    restaurantMap.set(r.id, {
      id: r.id,
      name: r.name,
      slug: r.slug,
      currency: r.currency,
    });
  }

  // Only include orders strictly owned by this authenticated customer.
  // Unlinked guest orders (customer_id === null) and other customers' orders are excluded.
  const ownedOrders = input.orders.filter((order) => order.customer_id === ownerId);
  const ownedOrderIds = new Set(ownedOrders.map((o) => o.id));
  const usedRestaurantIds = new Set<string>();

  const itemsByOrder = new Map<string, ExportOrderItem[]>();
  for (const item of input.orderItems) {
    if (!ownedOrderIds.has(item.order_id)) continue;
    const list = itemsByOrder.get(item.order_id) ?? [];
    list.push({
      id: item.id,
      menuItemId: item.menu_item_id,
      name: item.item_name_snapshot,
      quantity: item.quantity,
      unitPricePaise: item.unit_price_snapshot_paise,
      totalPricePaise: item.total_price_paise,
      specialInstructions: item.special_instructions,
      customizations: item.customization_snapshot,
    });
    itemsByOrder.set(item.order_id, list);
  }

  const paymentsByOrder = new Map<string, ExportPaymentSummary[]>();
  for (const payment of input.payments) {
    if (!ownedOrderIds.has(payment.order_id)) continue;
    const list = paymentsByOrder.get(payment.order_id) ?? [];
    // Deliberately exclude razorpay_signature, razorpay_order_id, idempotency_key, confirmed_by.
    list.push({
      id: payment.id,
      amountPaise: payment.amount_paise,
      method: payment.method,
      status: payment.status,
      createdAt: payment.created_at,
    });
    paymentsByOrder.set(payment.order_id, list);
  }

  const receiptsByOrder = new Map<string, ExportReceiptMetadata[]>();
  for (const receipt of input.receipts) {
    if (!ownedOrderIds.has(receipt.order_id)) continue;
    if (receipt.customer_id !== null && receipt.customer_id !== ownerId) continue;
    const list = receiptsByOrder.get(receipt.order_id) ?? [];
    // Exclude internal storage_path and duplicated snapshot blobs.
    list.push({
      id: receipt.id,
      receiptNumber: receipt.receipt_number,
      documentType: receipt.document_type,
      generatedAt: receipt.generated_at,
    });
    receiptsByOrder.set(receipt.order_id, list);
  }

  const exportedOrders: ExportOrder[] = ownedOrders.map((order) => {
    usedRestaurantIds.add(order.restaurant_id);
    const restaurant = restaurantMap.get(order.restaurant_id);
    return {
      id: order.id,
      restaurantId: order.restaurant_id,
      restaurantName: restaurant?.name ?? null,
      orderNumber: order.order_number,
      status: order.status,
      paymentStatus: order.payment_status,
      subtotalPaise: order.subtotal_paise,
      taxAmountPaise: order.tax_amount_paise,
      serviceChargePaise: order.service_charge_paise,
      discountAmountPaise: order.discount_amount_paise,
      totalAmountPaise: order.total_amount_paise,
      specialInstructions: order.special_instructions,
      createdAt: order.created_at,
      items: itemsByOrder.get(order.id) ?? [],
      payments: paymentsByOrder.get(order.id) ?? [],
      receipts: receiptsByOrder.get(order.id) ?? [],
    };
  });

  const exportedFeedback: ExportFeedback[] = input.feedback
    .filter((entry) => entry.customer_id === ownerId)
    .map((entry) => {
      usedRestaurantIds.add(entry.restaurant_id);
      return {
        id: entry.id,
        restaurantId: entry.restaurant_id,
        orderId: entry.order_id,
        overallRating: entry.overall_rating,
        foodRating: entry.food_rating,
        serviceRating: entry.service_rating,
        waitTimeRating: entry.wait_time_rating,
        review: entry.review,
        isComplaint: entry.is_complaint,
        createdAt: entry.created_at,
        updatedAt: entry.updated_at,
      };
    });

  const restaurants = Array.from(usedRestaurantIds)
    .map((id) => restaurantMap.get(id))
    .filter((r): r is ExportRestaurant => Boolean(r));

  return {
    format: CUSTOMER_EXPORT_FORMAT,
    version: CUSTOMER_EXPORT_VERSION,
    generatedAt: input.generatedAt ?? new Date().toISOString(),
    pagination: {
      pageSize: input.pageSize ?? DEFAULT_EXPORT_PAGE_SIZE,
      maxOrders: input.maxOrders ?? MAX_EXPORT_ORDERS,
      exportedOrders: exportedOrders.length,
      truncated: Boolean(input.truncated),
      maxFeedback: input.maxFeedback ?? input.maxOrders ?? MAX_EXPORT_ORDERS,
      exportedFeedback: exportedFeedback.length,
      feedbackTruncated: Boolean(input.feedbackTruncated),
    },
    profile: {
      id: input.profile.id,
      email: input.profile.email,
      fullName: input.profile.fullName,
      phone: input.profile.phone,
    },
    restaurants,
    orders: exportedOrders,
    feedback: exportedFeedback,
  };
}

export interface ExportCustomerDataOptions {
  pageSize?: number;
  maxOrders?: number;
  maxFeedback?: number;
}

async function fetchBoundedCustomerRows<T>(params: {
  fetchPage: (from: number, to: number) => Promise<T[]>;
  pageSize: number;
  maxRows: number;
}): Promise<{ rows: T[]; truncated: boolean }> {
  const rows: T[] = [];
  let truncated = false;
  let offset = 0;

  while (rows.length < params.maxRows) {
    const remaining = params.maxRows - rows.length;
    const fetchSize = Math.min(params.pageSize, remaining + 1);
    const page = await params.fetchPage(offset, offset + fetchSize - 1);

    if (page.length === 0) break;

    if (page.length > remaining) {
      rows.push(...page.slice(0, remaining));
      truncated = true;
      break;
    }

    rows.push(...page);
    offset += page.length;
    if (page.length < fetchSize) break;
  }

  // Exact page-boundary guard: when rows hits maxRows cleanly on a page boundary,
  // probe one additional record so pagination.truncated is never falsely false.
  if (!truncated && rows.length === params.maxRows) {
    const extra = await params.fetchPage(offset, offset);
    if (extra.length > 0) truncated = true;
  }

  return { rows, truncated };
}

export async function exportCustomerData(
  user: AuthenticatedUser,
  options: ExportCustomerDataOptions = {}
): Promise<CustomerDataExportPayload> {
  const db = requireSupabaseDb();
  const pageSize = Math.max(1, Math.min(options.pageSize ?? DEFAULT_EXPORT_PAGE_SIZE, 200));
  const maxOrders = Math.max(1, Math.min(options.maxOrders ?? MAX_EXPORT_ORDERS, MAX_EXPORT_ORDERS));
  const maxFeedback = Math.max(
    1,
    Math.min(options.maxFeedback ?? maxOrders, MAX_EXPORT_ORDERS)
  );

  const { rows: orders, truncated } = await fetchBoundedCustomerRows<DbOrderRow>({
    pageSize,
    maxRows: maxOrders,
    fetchPage: async (from, to) =>
      unwrapList(
        await db
          .from('orders')
          .select(
            'id,restaurant_id,table_id,table_session_id,customer_id,guest_session_id,order_number,status,subtotal_paise,tax_amount_paise,service_charge_paise,discount_amount_paise,total_amount_paise,payment_status,preferred_payment_method,special_instructions,created_at,updated_at'
          )
          .eq('customer_id', user.id)
          .order('created_at', { ascending: false })
          .range(from, to),
        'exportCustomerOrders'
      ) as DbOrderRow[],
  });

  const orderItems: DbOrderItemRow[] = [];
  const payments: DbPaymentRow[] = [];
  const receipts: DbReceiptRow[] = [];

  // Batch child lookups by chunked order IDs to keep query URLs bounded.
  for (let i = 0; i < orders.length; i += pageSize) {
    const batchIds = orders.slice(i, i + pageSize).map((o) => o.id);
    if (batchIds.length === 0) continue;

    const [itemRows, paymentRows, receiptRows] = await Promise.all([
      db
        .from('order_items')
        .select(
          'id,restaurant_id,order_id,menu_item_id,item_name_snapshot,quantity,unit_price_snapshot_paise,customization_snapshot,special_instructions,total_price_paise,created_at'
        )
        .in('order_id', batchIds),
      db
        .from('payments')
        .select('id,restaurant_id,order_id,amount_paise,method,status,created_at')
        .in('order_id', batchIds),
      // batchIds are strictly scoped to orders owned by user.id; omitting a
      // customer_id eq filter lets receipts with customer_id === null through
      // so buildCustomerExportPayload can apply the null-or-owner check.
      db
        .from('receipts')
        .select('id,restaurant_id,order_id,customer_id,receipt_number,document_type,generated_at')
        .in('order_id', batchIds),
    ]);

    orderItems.push(...(unwrapList(itemRows, 'exportCustomerOrderItems') as DbOrderItemRow[]));
    payments.push(...(unwrapList(paymentRows, 'exportCustomerPayments') as DbPaymentRow[]));
    receipts.push(...(unwrapList(receiptRows, 'exportCustomerReceipts') as DbReceiptRow[]));
  }

  const { rows: feedback, truncated: feedbackTruncated } =
    await fetchBoundedCustomerRows<DbFeedbackRow>({
      pageSize,
      maxRows: maxFeedback,
      fetchPage: async (from, to) =>
        unwrapList(
          await db
            .from('feedback')
            .select(
              'id,restaurant_id,order_id,customer_id,guest_session_id,overall_rating,food_rating,service_rating,wait_time_rating,review,is_complaint,edit_count,created_at,updated_at'
            )
            .eq('customer_id', user.id)
            .order('created_at', { ascending: false })
            .range(from, to),
          'exportCustomerFeedback'
        ) as DbFeedbackRow[],
    });

  const restaurantIds = Array.from(
    new Set([...orders.map((o) => o.restaurant_id), ...feedback.map((f) => f.restaurant_id)])
  );

  const restaurants: Pick<DbRestaurantRow, 'id' | 'name' | 'slug' | 'currency'>[] = [];
  for (let i = 0; i < restaurantIds.length; i += pageSize) {
    const batch = restaurantIds.slice(i, i + pageSize);
    const rows = unwrapList(
      await db.from('restaurants').select('id,name,slug,currency').in('id', batch),
      'exportCustomerRestaurants'
    ) as Pick<DbRestaurantRow, 'id' | 'name' | 'slug' | 'currency'>[];
    restaurants.push(...rows);
  }

  return buildCustomerExportPayload({
    profile: user,
    orders,
    orderItems,
    payments,
    receipts,
    feedback,
    restaurants,
    pageSize,
    maxOrders,
    truncated,
    maxFeedback,
    feedbackTruncated,
  });
}
