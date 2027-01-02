import { NextResponse } from 'next/server';
import { requireRestaurantAccess } from '@/lib/auth/session';
import { jsonError } from '@/lib/http/responses';
import { PERMISSIONS } from '@/lib/permissions/rbac';
import { kitchenTicketPrint } from '@/services/orders/kitchen-print';

type Context = { params: Promise<{ orderId: string }> };
const headers = { 'Cache-Control': 'private, no-store' };

export async function GET(request: Request, context: Context) {
  try {
    const actor = await requireRestaurantAccess(['KITCHEN', 'MANAGER', 'OWNER'], PERMISSIONS.ORDERS_VIEW);
    const { orderId } = await context.params;
    const stationTicketId = new URL(request.url).searchParams.get('stationTicketId');
    const ticket = await kitchenTicketPrint(actor, orderId, { stationTicketId }, true);
    return NextResponse.json({ ticket }, { headers });
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(request: Request, context: Context) {
  try {
    const actor = await requireRestaurantAccess(['KITCHEN', 'MANAGER', 'OWNER'], PERMISSIONS.ORDERS_VIEW);
    const { orderId } = await context.params;
    const input = await request.json().catch(() => null);
    const ticket = await kitchenTicketPrint(actor, orderId, input, false);
    return NextResponse.json({ ticket }, { headers });
  } catch (error) {
    return jsonError(error);
  }
}
