import 'server-only';
import type { ActiveMembershipContext } from '@/lib/auth/session';
import { requireSupabaseDb, unwrapData, unwrapList, unwrapMaybe, unwrapVoid } from '@/lib/db';
import { DomainError } from '@/lib/errors';
import { mapAlert } from '@/lib/supabase/mappers';
import { hasPermission, PERMISSIONS, type MemberRole } from '@/lib/permissions/rbac';
import {
  ALERT_TYPE_RECIPIENTS,
  canActorAssignAlert,
  isEligibleAlertAssignee,
} from '@/services/alerts/logic';
import { notifyRestaurantStaff } from '@/services/notifications';
import {
  buildAlertDedupeKey,
  getAlertPriority,
  type FloorAlertType,
} from '@/services/orders/logic';
import type {
  AlertModel,
  DbAlertRow,
  DbProfileRow,
  DbRestaurantMemberRow,
} from '@/types/database';

export interface AlertWithAssignee extends AlertModel {
  assignedToName: string | null;
}

export interface AssignableStaffMember {
  userId: string;
  fullName: string | null;
  role: 'OWNER' | 'MANAGER' | 'WAITER' | 'KITCHEN';
}

type SupabaseDb = ReturnType<typeof requireSupabaseDb>;

async function loadProfileNamesByUserIds(
  db: SupabaseDb,
  userIds: string[]
): Promise<Map<string, string | null>> {
  const uniqueIds = Array.from(new Set(userIds.filter(Boolean)));
  if (uniqueIds.length === 0) return new Map();
  const rows = unwrapList(
    await db
      .from('profiles')
      .select('id, full_name')
      .in('id', uniqueIds)
      .returns<Array<Pick<DbProfileRow, 'id' | 'full_name'>>>(),
    'loadAlertAssigneeProfiles'
  );
  return new Map(rows.map((row) => [row.id, row.full_name]));
}

async function enrichAlertsWithAssignees(
  db: SupabaseDb,
  rows: DbAlertRow[]
): Promise<AlertWithAssignee[]> {
  const assigneeIds = rows
    .map((r) => r.assigned_to)
    .filter((id): id is string => Boolean(id));
  const profileNames = await loadProfileNamesByUserIds(db, assigneeIds);
  return rows.map((row) => {
    const mapped = mapAlert(row);
    const rawName = mapped.assignedTo ? profileNames.get(mapped.assignedTo) : null;
    const assignedToName = mapped.assignedTo
      ? rawName && rawName.trim()
        ? rawName.trim()
        : 'Former staff'
      : null;
    return {
      ...mapped,
      assignedToName,
    };
  });
}

