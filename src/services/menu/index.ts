import 'server-only';
import type { ActiveMembershipContext } from '@/lib/auth/session';
import { requireSupabaseDb, unwrapData, unwrapList, unwrapMaybe, unwrapVoid } from '@/lib/db';
import { DomainError } from '@/lib/errors';
import { mapCategory, mapCustomization, mapMenuItem } from '@/lib/supabase/mappers';
import { menuImageId } from '@/lib/menu-images';
import { getMenuAvailability } from '@/services/menu/availability';
import { removeUnusedMenuImages } from '@/services/menu/images';
import {
  menuCategorySchema,
  menuItemArchiveSchema,
  menuItemSchema,
  menuItemUpdateSchema,
  reorderCategoriesSchema,
} from '@/lib/validations/schemas';
import {
  buildMenuItemConflictError,
  computeNextUpdatedAt,
  isTimestampStrictlyNewer,
} from '@/services/menu/concurrency';
import type {
  DbMenuCategoryRow,
  DbMenuItemCustomizationRow,
  DbMenuItemRow,
  MenuItemCustomizationModel,
} from '@/types/database';

export async function getCustomerMenuCatalog(restaurantId: string) {
  const db = requireSupabaseDb();

  const [categoryRows, itemRows] = await Promise.all([
    unwrapList(
      await db
        .from('menu_categories')
        .select('*')
        .eq('restaurant_id', restaurantId)
        .eq('is_active', true)
        .is('archived_at', null)
        .order('display_order', { ascending: true })
        .order('name', { ascending: true })
        .returns<DbMenuCategoryRow[]>(),
      'getCustomerMenuCategories'
    ),
    unwrapList(
      await db
        .from('menu_items')
        .select('*')
        .eq('restaurant_id', restaurantId)
        .eq('is_archived', false)
        .order('name', { ascending: true })
        .returns<DbMenuItemRow[]>(),
      'getCustomerMenuItems'
    ),
  ]);

  const itemIds = itemRows.map((i) => i.id);
  const custRows =
    itemIds.length > 0
      ? unwrapList(
          await db
            .from('menu_item_customizations')
            .select('*')
            .eq('restaurant_id', restaurantId)
            .in('menu_item_id', itemIds)
            .order('display_order', { ascending: true })
            .order('name', { ascending: true })
            .returns<DbMenuItemCustomizationRow[]>(),
          'getCustomerMenuCustomizations'
        )
      : [];

  const restaurantRow = unwrapMaybe(
    await db.from('restaurants').select('timezone').eq('id', restaurantId)
      .maybeSingle<{ timezone: string }>(),
    'customerMenuTimezone'
  );
  const restaurantTimezone = restaurantRow?.timezone ?? 'UTC';
  const evaluatedAt = new Date();

  const custByItem = new Map<string, MenuItemCustomizationModel[]>();
  for (const row of custRows) {
    const mapped = mapCustomization(row);
    const arr = custByItem.get(mapped.menuItemId) ?? [];
    arr.push(mapped);
    custByItem.set(mapped.menuItemId, arr);
  }

  return {
    categories: categoryRows.map(mapCategory),
    items: itemRows.map((row) => {
      const item = mapMenuItem(row);
      const availability = getMenuAvailability({
        isArchived: item.isArchived,
        isAvailable: item.isAvailable,
        schedule: item.availabilityWindows,
        timeZone: restaurantTimezone,
        now: evaluatedAt,
      });
      return {
        ...item,
        isAvailable: availability.available,
        availabilityReason: availability.reason,
        customizations: custByItem.get(item.id) ?? [],
      };
    }),
  };
}

