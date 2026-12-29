import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireRestaurantAccess: vi.fn(),
  getCustomerMenuCatalog: vi.fn(),
  getPublicRestaurantBySlug: vi.fn(),
  getValidatedDiningContext: vi.fn(),
  createMenuItem: vi.fn(),
  updateMenuItem: vi.fn(),
  archiveMenuItem: vi.fn(),
  listAdminMenuAndCategories: vi.fn(),
}));

vi.mock('next/server', () => ({
  NextResponse: {
    json: (body: unknown, init?: { status?: number }) =>
      new Response(JSON.stringify(body), {
        status: init?.status ?? 200,
        headers: { 'Content-Type': 'application/json' },
      }),
  },
}));

vi.mock('@/lib/auth/session', () => {
  class AuthError extends Error {
    readonly statusCode: number;
    constructor(message: string, statusCode = 401) {
      super(message);
      this.name = 'AuthError';
      this.statusCode = statusCode;
    }
  }
  return { AuthError, requireRestaurantAccess: mocks.requireRestaurantAccess };
});

vi.mock('@/services/menu', () => ({
  getCustomerMenuCatalog: mocks.getCustomerMenuCatalog,
  createMenuItem: mocks.createMenuItem,
  updateMenuItem: mocks.updateMenuItem,
  archiveMenuItem: mocks.archiveMenuItem,
  listAdminMenuAndCategories: mocks.listAdminMenuAndCategories,
}));

vi.mock('@/services/restaurants', () => ({
  getPublicRestaurantBySlug: mocks.getPublicRestaurantBySlug,
}));

vi.mock('@/services/tables', () => ({
  getValidatedDiningContext: mocks.getValidatedDiningContext,
}));

import { AuthError } from '@/lib/auth/session';
import { DomainError } from '@/lib/errors';
import { PERMISSIONS } from '@/lib/permissions/rbac';
import { GET as customerMenu } from '@/app/api/customer/menu/route';
import {
  GET as adminMenu,
  POST as createAdminMenuItem,
} from '@/app/api/admin/menu/route';
import {
  DELETE as deleteAdminMenuItem,
  PATCH as patchAdminMenuItem,
} from '@/app/api/admin/menu/[itemId]/route';

const actor = (role: string, restaurantId = 'rest-1') => ({
  memberId: 'member-1',
  restaurantId,
  restaurantSlug: 'spice-route',
  restaurantName: 'Spice Route',
  userId: 'user-1',
  fullName: 'Manager User',
  email: 'manager@example.com',
  role,
  status: 'ACTIVE',
  permissions: [],
  authMethod: 'SUPABASE' as const,
});

