import { NextResponse } from 'next/server';
import { getActiveMembership, requireAuth } from '@/lib/auth/session';
import { jsonError } from '@/lib/http/responses';
import { recoverPendingComplaintAlerts } from '@/services/feedback';

export async function POST() {
  try {
    const user = await requireAuth();
    const membership = await getActiveMembership(user.id);
    if (!membership || !['OWNER', 'MANAGER'].includes(membership.role)) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 403 });
    }

    const result = await recoverPendingComplaintAlerts(membership.restaurantId);
    return NextResponse.json(result);
  } catch (err) {
    return jsonError(err);
  }
}
