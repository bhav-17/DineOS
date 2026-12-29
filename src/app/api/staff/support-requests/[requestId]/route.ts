import { NextResponse } from 'next/server';
import { requireRestaurantAccess } from '@/lib/auth/session';
import { DomainError } from '@/lib/errors';
import { getClientIp, jsonError } from '@/lib/http/responses';
import { PERMISSIONS } from '@/lib/permissions/rbac';
import { supportRequestActionSchema } from '@/lib/validations/schemas';
import { updateSupportRequest } from '@/services/support';

export async function PATCH(request: Request, context: { params: Promise<{ requestId: string }> }) {
  try {
    const actor = await requireRestaurantAccess(['OWNER', 'MANAGER', 'WAITER'], PERMISSIONS.ALERTS_MANAGE);
    const { requestId } = await context.params;
    const parsed = supportRequestActionSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      throw new DomainError(parsed.error.issues[0]?.message || 'Invalid support request action', 400);
    }
    return NextResponse.json({
      request: await updateSupportRequest(actor, requestId, parsed.data, getClientIp(request)),
    });
  } catch (err) {
    return jsonError(err);
  }
}
