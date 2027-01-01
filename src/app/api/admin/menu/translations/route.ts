import { NextResponse } from 'next/server';
import { requireRestaurantAccess } from '@/lib/auth/session';
import { requireSupabaseDb, unwrapMaybe } from '@/lib/db';
import { DomainError } from '@/lib/errors';
import { jsonError } from '@/lib/http/responses';
import { PERMISSIONS } from '@/lib/permissions/rbac';
import { menuTranslationUpdateSchema } from '@/lib/validations/schemas';
import {
  buildMenuItemConflictError,
  computeNextUpdatedAt,
} from '@/services/menu/concurrency';

/** Dedicated translation mutation; never changes prices, names or kitchen snapshots. */
export async function PATCH(request: Request) {
  try {
    const actor = await requireRestaurantAccess(['OWNER', 'MANAGER'], PERMISSIONS.MENU_MANAGE);
    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return NextResponse.json({ error: 'Request body must be valid JSON.' }, { status: 400 });
    }
    const body = menuTranslationUpdateSchema.safeParse(rawBody);
    if (!body.success) {
      throw new DomainError(body.error.issues[0]?.message || 'Invalid translations', 400);
    }
    const table = {
      category: 'menu_categories',
      item: 'menu_items',
      customization: 'menu_item_customizations',
    } as const;
    const { id, kind, translations, expectedUpdatedAt } = body.data;
    const db = requireSupabaseDb();

    let query = db
      .from(table[kind])
      .update({
        translations,
        updated_at: computeNextUpdatedAt(expectedUpdatedAt),
      })
      .eq('id', id)
      .eq('restaurant_id', actor.restaurantId);

    if (kind === 'item') {
      query = query.eq('is_archived', false);
    }
    if (kind === 'category') {
      query = query.is('archived_at', null);
    }
    if (expectedUpdatedAt !== undefined) {
      query = query.eq('updated_at', expectedUpdatedAt);
    }

    const row = unwrapMaybe(
      await query.select('id, updated_at').maybeSingle<{ id: string; updated_at: string }>(),
      'updateMenuTranslations'
    );

    if (!row) {
      if (expectedUpdatedAt !== undefined) {
        let lookupQuery = db
          .from(table[kind])
          .select('id, updated_at, translations')
          .eq('id', id)
          .eq('restaurant_id', actor.restaurantId);
        if (kind === 'item') {
          lookupQuery = lookupQuery.eq('is_archived', false);
        }
        if (kind === 'category') {
          lookupQuery = lookupQuery.is('archived_at', null);
        }
        const current = unwrapMaybe(
          await lookupQuery.maybeSingle<{
            id: string;
            updated_at: string;
            translations: Record<string, unknown> | null;
          }>(),
          'findMenuTranslationConflict'
        );
        if (current) {
          throw buildMenuItemConflictError({
            expectedUpdatedAt,
            currentUpdatedAt: current.updated_at,
            currentTranslations: current.translations ?? {},
            message:
              'This menu record was changed by another staff member since you loaded it. Refresh to review the latest translations before saving.',
          });
        }
      }
      throw new DomainError('Menu record not found in this restaurant', 404);
    }

    return NextResponse.json({ ok: true, id: row.id, updatedAt: row.updated_at });
  } catch (error) {
    return jsonError(error);
  }
}
