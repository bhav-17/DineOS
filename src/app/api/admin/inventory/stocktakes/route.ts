import { NextResponse } from 'next/server';
import { requireRestaurantAccess } from '@/lib/auth/session';
import { DomainError } from '@/lib/errors';
import { getClientIp, jsonError } from '@/lib/http/responses';
import { PERMISSIONS } from '@/lib/permissions/rbac';
import { createStocktakeSchema } from '@/lib/validations/schemas';
import { createStocktake, listStocktakes } from '@/services/inventory/stocktakes';

export async function GET() {
  try {
    const actor = await requireRestaurantAccess(['OWNER', 'MANAGER'], PERMISSIONS.INVENTORY_VIEW);
    return NextResponse.json(
      { stocktakes: await listStocktakes(actor.restaurantId) },
      { headers: { 'Cache-Control': 'private, no-store' } }
    );
  } catch (err) {
    return jsonError(err);
  }
}

export async function POST(request: Request) {
  try {
    const actor = await requireRestaurantAccess(['OWNER', 'MANAGER'], PERMISSIONS.INVENTORY_MANAGE);
    const parsed = createStocktakeSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) throw new DomainError(parsed.error.issues[0]?.message || 'Invalid stocktake', 400);
    const result = await createStocktake(actor, parsed.data, getClientIp(request));
    return NextResponse.json(result, { status: result.replayed ? 200 : 201 });
  } catch (err) {
    return jsonError(err);
  }
}
