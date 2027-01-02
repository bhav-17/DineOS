import 'server-only';
import type { z } from 'zod';
import { requireRestaurantAccess, type ActiveMembershipContext } from '@/lib/auth/session';
import { requireSupabaseDb, unwrapData } from '@/lib/db';
import { DomainError } from '@/lib/errors';
import { hasPermission, PERMISSIONS } from '@/lib/permissions/rbac';
import type {
  createEquipmentSchema,
  createMaintenanceRecordSchema,
  updateEquipmentSchema,
  updateMaintenanceRecordSchema,
} from '@/lib/validations/schemas';
import type { EquipmentWorkspaceData } from './logic';

export async function requireEquipmentManagerAccess(request: Request): Promise<ActiveMembershipContext> {
  const actor = await requireRestaurantAccess(['OWNER', 'MANAGER']);
  if (!hasPermission(actor.role, actor.permissions, PERMISSIONS.INVENTORY_MANAGE)) {
    throw new DomainError('Manager access required.', 403);
  }
  const expectedMember = request.headers.get('X-Equipment-Member');
  if (expectedMember !== null && expectedMember !== actor.memberId) {
    throw new DomainError('Your active restaurant changed. Reload this page.', 409);
  }
  return actor;
}

function scope(actor: ActiveMembershipContext) {
  return { p_restaurant_id: actor.restaurantId, p_member_id: actor.memberId };
}

export async function listEquipmentWorkspace(
  actor: ActiveMembershipContext,
  includeInactive = true
): Promise<EquipmentWorkspaceData> {
  return unwrapData<EquipmentWorkspaceData>(
    await requireSupabaseDb().rpc('rpc_list_equipment_workspace', {
      ...scope(actor),
      p_include_inactive: includeInactive,
    }),
    'listEquipmentWorkspace'
  );
}

export async function createEquipment(
  actor: ActiveMembershipContext,
  input: z.infer<typeof createEquipmentSchema>
) {
  return unwrapData<{
    id: string;
    name: string;
    identifier: string;
    operationalStatus: string;
    isActive: boolean;
  }>(
    await requireSupabaseDb().rpc('rpc_save_equipment', {
      ...scope(actor),
      p_equipment_id: null,
      p_name: input.name,
      p_category: input.category,
      p_identifier: input.identifier,
      p_purchase_date: input.purchaseDate ?? null,
      p_operational_status: input.operationalStatus,
      p_is_active: true,
      p_notes: input.notes ?? '',
      p_clear_purchase_date: false,
    }),
    'createEquipment'
  );
}

export async function updateEquipment(
  actor: ActiveMembershipContext,
  equipmentId: string,
  input: z.infer<typeof updateEquipmentSchema>
) {
  return unwrapData<{
    id: string;
    name: string;
    identifier: string;
    operationalStatus: string;
    isActive: boolean;
  }>(
    await requireSupabaseDb().rpc('rpc_save_equipment', {
      ...scope(actor),
      p_equipment_id: equipmentId,
      p_name: input.name ?? null,
      p_category: input.category ?? null,
      p_identifier: input.identifier ?? null,
      p_purchase_date: input.purchaseDate ?? null,
      p_operational_status: input.operationalStatus ?? null,
      p_is_active: input.isActive ?? null,
      p_notes: input.notes ?? null,
      p_clear_purchase_date: input.purchaseDate === null,
    }),
    'updateEquipment'
  );
}

export async function createMaintenanceRecord(
  actor: ActiveMembershipContext,
  input: z.infer<typeof createMaintenanceRecordSchema>
) {
  return unwrapData<{
    id: string;
    equipmentId: string;
    status: string;
    scheduledDate: string | null;
    serviceDate: string | null;
  }>(
    await requireSupabaseDb().rpc('rpc_create_maintenance_record', {
      ...scope(actor),
      p_equipment_id: input.equipmentId,
      p_status: input.status,
      p_scheduled_date: input.scheduledDate ?? null,
      p_service_date: input.serviceDate ?? null,
      p_description: input.description,
      p_responsible_member_id: input.responsibleMemberId ?? null,
    }),
    'createMaintenanceRecord'
  );
}

export async function updateMaintenanceRecord(
  actor: ActiveMembershipContext,
  recordId: string,
  input: z.infer<typeof updateMaintenanceRecordSchema>
) {
  return unwrapData<{
    id: string;
    status: string;
    serviceDate: string | null;
    completedAt: string | null;
  }>(
    await requireSupabaseDb().rpc('rpc_update_maintenance_record', {
      ...scope(actor),
      p_record_id: recordId,
      p_action: input.action,
      p_service_date: input.serviceDate ?? null,
      p_description: input.description ?? null,
      p_responsible_member_id: input.responsibleMemberId ?? null,
      p_clear_responsible_member_id: input.responsibleMemberId === null,
    }),
    'updateMaintenanceRecord'
  );
}
