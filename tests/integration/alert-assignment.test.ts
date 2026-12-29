import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActiveMembershipContext } from '@/lib/auth/session';
import { PERMISSIONS } from '@/lib/permissions/rbac';
import type {
  DbAlertRow,
  DbProfileRow,
  DbRestaurantMemberRow,
} from '@/types/database';

const REST_A = 'aaaa0000-0000-4000-8000-000000000001';
const REST_B = 'bbbb0000-0000-4000-8000-000000000002';

const USER_MANAGER = '10000000-0000-4000-8000-000000000001';
const USER_WAITER_1 = '10000000-0000-4000-8000-000000000002';
const USER_WAITER_2 = '10000000-0000-4000-8000-000000000003';
const USER_KITCHEN = '10000000-0000-4000-8000-000000000004';
const USER_SUSPENDED = '10000000-0000-4000-8000-000000000005';
const USER_OTHER_TENANT = '20000000-0000-4000-8000-000000000001';

const ALERT_CALL = '30000000-0000-4000-8000-000000000001';
const ALERT_LOW_STOCK = '30000000-0000-4000-8000-000000000002';
const ALERT_RESOLVED = '30000000-0000-4000-8000-000000000003';
const ALERT_OTHER_TENANT = '30000000-0000-4000-8000-000000000004';

interface FakeAuditRow {
  restaurant_id: string | null;
  actor_user_id: string | null;
  actor_member_id: string | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  metadata: Record<string, unknown> | null;
  ip_address: string | null;
}

const state = vi.hoisted(() => ({
  alerts: [] as DbAlertRow[],
  members: [] as Array<Pick<DbRestaurantMemberRow, 'restaurant_id' | 'user_id' | 'role' | 'status' | 'permissions'>>,
  profiles: [] as Array<Pick<DbProfileRow, 'id' | 'full_name'>>,
  audits: [] as FakeAuditRow[],
  actor: null as ActiveMembershipContext | null,
  onBeforeAlertConditionalUpdate: null as null | ((patch: Record<string, unknown>) => void),
}));

function makeQuery(table: string) {
  let op: 'select' | 'update' | 'insert' = 'select';
  let updatePatch: Record<string, unknown> = {};
  const filters: Array<(row: Record<string, unknown>) => boolean> = [];

  const getRows = (): Array<Record<string, unknown>> => {
    if (table === 'alerts') return state.alerts as unknown as Array<Record<string, unknown>>;
    if (table === 'restaurant_members') return state.members as unknown as Array<Record<string, unknown>>;
    if (table === 'profiles') return state.profiles as unknown as Array<Record<string, unknown>>;
    if (table === 'staff_audit_logs') return state.audits as unknown as Array<Record<string, unknown>>;
    return [];
  };

  const applyUpdate = () => {
    if (table === 'alerts' && state.onBeforeAlertConditionalUpdate) {
      const hook = state.onBeforeAlertConditionalUpdate;
      state.onBeforeAlertConditionalUpdate = null;
      hook(updatePatch);
    }
    const rows = getRows();
    const matched: Array<Record<string, unknown>> = [];
    for (const row of rows) {
      if (filters.every((fn) => fn(row))) {
        Object.assign(row, updatePatch);
        matched.push({ ...row });
      }
    }
    return matched;
  };

  const query = {
    select() {
      return query;
    },
    update(patch: Record<string, unknown>) {
      op = 'update';
      updatePatch = patch;
      return query;
    },
    insert(payload: Record<string, unknown>) {
      op = 'insert';
      if (table === 'staff_audit_logs') {
        state.audits.push(payload as unknown as FakeAuditRow);
      }
      return Promise.resolve({ data: payload, error: null });
    },
    eq(col: string, val: unknown) {
      filters.push((row) => row[col] === val);
      return query;
    },
    neq(col: string, val: unknown) {
      filters.push((row) => row[col] !== val);
      return query;
    },
    is(col: string, val: unknown) {
      filters.push((row) => (val === null ? row[col] === null : row[col] === val));
      return query;
    },
    in(col: string, vals: unknown[]) {
      filters.push((row) => vals.includes(row[col]));
      return query;
    },
    order() {
      return query;
    },
    limit() {
      return query;
    },
    returns() {
      const matched = getRows()
        .filter((row) => filters.every((fn) => fn(row)))
        .map((row) => ({ ...row }));
      return Promise.resolve({ data: matched, error: null });
    },
    maybeSingle() {
      if (op === 'update') {
        const matched = applyUpdate();
        return Promise.resolve({ data: matched[0] ?? null, error: null });
      }
      const matched = getRows().filter((row) => filters.every((fn) => fn(row)));
      return Promise.resolve({
        data: matched[0] ? { ...matched[0] } : null,
        error: null,
      });
    },
    single() {
      if (op === 'update') {
        const matched = applyUpdate();
        return Promise.resolve({
          data: matched[0] ?? null,
          error: matched[0] ? null : { message: 'No rows found' },
        });
      }
      const matched = getRows().filter((row) => filters.every((fn) => fn(row)));
      return Promise.resolve({
        data: matched[0] ? { ...matched[0] } : null,
        error: matched[0] ? null : { message: 'No rows found' },
      });
    },
  };

  return query;
}

