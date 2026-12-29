import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  access: vi.fn(),
  create: vi.fn(),
  list: vi.fn(),
  get: vi.fn(),
  update: vi.fn(),
}));
vi.mock('@/lib/auth/session', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth/session')>()),
  requireRestaurantAccess: mocks.access,
}));
vi.mock('@/services/inventory/stocktakes', () => ({
  createStocktake: mocks.create,
  listStocktakes: mocks.list,
  getStocktake: mocks.get,
  updateStocktake: mocks.update,
}));

import { GET as getOne, PATCH } from '@/app/api/admin/inventory/stocktakes/[stocktakeId]/route';
import { GET, POST } from '@/app/api/admin/inventory/stocktakes/route';
import { AuthError } from '@/lib/auth/session';
import { PERMISSIONS } from '@/lib/permissions/rbac';

const id: string = randomUUID();
const actor = { restaurantId: 'restaurant-1', userId: 'user-1', role: 'MANAGER' };
const context = (stocktakeId = id) => ({ params: Promise.resolve({ stocktakeId }) });
const send = (body: unknown) =>
  new Request('http://localhost/api', { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.access.mockResolvedValue(actor);
  mocks.create.mockResolvedValue({ id, replayed: false });
  mocks.list.mockResolvedValue([]);
  mocks.get.mockResolvedValue({ id });
  mocks.update.mockResolvedValue({ id });
});

it('lets only owners and managers with the right permission in', async () => {
  mocks.access.mockRejectedValue(new AuthError('Forbidden', 403));
  const responses = [await GET(), await getOne(send({}), context()), await POST(send({})), await PATCH(send({}), context())];
  expect(responses.map((r) => r.status)).toEqual([403, 403, 403, 403]);
  expect(mocks.access.mock.calls).toEqual(
    [PERMISSIONS.INVENTORY_VIEW, PERMISSIONS.INVENTORY_VIEW, PERMISSIONS.INVENTORY_MANAGE, PERMISSIONS.INVENTORY_MANAGE].map(
      (permission) => [['OWNER', 'MANAGER'], permission]
    )
  );
  for (const service of [mocks.create, mocks.list, mocks.get, mocks.update]) expect(service).not.toHaveBeenCalled();
});

describe('starting', () => {
  it('takes the restaurant from the session and answers 200 for a retry', async () => {
    const requestId = randomUUID();
    expect((await POST(send({ requestId, restaurantId: 'someone-else' }))).status).toBe(201);
    expect(mocks.create).toHaveBeenCalledWith(actor, { requestId }, null);
    mocks.create.mockResolvedValue({ id, replayed: true });
    expect((await POST(send({ requestId }))).status).toBe(200);
  });

  it.each(['not json', {}, { requestId: 'x' }, { requestId: randomUUID(), ingredientIds: [] }])(
    'rejects %j',
    async (body) => {
      expect((await POST(send(body))).status).toBe(400);
      expect(mocks.create).not.toHaveBeenCalled();
    }
  );
});

describe('changing', () => {
  const count = (countedQuantity: unknown) => ({
    action: 'SAVE_COUNTS',
    counts: [{ lineId: randomUUID(), expectedVersion: 1, countedQuantity }],
  });

  it('accepts a cleared count and treats a missing confirmation as no', async () => {
    expect((await PATCH(send(count(null)), context())).status).toBe(200);
    expect((await PATCH(send({ action: 'POST', expectedVersion: 3 }), context())).status).toBe(200);
    expect(mocks.update).toHaveBeenLastCalledWith(
      actor, id, { action: 'POST', expectedVersion: 3, confirmMaterialVariances: false }, null
    );
  });

  it('rejects bad counts, repeated lines and missing versions', async () => {
    const line = { lineId: randomUUID(), expectedVersion: 1 };
    for (const body of [
      count(-1),
      count(1.0001),
      count('5'),
      { action: 'SAVE_COUNTS', counts: [] },
      { action: 'SAVE_COUNTS', counts: [line] },
      { action: 'SAVE_COUNTS', counts: [{ ...line, note: 'a' }, { ...line, note: 'b' }] },
      { action: 'POST' },
      { action: 'DELETE', expectedVersion: 1 },
    ]) {
      expect((await PATCH(send(body), context())).status).toBe(400);
    }
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it('answers 404 for an id that is not one', async () => {
    expect((await getOne(send({}), context('nope'))).status).toBe(404);
  });
});