export async function listAdminMenuAndCategories(restaurantId: string) {
  const db = requireSupabaseDb();

  const [categoryRows, itemRows] = await Promise.all([
    unwrapList(
      await db
        .from('menu_categories')
        .select('*')
        .eq('restaurant_id', restaurantId)
        .is('archived_at', null)
        .order('display_order', { ascending: true })
        .order('name', { ascending: true })
        .returns<DbMenuCategoryRow[]>(),
      'listAdminCategories'
    ),
    unwrapList(
      await db
        .from('menu_items')
        .select('*')
        .eq('restaurant_id', restaurantId)
        .eq('is_archived', false)
        .order('name', { ascending: true })
        .returns<DbMenuItemRow[]>(),
      'listAdminMenuItems'
    ),
  ]);

  const itemIds = itemRows.map((i) => i.id);
  const custRows =
    itemIds.length > 0
      ? unwrapList(
          await db
            .from('menu_item_customizations')
            .select('*')
            .eq('restaurant_id', restaurantId)
            .in('menu_item_id', itemIds)
            .order('display_order', { ascending: true })
            .order('name', { ascending: true })
            .returns<DbMenuItemCustomizationRow[]>(),
          'listAdminMenuCustomizations'
        )
      : [];

  const custByItem = new Map<string, MenuItemCustomizationModel[]>();
  for (const row of custRows) {
    const mapped = mapCustomization(row);
    const arr = custByItem.get(mapped.menuItemId) ?? [];
    arr.push(mapped);
    custByItem.set(mapped.menuItemId, arr);
  }

  return {
    categories: categoryRows.map(mapCategory),
    items: itemRows.map((row) => {
      const item = mapMenuItem(row);
      return {
        ...item,
        customizations: custByItem.get(item.id) ?? [],
      };
    }),
  };
}

export async function createMenuCategory(
  actor: ActiveMembershipContext,
  rawInput: unknown,
  ipAddress?: string | null
) {
  const parsed = menuCategorySchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new DomainError(parsed.error.issues[0]?.message || 'Invalid category data', 400);
  }
  const input = parsed.data;
  const db = requireSupabaseDb();

  const createdRow = unwrapData<DbMenuCategoryRow>(
    await db
      .from('menu_categories')
      .insert({
        restaurant_id: actor.restaurantId,
        name: input.name,
        description: input.description || null,
        display_order: input.displayOrder,
        is_active: input.isActive,
      })
      .select('*')
      .single<DbMenuCategoryRow>(),
    'createMenuCategory'
  );

  unwrapVoid(
    await db.from('staff_audit_logs').insert({
      restaurant_id: actor.restaurantId,
      actor_user_id: actor.userId,
      actor_member_id: actor.memberId,
      action: 'MENU_CATEGORY_CREATED',
      entity_type: 'menu_category',
      entity_id: createdRow.id,
      metadata: { name: createdRow.name },
      ip_address: ipAddress ?? null,
    }),
    'createMenuCategoryAudit'
  );

  return mapCategory(createdRow);
}

export async function updateMenuCategory(
  actor: ActiveMembershipContext,
  categoryId: string,
  rawInput: unknown,
  ipAddress?: string | null
) {
  const parsed = menuCategorySchema.partial().safeParse(rawInput);
  if (!parsed.success) {
    throw new DomainError(parsed.error.issues[0]?.message || 'Invalid category update', 400);
  }
  const input = parsed.data;
  const db = requireSupabaseDb();

  const existing = unwrapMaybe(
    await db
      .from('menu_categories')
      .select('*')
      .eq('id', categoryId)
      .eq('restaurant_id', actor.restaurantId)
      .is('archived_at', null)
      .maybeSingle<DbMenuCategoryRow>(),
    'findCategoryForUpdate'
  );

  if (!existing) {
    throw new DomainError('Category not found.', 404);
  }

  const updatedRow = unwrapData<DbMenuCategoryRow>(
    await db
      .from('menu_categories')
      .update({
        name: input.name ?? existing.name,
        description:
          input.description !== undefined ? input.description || null : existing.description,
        display_order: input.displayOrder ?? existing.display_order,
        is_active: input.isActive ?? existing.is_active,
        updated_at: new Date().toISOString(),
      })
      .eq('id', existing.id)
      .select('*')
      .single<DbMenuCategoryRow>(),
    'updateMenuCategory'
  );

  unwrapVoid(
    await db.from('staff_audit_logs').insert({
      restaurant_id: actor.restaurantId,
      actor_user_id: actor.userId,
      actor_member_id: actor.memberId,
      action: 'MENU_CATEGORY_UPDATED',
      entity_type: 'menu_category',
      entity_id: existing.id,
      metadata: input as Record<string, unknown>,
      ip_address: ipAddress ?? null,
    }),
    'updateMenuCategoryAudit'
  );

  return mapCategory(updatedRow);
}

export async function reorderMenuCategories(
  actor: ActiveMembershipContext,
  rawInput: unknown
) {
  const parsed = reorderCategoriesSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new DomainError(parsed.error.issues[0]?.message || 'Invalid category order', 400);
  }
  const db = requireSupabaseDb();

  unwrapVoid(
    await db.rpc('rpc_reorder_menu_categories', {
      p_restaurant_id: actor.restaurantId,
      p_ordered_ids: parsed.data.orderedIds,
    }),
    'rpc_reorder_menu_categories'
  );
}

