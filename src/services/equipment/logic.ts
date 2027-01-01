export const EQUIPMENT_CATEGORIES = [
  'REFRIGERATION',
  'COOKING',
  'OVEN',
  'PREP',
  'DISHWASHING',
  'HVAC',
  'APPLIANCE',
  'OTHER',
] as const;

export const EQUIPMENT_OPERATIONAL_STATUSES = [
  'OPERATIONAL',
  'NEEDS_SERVICE',
  'OUT_OF_SERVICE',
  'DECOMMISSIONED',
] as const;

export const MAINTENANCE_STATUSES = ['SCHEDULED', 'COMPLETED', 'CANCELLED'] as const;

export type EquipmentCategory = (typeof EQUIPMENT_CATEGORIES)[number];
export type EquipmentOperationalStatus = (typeof EQUIPMENT_OPERATIONAL_STATUSES)[number];
export type MaintenanceStatus = (typeof MAINTENANCE_STATUSES)[number];

export const EQUIPMENT_NAME_MAX_LENGTH = 120;
export const EQUIPMENT_IDENTIFIER_MAX_LENGTH = 80;
export const EQUIPMENT_NOTES_MAX_LENGTH = 500;
export const MAINTENANCE_DESCRIPTION_MAX_LENGTH = 500;

export interface RestaurantEquipment {
  id: string;
  name: string;
  category: EquipmentCategory;
  identifier: string;
  purchaseDate: string | null;
  operationalStatus: EquipmentOperationalStatus;
  isActive: boolean;
  notes: string;
  createdAt: string;
  updatedAt: string;
}

export interface EquipmentMaintenanceRecord {
  id: string;
  equipmentId: string;
  equipmentName: string;
  equipmentIdentifier: string;
  equipmentIsActive: boolean;
  status: MaintenanceStatus;
  scheduledDate: string | null;
  serviceDate: string | null;
  description: string;
  responsibleMemberId: string | null;
  responsibleName: string | null;
  completedAt: string | null;
  createdAt: string;
  isOverdue: boolean;
}

export interface EquipmentStaffOption {
  memberId: string;
  name: string;
  role: string;
}

export interface EquipmentWorkspaceData {
  timezone: string;
  today: string;
  equipment: RestaurantEquipment[];
  records: EquipmentMaintenanceRecord[];
  staff: EquipmentStaffOption[];
}

export function partitionMaintenanceRecords(records: readonly EquipmentMaintenanceRecord[]): {
  overdue: EquipmentMaintenanceRecord[];
  upcoming: EquipmentMaintenanceRecord[];
  history: EquipmentMaintenanceRecord[];
} {
  const overdue: EquipmentMaintenanceRecord[] = [];
  const upcoming: EquipmentMaintenanceRecord[] = [];
  const history: EquipmentMaintenanceRecord[] = [];

  for (const record of records) {
    if (record.status === 'SCHEDULED') {
      if (record.isOverdue) {
        overdue.push(record);
      } else {
        upcoming.push(record);
      }
    } else {
      history.push(record);
    }
  }

  return { overdue, upcoming, history };
}

export function formatEquipmentEnumLabel(value: string): string {
  return value
    .split('_')
    .map((part) => part[0] + part.slice(1).toLowerCase())
    .join(' ');
}