vi.mock('@/lib/db', async () => {
  const actual = await vi.importActual<typeof import('@/lib/db')>('@/lib/db');
  return {
    ...actual,
    requireSupabaseDb: () => ({
      from: (table: string) => makeQuery(table),
      rpc: (fn: string, params: Record<string, unknown>) => {
        if (fn !== 'rpc_assign_alert') {
          return Promise.resolve({ data: null, error: { message: `Unknown RPC: ${fn}` } });
        }
        const restaurantId = params.p_restaurant_id as string;
        const alertId = params.p_alert_id as string;
        const actorUserId = params.p_actor_user_id as string;
        const actorMemberId = params.p_actor_member_id as string;
        const assigneeUserId = params.p_assignee_user_id as string;
        const expectedAssigneeId = (params.p_expected_assignee_id as string | null) ?? null;
        const ipAddress = (params.p_ip_address as string | null) ?? null;

        const alert = state.alerts.find(
          (row) => row.id === alertId && row.restaurant_id === restaurantId
        );
        if (!alert) {
          return Promise.resolve({ data: null, error: { message: 'RESTRO_ERR:404:Alert not found.' } });
        }
        if (alert.status === 'RESOLVED') {
          return Promise.resolve({
            data: null,
            error: { message: 'RESTRO_ERR:409:Cannot assign a resolved alert.' },
          });
        }
        const actorMember = state.members.find(
          (row) => row.restaurant_id === restaurantId && row.user_id === actorUserId
        );
        if (!actorMember || actorMember.status !== 'ACTIVE') {
          return Promise.resolve({
            data: null,
            error: { message: 'RESTRO_ERR:403:Acting staff member is not authorized for this restaurant.' },
          });
        }
        if (alert.assigned_to !== expectedAssigneeId) {
          return Promise.resolve({
            data: null,
            error: { message: 'RESTRO_ERR:409:Alert assignment has changed. Refresh and try again.' },
          });
        }
        const target = state.members.find(
          (row) => row.restaurant_id === restaurantId && row.user_id === assigneeUserId
        );
        if (!target) {
          return Promise.resolve({
            data: null,
            error: { message: 'RESTRO_ERR:400:Target staff member does not belong to this restaurant.' },
          });
        }
        if (target.status !== 'ACTIVE') {
          return Promise.resolve({
            data: null,
            error: { message: 'RESTRO_ERR:400:Target staff member is not active.' },
          });
        }
        if (alert.assigned_to === assigneeUserId) {
          return Promise.resolve({ data: { ...alert }, error: null });
        }
        const previousAssigneeId = alert.assigned_to;
        alert.assigned_to = assigneeUserId;
        alert.updated_at = new Date().toISOString();
        state.audits.push({
          restaurant_id: restaurantId,
          actor_user_id: actorUserId,
          actor_member_id: actorMemberId,
          action: 'ALERT_ASSIGNED',
          entity_type: 'alert',
          entity_id: alert.id,
          metadata: {
            alertId: alert.id,
            alertType: alert.type,
            previousAssigneeId,
            newAssigneeId: assigneeUserId,
            relatedEntityId: alert.related_entity_id,
          },
          ip_address: ipAddress,
        });
        return Promise.resolve({ data: { ...alert }, error: null });
      },
    }),
  };
});