export async function createOrTouchAlert(params: {
  restaurantId: string;
  type: FloorAlertType;
  title: string;
  description: string;
  relatedEntityType?: string;
  relatedEntityId?: string;
  dedupeKey?: string;
  priority?: 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT';
}) {
  const db = requireSupabaseDb();
  const dedupeKey =
    params.dedupeKey ||
    (params.relatedEntityId ? buildAlertDedupeKey(params.type, params.relatedEntityId) : undefined);

  if (dedupeKey) {
    const existing = unwrapMaybe(
      await db
        .from('alerts')
        .select('*')
        .eq('restaurant_id', params.restaurantId)
        .eq('dedupe_key', dedupeKey)
        .neq('status', 'RESOLVED')
        .limit(1)
        .maybeSingle<DbAlertRow>(),
      'findDedupeAlert'
    );

    if (existing) {
      const updated = unwrapData<DbAlertRow>(
        await db
          .from('alerts')
          .update({
            title: params.title,
            description: params.description,
            updated_at: new Date().toISOString(),
          })
          .eq('id', existing.id)
          .select('*')
          .single<DbAlertRow>(),
        'touchExistingAlert'
      );
      return { alert: mapAlert(updated), deduplicated: true };
    }
  }

  const { data: created, error } = await db
    .from('alerts')
    .insert({
      restaurant_id: params.restaurantId,
      type: params.type,
      priority: params.priority ?? getAlertPriority(params.type),
      status: 'OPEN',
      title: params.title,
      description: params.description,
      related_entity_type: params.relatedEntityType ?? null,
      related_entity_id: params.relatedEntityId ?? null,
      dedupe_key: dedupeKey ?? null,
    })
    .select('*')
    .single<DbAlertRow>();

  if (error || !created) {
    // Handle concurrent insert race on uq_alerts_open_dedupe gracefully
    if (dedupeKey) {
      const existing = unwrapMaybe(
        await db
          .from('alerts')
          .select('*')
          .eq('restaurant_id', params.restaurantId)
          .eq('dedupe_key', dedupeKey)
          .neq('status', 'RESOLVED')
          .limit(1)
          .maybeSingle<DbAlertRow>(),
        'findConcurrentAlert'
      );
      if (existing) {
        return { alert: mapAlert(existing), deduplicated: true };
      }
    }
    throw new DomainError('Could not record alert.', 500);
  }

  await notifyRestaurantStaff({
    restaurantId: params.restaurantId,
    roles: [...ALERT_TYPE_RECIPIENTS[params.type]],
    type: params.type,
    title: params.title,
    body: params.description,
    link: '/admin/alerts',
    roleLinks: { KITCHEN: '/kitchen', WAITER: '/staff' },
  }).catch(() => undefined);

  return { alert: mapAlert(created), deduplicated: false };
}

export async function listFloorAlerts(
  restaurantId: string,
  includeResolved = false
): Promise<AlertWithAssignee[]> {
  const db = requireSupabaseDb();
  let query = db.from('alerts').select('*').eq('restaurant_id', restaurantId);
  if (!includeResolved) {
    query = query.neq('status', 'RESOLVED');
  }
  const rows = unwrapList(
    await query.order('created_at', { ascending: false }).limit(100).returns<DbAlertRow[]>(),
    'listFloorAlerts'
  );
  return enrichAlertsWithAssignees(db, rows);
}

export async function listAssignableStaff(
  restaurantId: string
): Promise<AssignableStaffMember[]> {
  const db = requireSupabaseDb();
  const memberRows = unwrapList(
    await db
      .from('restaurant_members')
      .select('user_id, role, status, permissions')
      .eq('restaurant_id', restaurantId)
      .eq('status', 'ACTIVE')
      .returns<
        Array<
          Pick<
            DbRestaurantMemberRow,
            'user_id' | 'role' | 'status' | 'permissions'
          >
        >
      >(),
    'listAssignableStaffMembers'
  );

  const eligibleMembers = memberRows.filter(
    (m): m is typeof m & { role: 'OWNER' | 'MANAGER' | 'WAITER' | 'KITCHEN' } =>
      m.role !== 'CUSTOMER' &&
      hasPermission(
        m.role as MemberRole,
        Array.isArray(m.permissions) ? m.permissions : [],
        PERMISSIONS.ALERTS_MANAGE
      )
  );

  if (eligibleMembers.length === 0) return [];

  const profileNames = await loadProfileNamesByUserIds(
    db,
    eligibleMembers.map((m) => m.user_id)
  );

  return eligibleMembers
    .map((m) => ({
      userId: m.user_id,
      fullName: profileNames.get(m.user_id)?.trim() || null,
      role: m.role,
    }))
    .sort((a, b) => {
      const nameA = a.fullName || a.userId;
      const nameB = b.fullName || b.userId;
      return nameA.localeCompare(nameB) || a.userId.localeCompare(b.userId);
    });
}

