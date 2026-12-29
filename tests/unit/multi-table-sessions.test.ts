import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActiveMembershipContext } from '@/lib/auth/session';

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
}));

vi.mock('@/lib/db', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/db')>();
  return {
    ...actual,
    requireSupabaseDb: () => ({
      rpc: mocks.rpc,
    }),
  };
});

import {
  attachTableToSession,
  closeTableSession,
  detachTableFromSession,
} from '@/services/tables';

const managerActor: ActiveMembershipContext = {
  userId: '11111111-1111-4111-8111-111111111111',
  memberId: '22222222-2222-4222-8222-222222222222',
  restaurantId: '33333333-3333-4333-8333-333333333333',
  restaurantSlug: 'spice-bistro',
  restaurantName: 'Spice Bistro',
  fullName: 'Test Manager',
  email: 'manager@spicebistro.test',
  role: 'MANAGER',
  status: 'ACTIVE',
  authMethod: 'SUPABASE',
  permissions: ['TABLES_MANAGE'],
};

const kitchenActor: ActiveMembershipContext = {
  ...managerActor,
  role: 'KITCHEN',
  permissions: [],
};

describe('Multi-Table Dining Sessions (#121)', () => {
  beforeEach(() => {
    mocks.rpc.mockReset();
  });

  it('attaches an available table to an active session', async () => {
    const row = {
      id: '44444444-4444-4444-8444-444444444444',
      restaurant_id: managerActor.restaurantId,
      table_session_id: '55555555-5555-4555-8555-555555555555',
      table_id: '66666666-6666-4666-8666-666666666666',
      is_primary: false,
      assigned_at: new Date().toISOString(),
      assigned_by: managerActor.userId,
      detached_at: null,
      detached_by: null,
    };
    mocks.rpc.mockResolvedValueOnce({ data: row, error: null });

    const res = await attachTableToSession(
      managerActor,
      '55555555-5555-4555-8555-555555555555',
      { tableId: '66666666-6666-4666-8666-666666666666' }
    );
    expect(res.tableId).toBe('66666666-6666-4666-8666-666666666666');
    expect(res.isPrimary).toBe(false);
    expect(mocks.rpc).toHaveBeenCalledWith('rpc_attach_table_to_session', {
      p_restaurant_id: managerActor.restaurantId,
      p_session_id: '55555555-5555-4555-8555-555555555555',
      p_table_id: '66666666-6666-4666-8666-666666666666',
      p_actor_user_id: managerActor.userId,
    });
  });

  it('rejects unauthorized roles from attaching or detaching tables', async () => {
    await expect(
      attachTableToSession(kitchenActor, '55555555-5555-4555-8555-555555555555', {
        tableId: '66666666-6666-4666-8666-666666666666',
      })
    ).rejects.toThrow('Missing permission to combine restaurant tables.');

    await expect(
      detachTableFromSession(
        kitchenActor,
        '55555555-5555-4555-8555-555555555555',
        '66666666-6666-4666-8666-666666666666'
      )
    ).rejects.toThrow('Missing permission to detach restaurant tables.');
  });

  it('maps occupied table conflict to 409 DomainError', async () => {
    mocks.rpc.mockResolvedValueOnce({
      data: null,
      error: { message: 'Table is already occupied by another active dining session.' },
    });

    await expect(
      attachTableToSession(managerActor, '55555555-5555-4555-8555-555555555555', {
        tableId: '66666666-6666-4666-8666-666666666666',
      })
    ).rejects.toMatchObject({ statusCode: 409 });
  });

  it('maps unpaid order or primary table detachment error to 409 DomainError', async () => {
    mocks.rpc.mockResolvedValueOnce({
      data: null,
      error: { message: 'Cannot detach table while the combined session has active or unpaid orders.' },
    });

    await expect(
      detachTableFromSession(
        managerActor,
        '55555555-5555-4555-8555-555555555555',
        '66666666-6666-4666-8666-666666666666'
      )
    ).rejects.toMatchObject({ statusCode: 409 });
  });

  it('releases all linked tables when closing a session', async () => {
    const closedSessionRow = {
      id: '55555555-5555-4555-8555-555555555555',
      restaurant_id: managerActor.restaurantId,
      table_id: '66666666-6666-4666-8666-666666666666',
      status: 'CLOSED',
      opened_at: new Date().toISOString(),
      closed_at: new Date().toISOString(),
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    mocks.rpc
      .mockResolvedValueOnce({ data: closedSessionRow, error: null })
      .mockResolvedValueOnce({ data: 2, error: null });

    const closed = await closeTableSession(managerActor, '55555555-5555-4555-8555-555555555555');
    expect(closed.status).toBe('CLOSED');
    expect(mocks.rpc).toHaveBeenCalledWith('rpc_release_session_tables', {
      p_restaurant_id: managerActor.restaurantId,
      p_session_id: '55555555-5555-4555-8555-555555555555',
      p_actor_user_id: managerActor.userId,
    });
  });
});
