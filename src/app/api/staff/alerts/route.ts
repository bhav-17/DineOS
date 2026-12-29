import { NextResponse } from 'next/server';
import { requireRestaurantAccess } from '@/lib/auth/session';
import { jsonError } from '@/lib/http/responses';
import { PERMISSIONS } from '@/lib/permissions/rbac';
import { listAssignableStaff, listFloorAlerts } from '@/services/alerts';

export async function GET(request: Request) {
  try {
    const actor = await requireRestaurantAccess(
      ['OWNER', 'MANAGER', 'WAITER'],
      PERMISSIONS.ALERTS_MANAGE
    );
    const url = new URL(request.url);
    const includeResolved = url.searchParams.get('includeResolved') === 'true';
    const canAssignOthers = actor.role === 'OWNER' || actor.role === 'MANAGER';
    const [alerts, assignableStaff] = await Promise.all([
      listFloorAlerts(actor.restaurantId, includeResolved),
      canAssignOthers ? listAssignableStaff(actor.restaurantId) : Promise.resolve([]),
    ]);
    return NextResponse.json({
      alerts,
      currentActor: {
        userId: actor.userId,
        role: actor.role,
        canAssignOthers,
      },
      assignableStaff,
    });
  } catch (err) {
    return jsonError(err);
  }
}
