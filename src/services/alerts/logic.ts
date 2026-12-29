import {
  hasPermission,
  PERMISSIONS,
  type MemberRole,
} from '@/lib/permissions/rbac';
import type { FloorAlertType } from '@/services/orders/logic';

export type AlertRecipientRole = 'OWNER' | 'MANAGER' | 'KITCHEN' | 'WAITER';

export const ALERT_TYPE_RECIPIENTS: Record<
  FloorAlertType,
  readonly AlertRecipientRole[]
> = {
  NEW_ORDER: ['KITCHEN', 'WAITER', 'OWNER', 'MANAGER'],
  ORDER_READY: ['WAITER', 'OWNER', 'MANAGER'],
  CALL_WAITER: ['WAITER', 'OWNER', 'MANAGER'],
  BILL_REQUEST: ['WAITER', 'OWNER', 'MANAGER'],
  LOW_STOCK: ['KITCHEN', 'OWNER', 'MANAGER'],
  PAYMENT_FAILED: ['OWNER', 'MANAGER', 'WAITER'],
  ORDER_DELAYED: ['KITCHEN', 'WAITER', 'OWNER', 'MANAGER'],
  CUSTOMER_FEEDBACK: ['OWNER', 'MANAGER'],
};

export function getRecipientRolesForAlertType(
  type: FloorAlertType
): readonly AlertRecipientRole[] {
  return ALERT_TYPE_RECIPIENTS[type] ?? ['OWNER', 'MANAGER'];
}

export function isRoleRecipientForAlertType(
  type: FloorAlertType,
  role: MemberRole
): boolean {
  return (getRecipientRolesForAlertType(type) as readonly MemberRole[]).includes(
    role
  );
}

export function isEligibleAlertAssignee(params: {
  status: string;
  role: MemberRole;
  permissions: readonly string[] | undefined;
  alertType: FloorAlertType;
}): boolean {
  if (params.status !== 'ACTIVE') return false;
  if (
    !hasPermission(
      params.role,
      params.permissions ? [...params.permissions] : undefined,
      PERMISSIONS.ALERTS_MANAGE
    )
  ) {
    return false;
  }
  return isRoleRecipientForAlertType(params.alertType, params.role);
}

export function canActorAssignAlert(params: {
  actorRole: MemberRole;
  actorUserId: string;
  actorPermissions: readonly string[] | undefined;
  alertType: FloorAlertType;
  alertStatus: string;
  currentAssigneeId: string | null;
  targetAssigneeUserId: string;
  expectedAssigneeId: string | null;
}): { allowed: true } | { allowed: false; statusCode: 403 | 409; reason: string } {
  if (params.alertStatus === 'RESOLVED') {
    return {
      allowed: false,
      statusCode: 409,
      reason: 'Cannot assign a resolved alert.',
    };
  }

  if (
    !hasPermission(
      params.actorRole,
      params.actorPermissions ? [...params.actorPermissions] : undefined,
      PERMISSIONS.ALERTS_MANAGE
    )
  ) {
    return {
      allowed: false,
      statusCode: 403,
      reason: `Missing required permission: ${PERMISSIONS.ALERTS_MANAGE}`,
    };
  }

  if (params.actorRole === 'OWNER' || params.actorRole === 'MANAGER') {
    return { allowed: true };
  }

  if (params.actorRole === 'WAITER') {
    if (params.targetAssigneeUserId !== params.actorUserId) {
      return {
        allowed: false,
        statusCode: 403,
        reason: 'Waiters can only assign alerts to themselves.',
      };
    }
    if (!isRoleRecipientForAlertType(params.alertType, 'WAITER')) {
      return {
        allowed: false,
        statusCode: 403,
        reason: 'This alert type is not routed to floor staff.',
      };
    }
    if (
      params.expectedAssigneeId !== null ||
      params.currentAssigneeId !== null
    ) {
      return {
        allowed: false,
        statusCode: 409,
        reason: 'Waiters can only self-assign unassigned alerts.',
      };
    }
    return { allowed: true };
  }

  return {
    allowed: false,
    statusCode: 403,
    reason: `Role ${params.actorRole} is not authorized to assign alerts.`,
  };
}

export function formatAssigneeDisplayName(
  assignedTo: string | null,
  fullName: string | null | undefined
): string {
  if (!assignedTo) return 'Unassigned';
  const clean = typeof fullName === 'string' ? fullName.trim() : '';
  return clean || 'Former staff';
}
