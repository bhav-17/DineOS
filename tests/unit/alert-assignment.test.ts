import { describe, expect, it } from 'vitest';
import {
  ALERT_TYPE_RECIPIENTS,
  canActorAssignAlert,
  formatAssigneeDisplayName,
  isEligibleAlertAssignee,
  isRoleRecipientForAlertType,
} from '@/services/alerts/logic';
import { sanitizeAuditLogMetadata } from '@/services/audit/logic';
import {
  alertActionSchema,
  staffAuditLogActions,
} from '@/lib/validations/schemas';
import { PERMISSIONS } from '@/lib/permissions/rbac';

const UUID_A = '11111111-1111-4111-8111-111111111111';
const UUID_B = '22222222-2222-4222-8222-222222222222';

describe('Alert assignment logic', () => {
  it('reuses recipient routing map across alert types', () => {
    expect(ALERT_TYPE_RECIPIENTS.CALL_WAITER).toContain('WAITER');
    expect(ALERT_TYPE_RECIPIENTS.LOW_STOCK).not.toContain('WAITER');
    expect(ALERT_TYPE_RECIPIENTS.CUSTOMER_FEEDBACK).toEqual(['OWNER', 'MANAGER']);
    expect(isRoleRecipientForAlertType('BILL_REQUEST', 'WAITER')).toBe(true);
    expect(isRoleRecipientForAlertType('LOW_STOCK', 'WAITER')).toBe(false);
    expect(isRoleRecipientForAlertType('CUSTOMER_FEEDBACK', 'MANAGER')).toBe(true);
  });

  it('validates target assignee eligibility including status, ALERTS_MANAGE, and role', () => {
    expect(
      isEligibleAlertAssignee({
        status: 'ACTIVE',
        role: 'WAITER',
        permissions: [PERMISSIONS.ALERTS_MANAGE],
        alertType: 'CALL_WAITER',
      })
    ).toBe(true);

    expect(
      isEligibleAlertAssignee({
        status: 'ACTIVE',
        role: 'WAITER',
        permissions: [PERMISSIONS.ALERTS_MANAGE],
        alertType: 'LOW_STOCK',
      })
    ).toBe(false);

    // Kitchen lacks ALERTS_MANAGE by default
    expect(
      isEligibleAlertAssignee({
        status: 'ACTIVE',
        role: 'KITCHEN',
        permissions: [],
        alertType: 'LOW_STOCK',
      })
    ).toBe(false);

    expect(
      isEligibleAlertAssignee({
        status: 'SUSPENDED',
        role: 'MANAGER',
        permissions: [],
        alertType: 'PAYMENT_FAILED',
      })
    ).toBe(false);

    expect(
      isEligibleAlertAssignee({
        status: 'ACTIVE',
        role: 'OWNER',
        permissions: [],
        alertType: 'CUSTOMER_FEEDBACK',
      })
    ).toBe(true);
  });

  it('enforces actor permissions for managers and waiter self-assignment', () => {
    expect(
      canActorAssignAlert({
        actorRole: 'MANAGER',
        actorUserId: UUID_A,
        actorPermissions: [PERMISSIONS.ALERTS_MANAGE],
        alertType: 'CALL_WAITER',
        alertStatus: 'OPEN',
        currentAssigneeId: null,
        targetAssigneeUserId: UUID_B,
        expectedAssigneeId: null,
      })
    ).toEqual({ allowed: true });

    expect(
      canActorAssignAlert({
        actorRole: 'WAITER',
        actorUserId: UUID_A,
        actorPermissions: [PERMISSIONS.ALERTS_MANAGE],
        alertType: 'CALL_WAITER',
        alertStatus: 'OPEN',
        currentAssigneeId: null,
        targetAssigneeUserId: UUID_A,
        expectedAssigneeId: null,
      })
    ).toEqual({ allowed: true });

    expect(
      canActorAssignAlert({
        actorRole: 'WAITER',
        actorUserId: UUID_A,
        actorPermissions: [PERMISSIONS.ALERTS_MANAGE],
        alertType: 'CALL_WAITER',
        alertStatus: 'OPEN',
        currentAssigneeId: null,
        targetAssigneeUserId: UUID_B,
        expectedAssigneeId: null,
      })
    ).toMatchObject({ allowed: false, statusCode: 403 });

    expect(
      canActorAssignAlert({
        actorRole: 'WAITER',
        actorUserId: UUID_A,
        actorPermissions: [PERMISSIONS.ALERTS_MANAGE],
        alertType: 'LOW_STOCK',
        alertStatus: 'OPEN',
        currentAssigneeId: null,
        targetAssigneeUserId: UUID_A,
        expectedAssigneeId: null,
      })
    ).toMatchObject({ allowed: false, statusCode: 403 });

    expect(
      canActorAssignAlert({
        actorRole: 'WAITER',
        actorUserId: UUID_A,
        actorPermissions: [PERMISSIONS.ALERTS_MANAGE],
        alertType: 'CALL_WAITER',
        alertStatus: 'OPEN',
        currentAssigneeId: UUID_B,
        targetAssigneeUserId: UUID_A,
        expectedAssigneeId: null,
      })
    ).toMatchObject({ allowed: false, statusCode: 409 });

    expect(
      canActorAssignAlert({
        actorRole: 'OWNER',
        actorUserId: UUID_A,
        actorPermissions: [PERMISSIONS.ALERTS_MANAGE],
        alertType: 'CALL_WAITER',
        alertStatus: 'RESOLVED',
        currentAssigneeId: null,
        targetAssigneeUserId: UUID_B,
        expectedAssigneeId: null,
      })
    ).toMatchObject({ allowed: false, statusCode: 409 });
  });

  it('formats assignee display names safely', () => {
    expect(formatAssigneeDisplayName(null, null)).toBe('Unassigned');
    expect(formatAssigneeDisplayName(UUID_A, '  Asha Rao  ')).toBe('Asha Rao');
    expect(formatAssigneeDisplayName(UUID_A, null)).toBe('Former staff');
    expect(formatAssigneeDisplayName(UUID_A, '   ')).toBe('Former staff');
  });

  it('validates alertActionSchema and keeps ALERT_ASSIGNED audit metadata', () => {
    expect(alertActionSchema.safeParse({ action: 'ACKNOWLEDGE' }).success).toBe(true);
    expect(alertActionSchema.safeParse({ action: 'RESOLVE' }).success).toBe(true);
    expect(
      alertActionSchema.safeParse({
        action: 'ASSIGN',
        assigneeUserId: UUID_A,
        expectedAssigneeId: null,
      }).success
    ).toBe(true);
    expect(
      alertActionSchema.safeParse({
        action: 'ASSIGN',
        assigneeUserId: UUID_A,
        expectedAssigneeId: UUID_B,
      }).success
    ).toBe(true);
    // expectedAssigneeId must be explicitly provided (null or uuid)
    expect(
      alertActionSchema.safeParse({
        action: 'ASSIGN',
        assigneeUserId: UUID_A,
      }).success
    ).toBe(false);
    expect(
      alertActionSchema.safeParse({
        action: 'ASSIGN',
        assigneeUserId: 'not-a-uuid',
        expectedAssigneeId: null,
      }).success
    ).toBe(false);

    expect(staffAuditLogActions).toContain('ALERT_ASSIGNED');

    expect(
      sanitizeAuditLogMetadata({
        alertId: UUID_A,
        alertType: 'CALL_WAITER',
        previousAssigneeId: UUID_A,
        newAssigneeId: UUID_B,
        relatedEntityId: 'entity-1',
        ipAddress: '1.2.3.4',
      })
    ).toEqual({
      alertId: UUID_A,
      alertType: 'CALL_WAITER',
      previousAssigneeId: UUID_A,
      newAssigneeId: UUID_B,
      relatedEntityId: 'entity-1',
    });
  });
});
