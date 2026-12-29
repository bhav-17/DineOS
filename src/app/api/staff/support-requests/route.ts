import { NextResponse } from 'next/server';
import { requireRestaurantAccess } from '@/lib/auth/session';
import { jsonError } from '@/lib/http/responses';
import { PERMISSIONS } from '@/lib/permissions/rbac';
import { listAssignableStaff } from '@/services/alerts';
import { listStaffSupportRequests } from '@/services/support';
import { SUPPORT_ROLES } from '@/services/support/logic';

export async function GET(request: Request) {
  try {
    const actor = await requireRestaurantAccess(['OWNER', 'MANAGER', 'WAITER'], PERMISSIONS.ALERTS_MANAGE);
    const view = new URL(request.url).searchParams.get('view') === 'resolved' ? 'resolved' : 'open';
    const canAssignOthers = actor.role !== 'WAITER';
    const [requests, staff] = await Promise.all([
      listStaffSupportRequests(actor.restaurantId, view),
      canAssignOthers ? listAssignableStaff(actor.restaurantId) : [],
    ]);
    return NextResponse.json({
      requests,
      currentUserId: actor.userId,
      canAssignOthers,
      assignableStaff: staff.filter((member) => SUPPORT_ROLES.includes(member.role)),
    });
  } catch (err) {
    return jsonError(err);
  }
}
