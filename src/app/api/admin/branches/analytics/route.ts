import { NextResponse } from 'next/server';
import { requireRestaurantAccess } from '@/lib/auth/session';
import { DomainError } from '@/lib/errors';
import { jsonError } from '@/lib/http/responses';
import { PERMISSIONS } from '@/lib/permissions/rbac';
import { getRestaurantTimeZone } from '@/services/analytics';
import { resolveAnalyticsRange } from '@/services/analytics/logic';
import { getOrganisationAnalytics } from '@/services/organisations';

export async function GET(request: Request) {
  try {
    const actor = await requireRestaurantAccess(['OWNER', 'MANAGER'], PERMISSIONS.ANALYTICS_VIEW);
    const url = new URL(request.url);
    const timeZone = await getRestaurantTimeZone(actor.restaurantId);
    const resolved = resolveAnalyticsRange(
      {
        range: url.searchParams.get('range'),
        from: url.searchParams.get('from'),
        to: url.searchParams.get('to'),
      },
      { timeZone }
    );
    if (!resolved.ok) throw new DomainError(resolved.error, 400);

    const { from, to, preset, label } = resolved.range;
    const result = await getOrganisationAnalytics(actor, { from, to });
    return NextResponse.json({
      range: { from: from.toISOString(), to: to.toISOString(), preset, label, timeZone },
      ...result,
    });
  } catch (err) {
    return jsonError(err);
  }
}