vi.mock('@/lib/auth/session', async () => {
  const actual = await vi.importActual<typeof import('@/lib/auth/session')>('@/lib/auth/session');
  return {
    ...actual,
    requireRestaurantAccess: vi.fn(async (allowedRoles: string[], requiredPermission?: string) => {
      const actor = state.actor;
      if (!actor) throw new actual.AuthError('Auth required', 401);
      if (!allowedRoles.includes(actor.role)) throw new actual.AuthError('Forbidden', 403);
      if (requiredPermission && !actor.permissions.includes(requiredPermission as never)) {
        throw new actual.AuthError('Missing permission', 403);
      }
      return actor;
    }),
  };
});

vi.mock('@/services/notifications', () => ({
  notifyRestaurantStaff: vi.fn(async () => undefined),
}));

import {
  assignAlert,
  listAssignableStaff,
  updateAlertStatus,
} from '@/services/alerts';
import { GET as getAlertsRoute } from '@/app/api/staff/alerts/route';
import { PATCH as patchAlertRoute } from '@/app/api/staff/alerts/[alertId]/route';

function makeActor(
  role: ActiveMembershipContext['role'],
  userId: string,
  restaurantId = REST_A
): ActiveMembershipContext {
  return {
    memberId: `member-${userId}`,
    restaurantId,
    restaurantSlug: 'test-bistro',
    restaurantName: 'Test Bistro',
    userId,
    fullName: 'Actor',
    email: 'actor@example.test',
    role,
    status: 'ACTIVE',
    permissions:
      role === 'KITCHEN'
        ? [PERMISSIONS.ORDERS_VIEW]
        : [PERMISSIONS.ALERTS_MANAGE, PERMISSIONS.ORDERS_VIEW],
    authMethod: 'SUPABASE',
  };
}

function seedAlert(overrides: Partial<DbAlertRow> & Pick<DbAlertRow, 'id' | 'restaurant_id' | 'type'>): DbAlertRow {
  return {
    priority: 'HIGH',
    status: 'OPEN',
    title: 'Alert title',
    description: 'Alert description',
    related_entity_type: 'table_session',
    related_entity_id: '40000000-0000-4000-8000-000000000001',
    dedupe_key: null,
    assigned_to: null,
    acknowledged_by: null,
    acknowledged_at: null,
    resolved_by: null,
    resolved_at: null,
    created_at: '2026-01-01T10:00:00.000Z',
    updated_at: '2026-01-01T10:00:00.000Z',
    ...overrides,
  };
}

beforeEach(() => {
  state.audits = [];
  state.onBeforeAlertConditionalUpdate = null;
  state.alerts = [
    seedAlert({ id: ALERT_CALL, restaurant_id: REST_A, type: 'CALL_WAITER' }),
    seedAlert({ id: ALERT_LOW_STOCK, restaurant_id: REST_A, type: 'LOW_STOCK' }),
    seedAlert({
      id: ALERT_RESOLVED,
      restaurant_id: REST_A,
      type: 'CALL_WAITER',
      status: 'RESOLVED',
      resolved_by: USER_MANAGER,
      resolved_at: '2026-01-01T10:05:00.000Z',
    }),
    seedAlert({ id: ALERT_OTHER_TENANT, restaurant_id: REST_B, type: 'CALL_WAITER' }),
  ];
  state.members = [
    { restaurant_id: REST_A, user_id: USER_MANAGER, role: 'MANAGER', status: 'ACTIVE', permissions: [] },
    { restaurant_id: REST_A, user_id: USER_WAITER_1, role: 'WAITER', status: 'ACTIVE', permissions: [] },
    { restaurant_id: REST_A, user_id: USER_WAITER_2, role: 'WAITER', status: 'ACTIVE', permissions: [] },
    { restaurant_id: REST_A, user_id: USER_KITCHEN, role: 'KITCHEN', status: 'ACTIVE', permissions: [] },
    { restaurant_id: REST_A, user_id: USER_SUSPENDED, role: 'WAITER', status: 'SUSPENDED', permissions: [] },
    { restaurant_id: REST_B, user_id: USER_OTHER_TENANT, role: 'MANAGER', status: 'ACTIVE', permissions: [] },
  ];
  state.profiles = [
    { id: USER_MANAGER, full_name: 'Meera Manager' },
    { id: USER_WAITER_1, full_name: 'Ravi Waiter' },
    { id: USER_WAITER_2, full_name: 'Sita Waiter' },
    { id: USER_KITCHEN, full_name: 'Kiran Kitchen' },
    { id: USER_SUSPENDED, full_name: 'Former Waiter' },
    { id: USER_OTHER_TENANT, full_name: 'Other Tenant Manager' },
  ];
  state.actor = makeActor('MANAGER', USER_MANAGER);
});