export async function listSessionRequests(restaurantId: string, tableSessionId: string) {
  const db = requireSupabaseDb();
  const rows = unwrapList(
    await db
      .from('alerts')
      .select('id, type, status, title, description, created_at, acknowledged_at')
      .eq('restaurant_id', restaurantId)
      .eq('related_entity_id', tableSessionId)
      .in('type', ['CALL_WAITER', 'BILL_REQUEST'])
      .neq('status', 'RESOLVED')
      .order('created_at', { ascending: false })
      .returns<
        Array<
          Pick<
            DbAlertRow,
            'id' | 'type' | 'status' | 'title' | 'description' | 'created_at' | 'acknowledged_at'
          >
        >
      >(),
    'listSessionRequests'
  );

  return rows.map((r) => ({
    id: r.id,
    type: r.type,
    status: r.status,
    title: r.title,
    description: r.description,
    createdAt: r.created_at,
    acknowledgedAt: r.acknowledged_at,
  }));
}

export async function listKitchenStockAlerts(restaurantId: string) {
  const db = requireSupabaseDb();
  const rows = unwrapList(
    await db
      .from('alerts')
      .select('*')
      .eq('restaurant_id', restaurantId)
      .eq('type', 'LOW_STOCK')
      .neq('status', 'RESOLVED')
      .order('created_at', { ascending: false })
      .limit(20)
      .returns<DbAlertRow[]>(),
    'listKitchenStockAlerts'
  );
  return rows.map(mapAlert);
}

export async function assignAlert(
  actor: ActiveMembershipContext,
  alertId: string,
  input: { assigneeUserId: string; expectedAssigneeId: string | null },
  ipAddress?: string | null
): Promise<AlertWithAssignee> {
  const db = requireSupabaseDb();

  const existing = unwrapMaybe(
    await db
      .from('alerts')
      .select('*')
      .eq('id', alertId)
      .eq('restaurant_id', actor.restaurantId)
      .maybeSingle<DbAlertRow>(),
    'findAlertForAssign'
  );

  if (!existing) {
    throw new DomainError('Alert not found.', 404);
  }

  const access = canActorAssignAlert({
    actorRole: actor.role,
    actorUserId: actor.userId,
    actorPermissions: actor.permissions,
    alertType: existing.type,
    alertStatus: existing.status,
    currentAssigneeId: existing.assigned_to,
    targetAssigneeUserId: input.assigneeUserId,
    expectedAssigneeId: input.expectedAssigneeId,
  });

  if (!access.allowed) {
    throw new DomainError(access.reason, access.statusCode);
  }

  if (existing.assigned_to !== input.expectedAssigneeId) {
    throw new DomainError(
      'Alert assignment has changed. Refresh and try again.',
      409
    );
  }

  const targetMember = unwrapMaybe(
    await db
      .from('restaurant_members')
      .select('user_id, role, status, permissions')
      .eq('restaurant_id', actor.restaurantId)
      .eq('user_id', input.assigneeUserId)
      .maybeSingle<
        Pick<
          DbRestaurantMemberRow,
          'user_id' | 'role' | 'status' | 'permissions'
        >
      >(),
    'findAlertAssigneeMember'
  );

  if (!targetMember) {
    throw new DomainError(
      'Target staff member does not belong to this restaurant.',
      400
    );
  }

  if (targetMember.status !== 'ACTIVE') {
    throw new DomainError('Target staff member is not active.', 400);
  }

  if (
    !isEligibleAlertAssignee({
      status: targetMember.status,
      role: targetMember.role as MemberRole,
      permissions: Array.isArray(targetMember.permissions)
        ? targetMember.permissions
        : [],
      alertType: existing.type,
    })
  ) {
    throw new DomainError(
      'Target staff member is not eligible to handle this alert type.',
      400
    );
  }

  const updated = unwrapData<DbAlertRow>(
    await db.rpc('rpc_assign_alert', {
      p_restaurant_id: actor.restaurantId,
      p_alert_id: existing.id,
      p_actor_user_id: actor.userId,
      p_actor_member_id: actor.memberId,
      p_assignee_user_id: input.assigneeUserId,
      p_expected_assignee_id: input.expectedAssigneeId,
      p_ip_address: ipAddress ?? null,
    }),
    'rpc_assign_alert'
  );

  const [enriched] = await enrichAlertsWithAssignees(db, [updated]);
  return enriched;
}