export async function archiveMenuCategory(
  actor: ActiveMembershipContext,
  categoryId: string,
  ipAddress?: string | null
) {
  const db = requireSupabaseDb();

  const existing = unwrapMaybe(
    await db
      .from('menu_categories')
      .select('*')
      .eq('id', categoryId)
      .eq('restaurant_id', actor.restaurantId)
      .is('archived_at', null)
      .maybeSingle<DbMenuCategoryRow>(),
    'findCategoryToArchive'
  );

  if (!existing) {
    throw new DomainError('Category not found.', 404);
  }

  const activeItems = unwrapList(
    await db
      .from('menu_items')
      .select('id')
      .eq('category_id', existing.id)
      .eq('restaurant_id', actor.restaurantId)
      .eq('is_archived', false)
      .limit(1)
      .returns<Array<{ id: string }>>(),
    'checkCategoryActiveItems'
  );

  if (activeItems.length > 0) {
    throw new DomainError(
      'Move or archive all active dishes in this category before archiving it.',
      409
    );
  }

  const nowIso = new Date().toISOString();
  const archivedRow = unwrapData<DbMenuCategoryRow>(
    await db
      .from('menu_categories')
      .update({ is_active: false, archived_at: nowIso, updated_at: nowIso })
      .eq('id', existing.id)
      .select('*')
      .single<DbMenuCategoryRow>(),
    'archiveMenuCategory'
  );

  unwrapVoid(
    await db.from('staff_audit_logs').insert({
      restaurant_id: actor.restaurantId,
      actor_user_id: actor.userId,
      actor_member_id: actor.memberId,
      action: 'MENU_CATEGORY_ARCHIVED',
      entity_type: 'menu_category',
      entity_id: existing.id,
      ip_address: ipAddress ?? null,
    }),
    'archiveMenuCategoryAudit'
  );

  return mapCategory(archivedRow);
}

export async function createMenuItem(
  actor: ActiveMembershipContext,
  rawInput: unknown,
  ipAddress?: string | null
) {
  const parsed = menuItemSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new DomainError(parsed.error.issues[0]?.message || 'Invalid menu item data', 400);
  }
  const input = parsed.data;
  const db = requireSupabaseDb();

  const rpcRes = unwrapData<{
    item: DbMenuItemRow;
    customizations: DbMenuItemCustomizationRow[];
  }>(
    await db.rpc('rpc_create_menu_item', {
      p_restaurant_id: actor.restaurantId,
      p_actor_user_id: actor.userId,
      p_actor_member_id: actor.memberId,
      p_category_id: input.categoryId,
      p_name: input.name,
      p_description: input.description || null,
      p_price_paise: input.pricePaise,
      p_image_url: input.imageUrl || null,
      p_dietary_type: input.dietaryType,
      p_prep_time_minutes: input.prepTimeMinutes,
      // Fail closed while the separate schedule write is pending. If it fails,
      // the new dish remains unavailable instead of becoming unrestricted.
      p_is_available: input.availabilityWindows !== undefined ? false : input.isAvailable,
      p_is_popular: input.isPopular,
      p_is_recommended: input.isRecommended,
      p_customizations: input.customizations ?? [],
      p_ip_address: ipAddress ?? null,
    }),
    'rpc_create_menu_item'
  );

  let createdUpdatedAt = rpcRes.item.updated_at;
  if (input.availabilityWindows !== undefined) {
    const availabilityUpdated = unwrapData<Pick<DbMenuItemRow, 'updated_at'>>(
      await db.from('menu_items').update({
        availability_windows: input.availabilityWindows,
        is_available: input.isAvailable,
        updated_at: computeNextUpdatedAt(rpcRes.item.updated_at),
      })
        .eq('restaurant_id', actor.restaurantId).eq('id', rpcRes.item.id)
        .select('updated_at').single<Pick<DbMenuItemRow, 'updated_at'>>(),
      'setCreatedMenuAvailability'
    );
    createdUpdatedAt = availabilityUpdated.updated_at;
  }

  return {
    ...mapMenuItem({
      ...rpcRes.item,
      is_available: input.isAvailable,
      availability_windows: input.availabilityWindows ?? null,
      updated_at: createdUpdatedAt,
    }),
    customizations: (rpcRes.customizations ?? []).map(mapCustomization),
  };
}