describe('Alert assignment service & API integration', () => {
  it('allows manager to assign and reassign without changing alert status and writes audit logs', async () => {
    const manager = makeActor('MANAGER', USER_MANAGER);

    const assigned = await assignAlert(
      manager,
      ALERT_CALL,
      { assigneeUserId: USER_WAITER_1, expectedAssigneeId: null },
      '127.0.0.1'
    );

    expect(assigned.assignedTo).toBe(USER_WAITER_1);
    expect(assigned.assignedToName).toBe('Ravi Waiter');
    expect(assigned.status).toBe('OPEN');
    expect(assigned.acknowledgedAt).toBeNull();
    expect(assigned.resolvedAt).toBeNull();

    // Acknowledge first so we confirm reassignment preserves ACKNOWLEDGED status
    const alertRow = state.alerts.find((a) => a.id === ALERT_CALL)!;
    alertRow.status = 'ACKNOWLEDGED';

    const reassigned = await assignAlert(manager, ALERT_CALL, {
      assigneeUserId: USER_WAITER_2,
      expectedAssigneeId: USER_WAITER_1,
    });

    expect(reassigned.assignedTo).toBe(USER_WAITER_2);
    expect(reassigned.assignedToName).toBe('Sita Waiter');
    expect(reassigned.status).toBe('ACKNOWLEDGED');

    expect(state.audits).toHaveLength(2);
    expect(state.audits[0]).toMatchObject({
      restaurant_id: REST_A,
      actor_user_id: USER_MANAGER,
      action: 'ALERT_ASSIGNED',
      entity_type: 'alert',
      entity_id: ALERT_CALL,
      metadata: {
        alertId: ALERT_CALL,
        alertType: 'CALL_WAITER',
        previousAssigneeId: null,
        newAssigneeId: USER_WAITER_1,
      },
    });
    expect(state.audits[1].metadata).toMatchObject({
      previousAssigneeId: USER_WAITER_1,
      newAssigneeId: USER_WAITER_2,
    });
  });

  it('allows waiter to self-assign eligible unassigned alerts and blocks forbidden actions', async () => {
    const waiter = makeActor('WAITER', USER_WAITER_1);

    const selfAssigned = await assignAlert(waiter, ALERT_CALL, {
      assigneeUserId: USER_WAITER_1,
      expectedAssigneeId: null,
    });
    expect(selfAssigned.assignedTo).toBe(USER_WAITER_1);
    expect(selfAssigned.status).toBe('OPEN');

    // Waiter cannot reassign an already-assigned alert
    await expect(
      assignAlert(waiter, ALERT_CALL, {
        assigneeUserId: USER_WAITER_1,
        expectedAssigneeId: USER_WAITER_1,
      })
    ).rejects.toMatchObject({ statusCode: 409 });

    // Waiter cannot assign someone else
    const waiter2 = makeActor('WAITER', USER_WAITER_2);
    await expect(
      assignAlert(waiter2, ALERT_LOW_STOCK, {
        assigneeUserId: USER_WAITER_1,
        expectedAssigneeId: null,
      })
    ).rejects.toMatchObject({ statusCode: 403 });

    // Waiter cannot self-assign LOW_STOCK (not routed to waiters)
    await expect(
      assignAlert(waiter2, ALERT_LOW_STOCK, {
        assigneeUserId: USER_WAITER_2,
        expectedAssigneeId: null,
      })
    ).rejects.toMatchObject({ statusCode: 403 });
  });

  it('rejects invalid, inactive, kitchen, cross-tenant, stale, and resolved targets', async () => {
    const manager = makeActor('MANAGER', USER_MANAGER);

    // Kitchen lacks ALERTS_MANAGE
    await expect(
      assignAlert(manager, ALERT_LOW_STOCK, {
        assigneeUserId: USER_KITCHEN,
        expectedAssigneeId: null,
      })
    ).rejects.toMatchObject({ statusCode: 400 });

    // Waiter is not a recipient of LOW_STOCK
    await expect(
      assignAlert(manager, ALERT_LOW_STOCK, {
        assigneeUserId: USER_WAITER_1,
        expectedAssigneeId: null,
      })
    ).rejects.toMatchObject({ statusCode: 400 });

    // Suspended member
    await expect(
      assignAlert(manager, ALERT_CALL, {
        assigneeUserId: USER_SUSPENDED,
        expectedAssigneeId: null,
      })
    ).rejects.toMatchObject({ statusCode: 400 });

    // Cross-tenant target member
    await expect(
      assignAlert(manager, ALERT_CALL, {
        assigneeUserId: USER_OTHER_TENANT,
        expectedAssigneeId: null,
      })
    ).rejects.toMatchObject({ statusCode: 400 });

    // Cross-tenant alert
    await expect(
      assignAlert(manager, ALERT_OTHER_TENANT, {
        assigneeUserId: USER_WAITER_1,
        expectedAssigneeId: null,
      })
    ).rejects.toMatchObject({ statusCode: 404 });

    // Resolved alert
    await expect(
      assignAlert(manager, ALERT_RESOLVED, {
        assigneeUserId: USER_WAITER_1,
        expectedAssigneeId: null,
      })
    ).rejects.toMatchObject({ statusCode: 409 });

    // Stale expectedAssigneeId
    await expect(
      assignAlert(manager, ALERT_CALL, {
        assigneeUserId: USER_WAITER_1,
        expectedAssigneeId: USER_WAITER_2,
      })
    ).rejects.toMatchObject({ statusCode: 409 });

    expect(state.audits).toHaveLength(0);
  });

  it('does not overwrite a concurrent explicit assignment during acknowledge', async () => {
    const manager = makeActor('MANAGER', USER_MANAGER);

    // Simulate another staff member assigning ALERT_CALL right before the
    // conditional `assigned_to IS NULL` update inside updateAlertStatus executes.
    state.onBeforeAlertConditionalUpdate = () => {
      const row = state.alerts.find((a) => a.id === ALERT_CALL)!;
      row.assigned_to = USER_WAITER_2;
    };

    const result = await updateAlertStatus(manager, ALERT_CALL, 'ACKNOWLEDGE');

    expect(result.status).toBe('ACKNOWLEDGED');
    expect(result.assignedTo).toBe(USER_WAITER_2);
    expect(result.assignedToName).toBe('Sita Waiter');
  });

  it('excludes kitchen and suspended staff from listAssignableStaff and GET /api/staff/alerts', async () => {
    const staff = await listAssignableStaff(REST_A);
    expect(staff.map((m) => m.userId).sort()).toEqual(
      [USER_MANAGER, USER_WAITER_1, USER_WAITER_2].sort()
    );

    state.actor = makeActor('MANAGER', USER_MANAGER);
    const managerRes = await getAlertsRoute(new Request('http://localhost/api/staff/alerts'));
    const managerJson = await managerRes.json();
    expect(managerRes.status).toBe(200);
    expect(managerJson.currentActor.canAssignOthers).toBe(true);
    expect(managerJson.assignableStaff).toHaveLength(3);

    state.actor = makeActor('WAITER', USER_WAITER_1);
    const waiterRes = await getAlertsRoute(new Request('http://localhost/api/staff/alerts'));
    const waiterJson = await waiterRes.json();
    expect(waiterRes.status).toBe(200);
    expect(waiterJson.currentActor.canAssignOthers).toBe(false);
    expect(waiterJson.assignableStaff).toEqual([]);
  });

  it('validates and executes PATCH /api/staff/alerts/[alertId] ASSIGN action', async () => {
    state.actor = makeActor('MANAGER', USER_MANAGER);

    const badRes = await patchAlertRoute(
      new Request(`http://localhost/api/staff/alerts/${ALERT_CALL}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'ASSIGN', assigneeUserId: USER_WAITER_1 }),
      }),
      { params: Promise.resolve({ alertId: ALERT_CALL }) }
    );
    expect(badRes.status).toBe(400);

    const okRes = await patchAlertRoute(
      new Request(`http://localhost/api/staff/alerts/${ALERT_CALL}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'ASSIGN',
          assigneeUserId: USER_WAITER_1,
          expectedAssigneeId: null,
        }),
      }),
      { params: Promise.resolve({ alertId: ALERT_CALL }) }
    );
    const okJson = await okRes.json();
    expect(okRes.status).toBe(200);
    expect(okJson.alert.assignedTo).toBe(USER_WAITER_1);
    expect(okJson.alert.assignedToName).toBe('Ravi Waiter');
    expect(okJson.alert.status).toBe('OPEN');
  });
});
