import { NextResponse } from 'next/server';
import { requireRestaurantAccess } from '@/lib/auth/session';
import { jsonError } from '@/lib/http/responses';
import { PERMISSIONS } from '@/lib/permissions/rbac';
import { DomainError } from '@/lib/errors';
import { listNoShowHistory } from '@/services/reservations';
import { noShowHistorySchema } from '@/services/reservations/logic';

export async function GET(request: Request) {
  try {
    const actor = await requireRestaurantAccess(['OWNER', 'MANAGER', 'WAITER'], PERMISSIONS.ORDERS_WAITER_UPDATE);
    const params = new URL(request.url).searchParams;
    const parsed = noShowHistorySchema.safeParse({
      page: params.get('page') || undefined, pageSize: params.get('pageSize') || undefined,
    });
    if (!parsed.success) throw new DomainError('Invalid no-show history filters.', 400);
    return NextResponse.json(await listNoShowHistory(actor.restaurantId, parsed.data), {
      headers: { 'Cache-Control': 'private, no-store' },
    });
  } catch (err) {
    return jsonError(err);
  }
}
