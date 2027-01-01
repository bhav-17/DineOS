import { describe, expect, it } from 'vitest';
import {
  createEquipmentSchema,
  createMaintenanceRecordSchema,
  updateEquipmentSchema,
  updateMaintenanceRecordSchema,
} from '@/lib/validations/schemas';
import {
  formatEquipmentEnumLabel,
  partitionMaintenanceRecords,
  type EquipmentMaintenanceRecord,
} from '@/services/equipment/logic';

describe('equipment domain logic', () => {
  it('partitions overdue, upcoming, and historical maintenance records', () => {
    const base: Omit<EquipmentMaintenanceRecord, 'id' | 'status' | 'isOverdue'> = {
      equipmentId: '11111111-1111-4111-8111-111111111111',
      equipmentName: 'Walk-in Chiller',
      equipmentIdentifier: 'FRIDGE-01',
      equipmentIsActive: true,
      scheduledDate: '2027-01-01',
      serviceDate: null,
      description: 'Coil cleaning',
      responsibleMemberId: null,
      responsibleName: null,
      completedAt: null,
      createdAt: '2027-01-01T00:00:00Z',
    };

    const { overdue, upcoming, history } = partitionMaintenanceRecords([
      { ...base, id: 'r1', status: 'SCHEDULED', isOverdue: true },
      { ...base, id: 'r2', status: 'SCHEDULED', isOverdue: false },
      {
        ...base,
        id: 'r3',
        status: 'COMPLETED',
        isOverdue: false,
        serviceDate: '2027-01-01',
        completedAt: '2027-01-01T10:00:00Z',
      },
    ]);

    expect(overdue.map((r) => r.id)).toEqual(['r1']);
    expect(upcoming.map((r) => r.id)).toEqual(['r2']);
    expect(history.map((r) => r.id)).toEqual(['r3']);
  });

  it('formats equipment enum labels cleanly', () => {
    expect(formatEquipmentEnumLabel('NEEDS_SERVICE')).toBe('Needs Service');
    expect(formatEquipmentEnumLabel('REFRIGERATION')).toBe('Refrigeration');
  });
});

describe('equipment validation schemas', () => {
  it('validates equipment creation and update payloads', () => {
    expect(
      createEquipmentSchema.safeParse({
        name: 'Convection Oven',
        category: 'OVEN',
        identifier: 'OVEN-01',
        purchaseDate: '2026-06-01',
        operationalStatus: 'OPERATIONAL',
      }).success
    ).toBe(true);

    expect(updateEquipmentSchema.safeParse({}).success).toBe(false);
    expect(updateEquipmentSchema.safeParse({ isActive: false }).success).toBe(true);
  });

  it('enforces required dates on maintenance records', () => {
    expect(
      createMaintenanceRecordSchema.safeParse({
        equipmentId: '11111111-1111-4111-8111-111111111111',
        status: 'SCHEDULED',
        description: 'Filter replacement',
      }).success
    ).toBe(false);

    expect(
      createMaintenanceRecordSchema.safeParse({
        equipmentId: '11111111-1111-4111-8111-111111111111',
        status: 'SCHEDULED',
        scheduledDate: '2027-01-10',
        description: 'Filter replacement',
      }).success
    ).toBe(true);

    expect(updateMaintenanceRecordSchema.safeParse({ action: 'COMPLETE' }).success).toBe(false);
    expect(
      updateMaintenanceRecordSchema.safeParse({
        action: 'COMPLETE',
        serviceDate: '2027-01-10',
      }).success
    ).toBe(true);
  });
});
