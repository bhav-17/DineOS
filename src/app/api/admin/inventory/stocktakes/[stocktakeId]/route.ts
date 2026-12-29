import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireRestaurantAccess } from '@/lib/auth/session';
import { DomainError } from '@/lib/errors';
import { getClientIp, jsonError } from '@/lib/http/responses';
import { PERMISSIONS } from '@/lib/permissions/rbac';
import { stocktakeActionSchema } from '@/lib/validations/schemas';
import { getStocktake, updateStocktake } from '@/services/inventory/stocktakes';

type Context = { params: Promise<{ stocktakeId: string }> };

async function readId(context: Context) {
  const { stocktakeId } = await context.params;
  if (!z.string().uuid().safeParse(stocktakeId).success) throw new DomainError('Stocktake not found.', 404);
  return stocktakeId;
}

export async function GET(_request: Request, context: Context) {
  try {
    const actor = await requireRestaurantAccess(['OWNER', 'MANAGER'], PERMISSIONS.INVENTORY_VIEW);
    return NextResponse.json(
      { stocktake: await getStocktake(actor.restaurantId, await readId(context)) },
      { headers: { 'Cache-Control': 'private, no-store' } }
    );
  } catch (err) {
    return jsonError(err);
  }
}

export async function PATCH(request: Request, context: Context) {
  try {
    const actor = await requireRestaurantAccess(['OWNER', 'MANAGER'], PERMISSIONS.INVENTORY_MANAGE);
    const stocktakeId = await readId(context);
    const parsed = stocktakeActionSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) throw new DomainError(parsed.error.issues[0]?.message || 'Invalid stocktake action', 400);
    return NextResponse.json({
      stocktake: await updateStocktake(actor, stocktakeId, parsed.data, getClientIp(request)),
    });
  } catch (err) {
    return jsonError(err);
  }
}