export async function updateAlertStatus(
  actor: ActiveMembershipContext,
  alertId: string,
  action: 'ACKNOWLEDGE' | 'RESOLVE',
  ipAddress?: string | null
): Promise<AlertWithAssignee> {
  const db = requireSupabaseDb();

  const existing = unwrapMaybe(
    await db
      .from('alerts')
      .select('*')
      .eq('id', alertId)
      .eq('restaurant_id', actor.restaurantId)
      .maybeSingle<DbAlertRow>(),
    'findAlertForUpdate'
  );

  if (!existing) {
    throw new DomainError('Alert not found.', 404);
  }

  const nextStatus = action === 'ACKNOWLEDGE' ? 'ACKNOWLEDGED' : 'RESOLVED';
  if (existing.status === 'RESOLVED' || existing.status === nextStatus) {
    const [enriched] = await enrichAlertsWithAssignees(db, [existing]);
    return enriched;
  }

  const nowIso = new Date().toISOString();

  const basePatch = {
    status: nextStatus,
    acknowledged_by:
      action === 'ACKNOWLEDGE' ? actor.userId : existing.acknowledged_by ?? actor.userId,
    acknowledged_at: action === 'ACKNOWLEDGE' ? nowIso : existing.acknowledged_at ?? nowIso,
    resolved_by: action === 'RESOLVE' ? actor.userId : existing.resolved_by,
    resolved_at: action === 'RESOLVE' ? nowIso : existing.resolved_at,
    updated_at: nowIso,
  };

  let updated: DbAlertRow | null = null;

  if (existing.assigned_to === null) {
    // Only claim assignment atomically if assigned_to is still NULL so a
    // concurrent explicit assignment is never overwritten.
    updated = unwrapMaybe(
      await db
        .from('alerts')
        .update({
          ...basePatch,
          assigned_to: actor.userId,
        })
        .eq('id', existing.id)
        .eq('restaurant_id', actor.restaurantId)
        .eq('status', existing.status)
        .is('assigned_to', null)
        .select('*')
        .maybeSingle<DbAlertRow>(),
      'updateAlertStatusClaimUnassigned'
    );
  }

  if (!updated) {
    updated = unwrapMaybe(
      await db
        .from('alerts')
        .update(basePatch)
        .eq('id', existing.id)
        .eq('restaurant_id', actor.restaurantId)
        .eq('status', existing.status)
        .select('*')
        .maybeSingle<DbAlertRow>(),
      'updateAlertStatus'
    );
  }

  if (!updated) {
    const latest = unwrapMaybe(
      await db
        .from('alerts')
        .select('*')
        .eq('id', existing.id)
        .eq('restaurant_id', actor.restaurantId)
        .maybeSingle<DbAlertRow>(),
      'reloadAlertAfterStatusRace'
    );
    if (!latest) {
      throw new DomainError('Alert not found.', 404);
    }
    if (latest.status !== nextStatus) {
      throw new DomainError('Alert changed. Refresh and try again.', 409);
    }
    const [enriched] = await enrichAlertsWithAssignees(db, [latest]);
    return enriched;
  }

  unwrapVoid(
    await db.from('staff_audit_logs').insert({
      restaurant_id: actor.restaurantId,
      actor_user_id: actor.userId,
      actor_member_id: actor.memberId,
      action: action === 'ACKNOWLEDGE' ? 'ALERT_ACKNOWLEDGED' : 'ALERT_RESOLVED',
      entity_type: 'alert',
      entity_id: existing.id,
      metadata: { alertType: existing.type, relatedEntityId: existing.related_entity_id },
      ip_address: ipAddress ?? null,
    }),
    'updateAlertStatusAudit'
  );

  const [enriched] = await enrichAlertsWithAssignees(db, [updated]);
  return enriched;
}
