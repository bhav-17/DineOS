import { NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth/session';
import { jsonError } from '@/lib/http/responses';
import { getCustomerLoyaltySummary } from '@/services/loyalty';
import { getValidatedDiningContext } from '@/services/tables';

export async function GET(request: Request) {
  try {
    const user = await requireAuth();
    const url = new URL(request.url);
    const queryRestaurantId = url.searchParams.get('restaurantId');
    const page = Number(url.searchParams.get('page') ?? '1');
    const pageSize = Number(url.searchParams.get('pageSize') ?? '20');

    let restaurantId = queryRestaurantId;
    if (!restaurantId) {
      const dining = await getValidatedDiningContext().catch(() => null);
      restaurantId = dining?.restaurant.id ?? null;
    }

    if (!restaurantId) {
      return NextResponse.json(
        { error: 'Active restaurant context is required to view loyalty points.' },
        { status: 400 }
      );
    }

    const summary = await getCustomerLoyaltySummary({
      restaurantId,
      customerId: user.id,
      page: Number.isFinite(page) ? page : 1,
      pageSize: Number.isFinite(pageSize) ? pageSize : 20,
    });

    return NextResponse.json(summary);
  } catch (err) {
    return jsonError(err);
  }
}