async function fetchActiveMenuItemWithCustomizations(
  db: ReturnType<typeof requireSupabaseDb>,
  restaurantId: string,
  itemId: string
) {
  const row = unwrapMaybe(
    await db
      .from('menu_items')
      .select('*')
      .eq('restaurant_id', restaurantId)
      .eq('id', itemId)
      .eq('is_archived', false)
      .maybeSingle<DbMenuItemRow>(),
    'fetchActiveMenuItem'
  );
  if (!row) return null;

  const custRows = unwrapList(
    await db
      .from('menu_item_customizations')
      .select('*')
      .eq('restaurant_id', restaurantId)
      .eq('menu_item_id', itemId)
      .order('display_order', { ascending: true })
      .order('name', { ascending: true })
      .returns<DbMenuItemCustomizationRow[]>(),
    'fetchActiveMenuItemCustomizations'
  );

  return {
    ...mapMenuItem(row),
    customizations: custRows.map(mapCustomization),
  };
}

async function assertActiveMenuCategory(
  db: ReturnType<typeof requireSupabaseDb>,
  restaurantId: string,
  categoryId: string
) {
  const category = unwrapMaybe(
    await db
      .from('menu_categories')
      .select('id')
      .eq('id', categoryId)
      .eq('restaurant_id', restaurantId)
      .is('archived_at', null)
      .maybeSingle<{ id: string }>(),
    'assertActiveMenuCategory'
  );
  if (!category) {
    throw new DomainError('Target category not found.', 404);
  }
}

