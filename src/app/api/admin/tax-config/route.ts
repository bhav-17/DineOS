import { NextResponse } from 'next/server';
import { requireRestaurantAccess } from '@/lib/auth/session';
import { requireSupabaseDb, unwrapData, unwrapMaybe, unwrapVoid } from '@/lib/db';
import { DomainError } from '@/lib/errors';
import { getClientIp, jsonError } from '@/lib/http/responses';
import { PERMISSIONS, hasPermission } from '@/lib/permissions/rbac';
import { taxConfigUpdateSchema } from '@/lib/validations/schemas';
import type { TaxConfig } from '@/types/database';

export async function PATCH(request: Request) {
  try {
    const actor = await requireRestaurantAccess(['OWNER', 'MANAGER']);
    if (!hasPermission(actor.role, actor.permissions, PERMISSIONS.PRICING_MANAGE)) {
      throw new DomainError('You do not have permission to manage tax settings.', 403);
    }

    const parsed = taxConfigUpdateSchema.safeParse(await request.json());
    if (!parsed.success) {
      throw new DomainError(parsed.error.issues[0]?.message || 'Invalid tax configuration', 400);
    }

    const db = requireSupabaseDb();
    const current = unwrapMaybe(
      await db
        .from('restaurants')
        .select('tax_config')
        .eq('id', actor.restaurantId)
        .maybeSingle<{ tax_config: TaxConfig }>(),
      'getRestaurantTaxConfig'
    );
    if (!current) {
      throw new DomainError('Restaurant not found.', 404);
    }

    const cgstPercent =
      parsed.data.cgstPercent ?? Math.round((parsed.data.taxRatePercent / 2) * 100) / 100;
    const sgstPercent =
      parsed.data.sgstPercent ?? Math.round((parsed.data.taxRatePercent - cgstPercent) * 100) / 100;

    // Preserve existing service-charge and discount rules while updating tax configuration.
    const nextTaxConfig: TaxConfig = {
      ...current.tax_config,
      taxRatePercent: parsed.data.taxRatePercent,
      cgstPercent,
      sgstPercent,
      pricesIncludeTax: parsed.data.pricesIncludeTax,
      roundingMode: parsed.data.roundingMode,
      gstin: parsed.data.gstin === '' ? null : (parsed.data.gstin ?? current.tax_config.gstin ?? null),
      legalName: parsed.data.legalName ?? current.tax_config.legalName ?? null,
      effectiveFrom: parsed.data.effectiveFrom ?? null,
      effectiveTo: parsed.data.effectiveTo ?? null,
      taxRules: parsed.data.taxRules,
    };

    const updated = unwrapData<{ tax_config: TaxConfig }>(
      await db
        .from('restaurants')
        .update({ tax_config: nextTaxConfig, updated_at: new Date().toISOString() })
        .eq('id', actor.restaurantId)
        .select('tax_config')
        .single<{ tax_config: TaxConfig }>(),
      'updateRestaurantTaxConfig'
    );

    unwrapVoid(
      await db.from('staff_audit_logs').insert({
        restaurant_id: actor.restaurantId,
        actor_user_id: actor.userId,
        actor_member_id: actor.memberId,
        action: 'RESTAURANT_TAX_CONFIG_UPDATED',
        entity_type: 'restaurant',
        entity_id: actor.restaurantId,
        metadata: {
          taxRatePercent: nextTaxConfig.taxRatePercent,
          cgstPercent: nextTaxConfig.cgstPercent,
          sgstPercent: nextTaxConfig.sgstPercent,
          pricesIncludeTax: nextTaxConfig.pricesIncludeTax,
          roundingMode: nextTaxConfig.roundingMode,
          taxRuleCount: nextTaxConfig.taxRules?.length ?? 0,
        },
        ip_address: getClientIp(request),
      }),
      'auditRestaurantTaxConfig'
    );

    return NextResponse.json({ taxConfig: updated.tax_config });
  } catch (err) {
    return jsonError(err);
  }
}
