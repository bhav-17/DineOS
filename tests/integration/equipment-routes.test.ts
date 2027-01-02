import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireRestaurantAccess: vi.fn(),
  rpc: vi.fn(),
}));

vi.mock('@/lib/auth/session', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/auth/session')>();
  return {
    ...actual,
    requireRestaurantAccess: mocks.requireRestaurantAccess,
  };
});

vi.mock('@/lib/db', async () => {
  const actual = await vi.importActual<typeof import('@/lib/db')>('@/lib/db');
  return {
    ...actual,
    requireSupabaseDb: () => ({ rpc: mocks.rpc }),
  };
});

import { GET as getEquipment, POST as postEquipment } from '@/app/api/admin/equipment/route';
import { PATCH as patchEquipment } from '@/app/api/admin/equipment/[equipmentId]/route';
import { POST as postMaintenance } from '@/app/api/admin/equipment/maintenance/route';
import { PATCH as patchMaintenance } from '@/app/api/admin/equipment/maintenance/[recordId]/route';

const RESTAURANT_ID = '11111111-1111-4111-8111-111111111111';
const MANAGER_ID = '22222222-2222-4222-8222-222222222222';
const WAITER_ID = '33333333-3333-4333-8333-333333333333';
const EQUIPMENT_ID = '44444444-4444-4444-8444-444444444444';
const RECORD_ID = '55555555-5555-4555-8555-555555555555';

describe('admin equipment API routes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('rejects non-manager roles with 403', async () => {
    mocks.requireRestaurantAccess.mockResolvedValue({
      restaurantId: RESTAURANT_ID,
      memberId: WAITER_ID,
      role: 'WAITER',
      permissions: [],
    });

    const res = await getEquipment(new Request('http://localhost/api/admin/equipment'));
    expect(res.status).toBe(403);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('rejects stale X-Equipment-Member header with 409', async () => {
    mocks.requireRestaurantAccess.mockResolvedValue({
      restaurantId: RESTAURANT_ID,
      memberId: MANAGER_ID,
      role: 'MANAGER',
    });

    const res = await postEquipment(
      new Request('http://localhost/api/admin/equipment', {
        method: 'POST',
        headers: { 'X-Equipment-Member': WAITER_ID },
        body: JSON.stringify({
          name: 'Chiller',
          category: 'REFRIGERATION',
          identifier: 'FRIDGE-01',
        }),
      })
    );
    expect(res.status).toBe(409);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('supports registering, updating equipment, and scheduling/completing maintenance', async () => {
    mocks.requireRestaurantAccess.mockResolvedValue({
      restaurantId: RESTAURANT_ID,
      memberId: MANAGER_ID,
      role: 'MANAGER',
    });
    mocks.rpc
      .mockResolvedValueOnce({
        data: { id: EQUIPMENT_ID, name: 'Chiller', identifier: 'FRIDGE-01', isActive: true },
        error: null,
      })
      .mockResolvedValueOnce({
        data: { id: EQUIPMENT_ID, name: 'Chiller', identifier: 'FRIDGE-01', isActive: false },
        error: null,
      })
      .mockResolvedValueOnce({
        data: { id: RECORD_ID, equipmentId: EQUIPMENT_ID, status: 'SCHEDULED' },
        error: null,
      })
      .mockResolvedValueOnce({
        data: { id: RECORD_ID, status: 'COMPLETED', serviceDate: '2027-01-05' },
        error: null,
      });

    const createRes = await postEquipment(
      new Request('http://localhost/api/admin/equipment', {
        method: 'POST',
        body: JSON.stringify({
          name: 'Chiller',
          category: 'REFRIGERATION',
          identifier: 'FRIDGE-01',
        }),
      })
    );
    expect(createRes.status).toBe(201);

    const patchRes = await patchEquipment(
      new Request(`http://localhost/api/admin/equipment/${EQUIPMENT_ID}`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive: false }),
      }),
      { params: Promise.resolve({ equipmentId: EQUIPMENT_ID }) }
    );
    expect(patchRes.status).toBe(200);

    const schedRes = await postMaintenance(
      new Request('http://localhost/api/admin/equipment/maintenance', {
        method: 'POST',
        body: JSON.stringify({
          equipmentId: EQUIPMENT_ID,
          status: 'SCHEDULED',
          scheduledDate: '2027-01-05',
          description: 'Thermostat check',
        }),
      })
    );
    expect(schedRes.status).toBe(201);

    const completeRes = await patchMaintenance(
      new Request(`http://localhost/api/admin/equipment/maintenance/${RECORD_ID}`, {
        method: 'PATCH',
        body: JSON.stringify({
          action: 'COMPLETE',
          serviceDate: '2027-01-05',
          responsibleMemberId: null,
        }),
      }),
      { params: Promise.resolve({ recordId: RECORD_ID }) }
    );
    expect(completeRes.status).toBe(200);
    expect(mocks.rpc).toHaveBeenLastCalledWith(
      'rpc_update_maintenance_record',
      expect.objectContaining({
        p_responsible_member_id: null,
        p_clear_responsible_member_id: true,
      })
    );

    mocks.rpc.mockResolvedValueOnce({
      data: { id: EQUIPMENT_ID, name: 'Chiller', identifier: 'FRIDGE-01', purchaseDate: null, isActive: true },
      error: null,
    });
    const clearDateRes = await patchEquipment(
      new Request(`http://localhost/api/admin/equipment/${EQUIPMENT_ID}`, {
        method: 'PATCH',
        body: JSON.stringify({ purchaseDate: null }),
      }),
      { params: Promise.resolve({ equipmentId: EQUIPMENT_ID }) }
    );
    expect(clearDateRes.status).toBe(200);
    expect(mocks.rpc).toHaveBeenLastCalledWith(
      'rpc_save_equipment',
      expect.objectContaining({
        p_purchase_date: null,
        p_clear_purchase_date: true,
      })
    );
  });
});