const req = (path: string, init?: RequestInit) =>
  new Request(`http://localhost${path}`, init);

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('allergen and dietary tag API access control and representation', () => {
  it('includes dietaryTags and allergenDeclaration in customer menu responses scoped to active restaurant', async () => {
    mocks.getValidatedDiningContext.mockResolvedValue({
      restaurant: { id: 'rest-9', name: 'Spice Route' },
      table: { id: 't1', tableNumber: '1' },
      session: { id: 's1' },
    });
    mocks.getCustomerMenuCatalog.mockResolvedValue({
      categories: [{ id: 'cat-1', restaurantId: 'rest-9', name: 'Starters' }],
      items: [
        {
          id: 'item-1',
          restaurantId: 'rest-9',
          name: 'Paneer Tikka',
          dietaryTags: ['GLUTEN_FREE'],
          allergenDeclaration: {
            contains: ['DAIRY'],
            mayContain: ['TREE_NUTS'],
            reviewed: true,
            notes: 'Shared grill.',
          },
        },
        {
          id: 'item-2',
          restaurantId: 'rest-9',
          name: 'Mystery Soup',
          dietaryTags: [],
          allergenDeclaration: null,
        },
      ],
    });

    const res = await customerMenu(req('/api/customer/menu?slug=other-tenant'));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(mocks.getCustomerMenuCatalog).toHaveBeenCalledWith('rest-9');
    expect(body.items[0].dietaryTags).toEqual(['GLUTEN_FREE']);
    expect(body.items[0].allergenDeclaration).toEqual({
      contains: ['DAIRY'],
      mayContain: ['TREE_NUTS'],
      reviewed: true,
      notes: 'Shared grill.',
    });
    expect(body.items[1].allergenDeclaration).toBeNull();
  });

  it('requires OWNER/MANAGER + MENU_MANAGE for PATCH allergen edits and passes actor for tenant scoping', async () => {
    const manager = actor('MANAGER', 'rest-42');
    mocks.requireRestaurantAccess.mockResolvedValueOnce(manager);
    mocks.updateMenuItem.mockResolvedValueOnce({
      id: 'item-7',
      restaurantId: 'rest-42',
      dietaryTags: ['DAIRY_FREE'],
      allergenDeclaration: {
        contains: ['SOY'],
        mayContain: ['SESAME'],
        reviewed: true,
        notes: null,
      },
    });

    const payload = {
      restaurantId: 'rest-other',
      dietaryTags: ['DAIRY_FREE'],
      allergenDeclaration: {
        contains: ['SOY'],
        mayContain: ['SESAME'],
        reviewed: true,
      },
    };
    const res = await patchAdminMenuItem(
      req('/api/admin/menu/item-7', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      }),
      { params: Promise.resolve({ itemId: 'item-7' }) }
    );
    expect(res.status).toBe(200);
    expect(mocks.requireRestaurantAccess).toHaveBeenCalledWith(
      ['OWNER', 'MANAGER'],
      PERMISSIONS.MENU_MANAGE
    );
    expect(mocks.updateMenuItem).toHaveBeenCalledWith(manager, 'item-7', payload, null);
  });

  it('rejects unauthenticated and unauthorized roles on menu allergen mutations', async () => {
    mocks.requireRestaurantAccess.mockRejectedValueOnce(
      new AuthError('Authentication required.', 401)
    );
    const unauth = await patchAdminMenuItem(
      req('/api/admin/menu/item-7', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ allergenDeclaration: null }),
      }),
      { params: Promise.resolve({ itemId: 'item-7' }) }
    );
    expect(unauth.status).toBe(401);
    expect(mocks.updateMenuItem).not.toHaveBeenCalled();

    mocks.requireRestaurantAccess.mockRejectedValueOnce(
      new AuthError('Insufficient permission.', 403)
    );
    const forbidden = await patchAdminMenuItem(
      req('/api/admin/menu/item-7', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dietaryTags: ['HALAL'] }),
      }),
      { params: Promise.resolve({ itemId: 'item-7' }) }
    );
    expect(forbidden.status).toBe(403);
    expect(mocks.updateMenuItem).not.toHaveBeenCalled();

    mocks.requireRestaurantAccess.mockRejectedValueOnce(
      new AuthError('Insufficient permission.', 403)
    );
    const forbiddenGet = await adminMenu();
    expect(forbiddenGet.status).toBe(403);

    mocks.requireRestaurantAccess.mockRejectedValueOnce(
      new AuthError('Insufficient permission.', 403)
    );
    const forbiddenDelete = await deleteAdminMenuItem(
      req('/api/admin/menu/item-7', { method: 'DELETE' }),
      { params: Promise.resolve({ itemId: 'item-7' }) }
    );
    expect(forbiddenDelete.status).toBe(403);
  });

  it('surfaces allergen validation conflicts with HTTP 400', async () => {
    mocks.requireRestaurantAccess.mockResolvedValueOnce(actor('OWNER'));
    mocks.createMenuItem.mockRejectedValueOnce(
      new DomainError(
        'Gluten-free cannot be selected when the item is declared to contain Gluten.',
        400
      )
    );

    const res = await createAdminMenuItem(
      req('/api/admin/menu', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          dietaryTags: ['GLUTEN_FREE'],
          allergenDeclaration: { contains: ['GLUTEN'], mayContain: [], reviewed: true },
        }),
      })
    );
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/Gluten-free/);
  });
});
