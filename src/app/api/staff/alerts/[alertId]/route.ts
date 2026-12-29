import { NextResponse } from 'next/server';
import { requireRestaurantAccess } from '@/lib/auth/session';
import { getClientIp, jsonError } from '@/lib/http/responses';
import { PERMISSIONS } from '@/lib/permissions/rbac';
import { alertActionSchema } from '@/lib/validations/schemas';
import { assignAlert, updateAlertStatus } from '@/services/alerts';

export async function PATCH(
  request: Request,
  context: { params: Promise<{ alertId: string }> }
) {
  try {
    const actor = await requireRestaurantAccess(
      ['OWNER', 'MANAGER', 'WAITER'],
      PERMISSIONS.ALERTS_MANAGE
    );
    const { alertId } = await context.params;
    const body = await request.json();
    const parsed = alertActionSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || 'Invalid alert action' },
        { status: 400 }
      );
    }
    const alert =
      parsed.data.action === 'ASSIGN'
        ? await assignAlert(
            actor,
            alertId,
            {
              assigneeUserId: parsed.data.assigneeUserId,
              expectedAssigneeId: parsed.data.expectedAssigneeId,
            },
            getClientIp(request)
          )
        : await updateAlertStatus(
            actor,
            alertId,
            parsed.data.action,
            getClientIp(request)
          );
    return NextResponse.json({ alert });
  } catch (err) {
    return jsonError(err);
  }
}