export async function updateMenuItem(
  actor: ActiveMembershipContext,
  itemId: string,
  rawInput: unknown,
  ipAddress?: string | null
) {
  const parsed = menuItemUpdateSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new DomainError(parsed.error.issues[0]?.message || 'Invalid menu item update', 400);
  }
  const input = parsed.data;
  const db = requireSupabaseDb();
  const previousImage =
    input.imageUrl === undefined
      ? null
      : unwrapMaybe(
          await db
            .from('menu_items')
            .select('image_url')
            .eq('restaurant_id', actor.restaurantId)
            .eq('id', itemId)
            .maybeSingle<Pick<DbMenuItemRow, 'image_url'>>(),
          'previousMenuItemImage'
        )?.image_url;

  // When no customization replacement is requested and an expectedUpdatedAt token
  // is supplied, execute a single atomic conditional UPDATE inside PostgreSQL so
  // concurrent edits cannot silently overwrite each other.
  if (input.expectedUpdatedAt !== undefined && input.customizations === undefined) {
    if (input.categoryId !== undefined) {
      await assertActiveMenuCategory(db, actor.restaurantId, input.categoryId);
    }

    const updates: Record<string, unknown> = {
      updated_at: computeNextUpdatedAt(input.expectedUpdatedAt),
    };
    if (input.categoryId !== undefined) updates.category_id = input.categoryId;
    if (input.name !== undefined) updates.name = input.name;
    if (input.description !== undefined) updates.description = input.description || null;
    if (input.pricePaise !== undefined) updates.price_paise = input.pricePaise;
    if (input.imageUrl !== undefined) updates.image_url = input.imageUrl || null;
    if (input.dietaryType !== undefined) updates.dietary_type = input.dietaryType;
    if (input.prepTimeMinutes !== undefined) updates.prep_time_minutes = input.prepTimeMinutes;
    if (input.isAvailable !== undefined) updates.is_available = input.isAvailable;
    if (input.isPopular !== undefined) updates.is_popular = input.isPopular;
    if (input.isRecommended !== undefined) updates.is_recommended = input.isRecommended;
    if (input.availabilityWindows !== undefined) {
      updates.availability_windows = input.availabilityWindows;
    }

    const updatedRow = unwrapMaybe(
      await db
        .from('menu_items')
        .update(updates)
        .eq('restaurant_id', actor.restaurantId)
        .eq('id', itemId)
        .eq('is_archived', false)
        .eq('updated_at', input.expectedUpdatedAt)
        .select('*')
        .maybeSingle<DbMenuItemRow>(),
      'updateMenuItemWithConcurrencyGuard'
    );

    if (!updatedRow) {
      const current = await fetchActiveMenuItemWithCustomizations(db, actor.restaurantId, itemId);
      if (!current) {
        throw new DomainError('Menu item not found.', 404);
      }
      throw buildMenuItemConflictError({
        expectedUpdatedAt: input.expectedUpdatedAt,
        currentUpdatedAt: current.updatedAt,
        currentItem: current as unknown as Record<string, unknown>,
      });
    }

    unwrapVoid(
      await db.from('staff_audit_logs').insert({
        restaurant_id: actor.restaurantId,
        actor_user_id: actor.userId,
        actor_member_id: actor.memberId,
        action: 'MENU_ITEM_UPDATED',
        entity_type: 'menu_item',
        entity_id: updatedRow.id,
        metadata: { name: updatedRow.name, isAvailable: updatedRow.is_available },
        ip_address: ipAddress ?? null,
      }),
      'updateMenuItemAudit'
    );

    const previousImageId = menuImageId(previousImage);
    if (previousImageId && previousImageId !== menuImageId(updatedRow.image_url)) {
      await removeUnusedMenuImages(actor.restaurantId, [previousImageId]);
    }

    const custRows = unwrapList(
      await db
        .from('menu_item_customizations')
        .select('*')
        .eq('restaurant_id', actor.restaurantId)
        .eq('menu_item_id', itemId)
        .order('display_order', { ascending: true })
        .order('name', { ascending: true })
        .returns<DbMenuItemCustomizationRow[]>(),
      'getUpdatedMenuItemCustomizations'
    );

    return {
      ...mapMenuItem(updatedRow),
      customizations: custRows.map(mapCustomization),
    };
  }

  let nextClaimAt: string | null = null;
  if (input.expectedUpdatedAt !== undefined) {
    if (input.categoryId !== undefined) {
      await assertActiveMenuCategory(db, actor.restaurantId, input.categoryId);
    }
    nextClaimAt = computeNextUpdatedAt(input.expectedUpdatedAt);
    const claimed = unwrapMaybe(
      await db
        .from('menu_items')
        .update({ updated_at: nextClaimAt })
        .eq('restaurant_id', actor.restaurantId)
        .eq('id', itemId)
        .eq('is_archived', false)
        .eq('updated_at', input.expectedUpdatedAt)
        .select('id')
        .maybeSingle<{ id: string }>(),
      'claimMenuItemVersion'
    );

    if (!claimed) {
      const current = await fetchActiveMenuItemWithCustomizations(db, actor.restaurantId, itemId);
      if (!current) {
        throw new DomainError('Menu item not found.', 404);
      }
      throw buildMenuItemConflictError({
        expectedUpdatedAt: input.expectedUpdatedAt,
        currentUpdatedAt: current.updatedAt,
        currentItem: current as unknown as Record<string, unknown>,
      });
    }
  }

  const rpcRes = unwrapData<{
    item: DbMenuItemRow;
    customizations: DbMenuItemCustomizationRow[];
  }>(
    await db.rpc('rpc_update_menu_item', {
      p_restaurant_id: actor.restaurantId,
      p_actor_user_id: actor.userId,
      p_actor_member_id: actor.memberId,
      p_item_id: itemId,
      p_category_id: input.categoryId ?? null,
      p_name: input.name ?? null,
      p_description: input.description !== undefined ? input.description || null : null,
      p_update_description: input.description !== undefined,
      p_price_paise: input.pricePaise ?? null,
      p_image_url: input.imageUrl !== undefined ? input.imageUrl || null : null,
      p_update_image_url: input.imageUrl !== undefined,
      p_dietary_type: input.dietaryType ?? null,
      p_prep_time_minutes: input.prepTimeMinutes ?? null,
      p_is_available: input.isAvailable ?? null,
      p_is_popular: input.isPopular ?? null,
      p_is_recommended: input.isRecommended ?? null,
      p_replace_customizations: input.customizations !== undefined,
      p_customizations: input.customizations ?? [],
      p_ip_address: ipAddress ?? null,
    }),
    'rpc_update_menu_item'
  );

  let availabilityWindows = rpcRes.item.availability_windows ?? null;
  let updatedAt = rpcRes.item.updated_at;
  if (input.availabilityWindows !== undefined) {
    const bumpedAt = nextClaimAt ?? computeNextUpdatedAt(rpcRes.item.updated_at);
    const updated = unwrapData<Pick<DbMenuItemRow, 'availability_windows' | 'updated_at'>>(
      await db.from('menu_items').update({
        availability_windows: input.availabilityWindows,
        updated_at: bumpedAt,
      })
        .eq('restaurant_id', actor.restaurantId).eq('id', itemId).eq('is_archived', false)
        .select('availability_windows, updated_at')
        .single<Pick<DbMenuItemRow, 'availability_windows' | 'updated_at'>>(),
      'updateMenuAvailability'
    );
    availabilityWindows = updated.availability_windows ?? null;
    updatedAt = updated.updated_at;
  } else if (
    input.expectedUpdatedAt !== undefined &&
    nextClaimAt !== null &&
    !isTimestampStrictlyNewer(updatedAt, input.expectedUpdatedAt)
  ) {
    const bumped = unwrapData<Pick<DbMenuItemRow, 'updated_at'>>(
      await db
        .from('menu_items')
        .update({ updated_at: nextClaimAt })
        .eq('restaurant_id', actor.restaurantId)
        .eq('id', itemId)
        .eq('is_archived', false)
        .select('updated_at')
        .single<Pick<DbMenuItemRow, 'updated_at'>>(),
      'bumpMenuItemUpdatedAt'
    );
    updatedAt = bumped.updated_at;
  }

  // Only after the dish is saved: a failed save must leave its picture in place.
  const previousImageId = menuImageId(previousImage);
  if (previousImageId && previousImageId !== menuImageId(rpcRes.item.image_url)) {
    await removeUnusedMenuImages(actor.restaurantId, [previousImageId]);
  }

  return {
    ...mapMenuItem({ ...rpcRes.item, availability_windows: availabilityWindows, updated_at: updatedAt }),
    customizations: (rpcRes.customizations ?? []).map(mapCustomization),
  };
}

