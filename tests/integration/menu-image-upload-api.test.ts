import { randomUUID } from 'node:crypto';
import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ access: vi.fn(), upload: vi.fn(), remove: vi.fn() }));
vi.mock('@/lib/auth/session', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth/session')>()),
  requireRestaurantAccess: mocks.access,
}));
vi.mock('@/services/menu/images', () => ({ uploadMenuImage: mocks.upload, removeUnusedMenuImages: mocks.remove }));

import { DELETE, POST } from '@/app/api/admin/menu/upload/route';
import { AuthError } from '@/lib/auth/session';
import { PERMISSIONS } from '@/lib/permissions/rbac';

const actor = { restaurantId: 'restaurant-1', userId: 'user-1', role: 'MANAGER' };
const url = 'http://localhost/api/admin/menu/upload';
const sendFile = (bytes: number, headers?: HeadersInit) => {
  const form = new FormData();
  form.append('file', new File([new Uint8Array(bytes)], 'dish.jpg', { type: 'image/jpeg' }));
  return new Request(url, { method: 'POST', body: form, headers });
};
const discard = (body: unknown) => new Request(url, { method: 'DELETE', body: JSON.stringify(body) });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.access.mockResolvedValue(actor);
  mocks.upload.mockResolvedValue({ id: 'i', url: 'u', cardUrl: 'c' });
});

it('needs a manager with the menu permission', async () => {
  mocks.access.mockRejectedValue(new AuthError('Forbidden', 403));
  expect((await POST(sendFile(10))).status).toBe(403);
  expect((await DELETE(discard({ imageIds: [randomUUID()] }))).status).toBe(403);
  expect(mocks.access).toHaveBeenCalledWith(['OWNER', 'MANAGER'], PERMISSIONS.MENU_MANAGE);
  expect(mocks.upload).not.toHaveBeenCalled();
  expect(mocks.remove).not.toHaveBeenCalled();
});

it('hands the bytes to the service', async () => {
  const response = await POST(sendFile(10));
  expect(await response.json()).toEqual({ id: 'i', url: 'u', cardUrl: 'c' });
  expect(mocks.upload).toHaveBeenCalledWith(actor, Buffer.alloc(10));
});

it('rejects a missing or oversized file', async () => {
  expect((await POST(new Request(url, { method: 'POST', body: new FormData() }))).status).toBe(400);
  expect((await POST(new Request(url, { method: 'POST', body: 'x' }))).status).toBe(400);
  expect((await POST(sendFile(5 * 1024 * 1024 + 1))).status).toBe(413);
  expect((await POST(sendFile(10, { 'content-length': '99999999' }))).status).toBe(413);
  expect(mocks.upload).not.toHaveBeenCalled();
});

it('discards by id, inside the own restaurant only', async () => {
  const imageIds = [randomUUID()];
  expect((await DELETE(discard({ imageIds, restaurantId: 'other' }))).status).toBe(204);
  expect(mocks.remove).toHaveBeenCalledWith('restaurant-1', imageIds);
  expect((await DELETE(discard({ imageIds: ['../x'] }))).status).toBe(400);
});
