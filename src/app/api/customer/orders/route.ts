import { NextResponse } from 'next/server';
import {
  getAuthenticatedUser,
  getDiningContextCookie,
} from '@/lib/auth/session';
import { DomainError } from '@/lib/errors';
import { getClientIp, jsonError } from '@/lib/http/responses';
import { listCustomerOrders, placeCustomerOrder } from '@/services/orders';
import {
  DEFAULT_CUSTOMER_ORDERS_LIMIT,
  MAX_CUSTOMER_ORDERS_LIMIT,
  ORDER_IDEMPOTENCY_HEADER,
} from '@/services/orders/logic';
import { getValidatedDiningContext } from '@/services/tables';

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const hasCursor = url.searchParams.has('cursor');
    const rawCursor = hasCursor ? url.searchParams.get('cursor') : undefined;
    if (hasCursor && (!rawCursor || !rawCursor.trim())) {
      throw new DomainError('Invalid order history cursor.', 400);
    }

    let limit = DEFAULT_CUSTOMER_ORDERS_LIMIT;
    if (url.searchParams.has('limit')) {
      const rawLimit = url.searchParams.get('limit')?.trim() ?? '';
      if (!/^\d+$/.test(rawLimit)) {
        throw new DomainError(
          `Order history page size must be an integer between 1 and ${MAX_CUSTOMER_ORDERS_LIMIT}.`,
          400
        );
      }
      limit = Number(rawLimit);
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_CUSTOMER_ORDERS_LIMIT) {
        throw new DomainError(
          `Order history page size must be an integer between 1 and ${MAX_CUSTOMER_ORDERS_LIMIT}.`,
          400
        );
      }
    }

    const [user, dining, rawCookie] = await Promise.all([
      getAuthenticatedUser(),
      getValidatedDiningContext().catch(() => null),
      getDiningContextCookie(),
    ]);

    const result = await listCustomerOrders({
      tableSessionId: dining?.session.id ?? null,
      customerId: user?.id ?? null,
      guestSessionId: dining?.guestSessionId ?? rawCookie?.guestSessionId ?? null,
      cursor: rawCursor,
      limit,
    });

    return NextResponse.json({
      orders: result.orders,
      activeSessionId: dining?.session.id ?? null,
      nextCursor: result.nextCursor,
      hasMore: result.hasMore,
    });
  } catch (err) {
    return jsonError(err);
  }
}

export async function POST(request: Request) {
  try {
    const [user, dining] = await Promise.all([
      getAuthenticatedUser(),
      getValidatedDiningContext(),
    ]);

    if (!dining) {
      return NextResponse.json(
        { error: 'Your table session is inactive or expired. Please scan the table QR code again.' },
        { status: 401 }
      );
    }

    const body = await request.json();
    const result = await placeCustomerOrder(
      {
        restaurantId: dining.restaurant.id,
        tableId: dining.table.id,
        tableNumber: dining.table.tableNumber,
        tableSessionId: dining.session.id,
        customerId: user?.id ?? dining.customerId ?? null,
        guestSessionId: user ? null : dining.guestSessionId,
      },
      body,
      getClientIp(request),
      request.headers.get(ORDER_IDEMPOTENCY_HEADER)
    );

    return NextResponse.json(
      {
        order: result.order,
        idempotentReplay: result.idempotentReplay,
        idempotencyKey: result.idempotencyKey,
      },
      { status: result.idempotentReplay ? 200 : 201 }
    );
  } catch (err) {
    return jsonError(err);
  }
}
