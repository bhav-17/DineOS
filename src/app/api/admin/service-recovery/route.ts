import { NextResponse } from 'next/server';
import { requireRestaurantAccess } from '@/lib/auth/session';
import { DomainError } from '@/lib/errors';
import { getClientIp, jsonError } from '@/lib/http/responses';
import { PERMISSIONS } from '@/lib/permissions/rbac';
import { createServiceRecoverySchema, serviceRecoveryQuerySchema } from '@/lib/validations/schemas';
import { createServiceRecovery, listServiceRecovery } from '@/services/service-recovery';

export async function GET(request: Request) {
  try {
    const actor = await requireRestaurantAccess(['OWNER', 'MANAGER'], PERMISSIONS.FEEDBACK_VIEW);
    const query = serviceRecoveryQuerySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
    if (!query.success) throw new DomainError('Invalid pagination.', 400);
    return NextResponse.json(await listServiceRecovery(actor.restaurantId, query.data));
  } catch (err) {
    return jsonError(err);
  }
}

export async function POST(request: Request) {
  try {
    const actor = await requireRestaurantAccess(['OWNER', 'MANAGER'], PERMISSIONS.FEEDBACK_VIEW);
    // Order numbers repeat across restaurants, and another tab may have switched restaurant.
    // This header can refuse a stale page, never select a membership.
    const expectedMember = request.headers.get('X-Recovery-Member');
    if (expectedMember !== null && expectedMember !== actor.memberId) {
      throw new DomainError('Your active restaurant changed. Reload this page.', 409);
    }
    const parsed = createServiceRecoverySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      throw new DomainError(parsed.error.issues[0]?.message || 'Invalid service recovery record', 400);
    }
    const record = await createServiceRecovery(actor, parsed.data, getClientIp(request));
    return NextResponse.json(record, { status: record.replayed ? 200 : 201 });
  } catch (err) {
    return jsonError(err);
  }
}
