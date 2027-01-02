import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireRestaurantAccess } from '@/lib/auth/session';
import { DomainError } from '@/lib/errors';
import { getClientIp, jsonError } from '@/lib/http/responses';
import { PERMISSIONS } from '@/lib/permissions/rbac';
import { cancelServiceRecoverySchema } from '@/lib/validations/schemas';
import { cancelServiceRecovery } from '@/services/service-recovery';

export async function POST(request: Request, context: { params: Promise<{ recordId: string }> }) {
  try {
    const actor = await requireRestaurantAccess(['OWNER', 'MANAGER'], PERMISSIONS.FEEDBACK_VIEW);
    const { recordId } = await context.params;
    if (!z.guid().safeParse(recordId).success) throw new DomainError('Service recovery record not found.', 404);
    const parsed = cancelServiceRecoverySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      throw new DomainError(parsed.error.issues[0]?.message || 'Invalid cancellation', 400);
    }
    return NextResponse.json(await cancelServiceRecovery(actor, recordId, parsed.data, getClientIp(request)));
  } catch (err) {
    return jsonError(err);
  }
}