export async function archiveMenuItem(
  actor: ActiveMembershipContext,
  itemId: string,
  ipAddress?: string | null,
  rawOptions?: unknown
) {
  const parsedOptions =
    rawOptions === undefined ? { success: true as const, data: {} } : menuItemArchiveSchema.safeParse(rawOptions);
  if (!parsedOptions.success) {
    throw new DomainError(parsedOptions.error.issues[0]?.message || 'Invalid archive request', 400);
  }
  const expectedUpdatedAt = parsedOptions.data.expectedUpdatedAt;
  const db = requireSupabaseDb();

  let archivedRow: DbMenuItemRow | null;
  if (expectedUpdatedAt !== undefined) {
    archivedRow = unwrapMaybe(
      await db
        .from('menu_items')
        .update({
          is_archived: true,
          is_available: false,
          updated_at: computeNextUpdatedAt(expectedUpdatedAt),
        })
        .eq('id', itemId)
        .eq('restaurant_id', actor.restaurantId)
        .eq('is_archived', false)
        .eq('updated_at', expectedUpdatedAt)
        .select('*')
        .maybeSingle<DbMenuItemRow>(),
      'archiveMenuItemWithConcurrencyGuard'
    );

    if (!archivedRow) {
      const current = await fetchActiveMenuItemWithCustomizations(db, actor.restaurantId, itemId);
      if (!current) {
        throw new DomainError('Menu item not found.', 404);
      }
      throw buildMenuItemConflictError({
        expectedUpdatedAt,
        currentUpdatedAt: current.updatedAt,
        currentItem: current as unknown as Record<string, unknown>,
        message:
          'This menu item was changed by another staff member before it could be archived. Refresh and try again.',
      });
    }
  } else {
    const existing = unwrapMaybe(
      await db
        .from('menu_items')
        .select('*')
        .eq('id', itemId)
        .eq('restaurant_id', actor.restaurantId)
        .eq('is_archived', false)
        .maybeSingle<DbMenuItemRow>(),
      'findMenuItemToArchive'
    );

    if (!existing) {
      throw new DomainError('Menu item not found.', 404);
    }

    archivedRow = unwrapData<DbMenuItemRow>(
      await db
        .from('menu_items')
        .update({
          is_archived: true,
          is_available: false,
          updated_at: computeNextUpdatedAt(existing.updated_at),
        })
        .eq('id', existing.id)
        .eq('restaurant_id', actor.restaurantId)
        .eq('is_archived', false)
        .select('*')
        .single<DbMenuItemRow>(),
      'archiveMenuItem'
    );
  }

  unwrapVoid(
    await db.from('staff_audit_logs').insert({
      restaurant_id: actor.restaurantId,
      actor_user_id: actor.userId,
      actor_member_id: actor.memberId,
      action: 'MENU_ITEM_ARCHIVED',
      entity_type: 'menu_item',
      entity_id: archivedRow.id,
      ip_address: ipAddress ?? null,
    }),
    'archiveMenuItemAudit'
  );

  return mapMenuItem(archivedRow);
}
