import 'server-only';
import type { ActiveMembershipContext } from '@/lib/auth/session';
import { requireSupabaseDb, unwrapData, unwrapList, unwrapMaybe } from '@/lib/db';
import { DomainError } from '@/lib/errors';
import {
  createBranchSchema,
  setBranchActiveSchema,
  transferOrganisationOwnershipSchema,
} from '@/lib/validations/schemas';
import { getRestaurantAnalytics } from '@/services/analytics';
import {
  consolidateBranchAnalytics,
  visibleBranchIds,
  type BranchAnalyticsEntry,
  type BranchSummary,
} from '@/services/organisations/logic';
import type { DbOrganisationRow, DbRestaurantRow } from '@/types/database';

const DEFAULT_OPENING_HOURS = {
  mon: '09:00-23:00',
  tue: '09:00-23:00',
  wed: '09:00-23:00',
  thu: '09:00-23:00',
  fri: '09:00-23:00',
  sat: '09:00-23:00',
  sun: '09:00-23:00',
};

interface OrganisationContext {
  organisation: DbOrganisationRow;
  branches: DbRestaurantRow[];
  /** Active memberships the viewer holds inside this organisation. */
  viewerMemberships: Array<{ restaurant_id: string; role: string }>;
  isOrganisationOwner: boolean;
}

/**
 * Resolve the organisation from the actor's active branch. The client never
 * supplies an organisation id, so there is no way to probe another
 * organisation by guessing one. A restaurant that predates organisations and
 * was missed by the backfill is claimed by its active owner on first use.
 */
async function resolveOrganisation(
  actor: ActiveMembershipContext,
  ipAddress?: string | null
): Promise<OrganisationContext> {
  const db = requireSupabaseDb();

  let current = unwrapMaybe(
    await db
      .from('restaurants')
      .select('*')
      .eq('id', actor.restaurantId)
      .maybeSingle<DbRestaurantRow>(),
    'organisationCurrentBranch'
  );
  if (!current) throw new DomainError('Restaurant not found', 404);

  if (!current.organisation_id) {
    if (actor.role !== 'OWNER') {
      throw new DomainError(
        'This restaurant is not part of an organisation yet. Ask its owner to open Branches first.',
        409
      );
    }
    const organisation = unwrapData<DbOrganisationRow>(
      await db.rpc('rpc_ensure_organisation_for_restaurant', {
        p_restaurant_id: actor.restaurantId,
        p_actor_user_id: actor.userId,
        p_ip_address: ipAddress ?? null,
      }),
      'rpc_ensure_organisation_for_restaurant'
    );
    current = { ...current, organisation_id: organisation.id };
  }

  const organisation = unwrapMaybe(
    await db
      .from('organisations')
      .select('*')
      .eq('id', current.organisation_id)
      .maybeSingle<DbOrganisationRow>(),
    'organisationById'
  );
  if (!organisation || !organisation.is_active) {
    throw new DomainError('Organisation not found', 404);
  }

  const branches = unwrapList(
    await db
      .from('restaurants')
      .select('*')
      .eq('organisation_id', organisation.id)
      .order('created_at', { ascending: true })
      .returns<DbRestaurantRow[]>(),
    'organisationBranches'
  );

  const viewerMemberships = unwrapList(
    await db
      .from('restaurant_members')
      .select('restaurant_id, role')
      .eq('user_id', actor.userId)
      .eq('status', 'ACTIVE')
      .in(
        'restaurant_id',
        branches.map((b) => b.id)
      )
      .returns<Array<{ restaurant_id: string; role: string }>>(),
    'organisationViewerMemberships'
  );

  return {
    organisation,
    branches,
    viewerMemberships,
    isOrganisationOwner: organisation.owner_user_id === actor.userId,
  };
}

function toBranchSummary(
  branch: DbRestaurantRow,
  viewerRole: string | null,
  currentRestaurantId: string
): BranchSummary {
  return {
    id: branch.id,
    slug: branch.slug,
    name: branch.name,
    address: branch.address,
    phone: branch.phone,
    email: branch.email,
    currency: branch.currency,
    timezone: branch.timezone,
    openingHours: { ...DEFAULT_OPENING_HOURS, ...(branch.opening_hours ?? {}) },
    isActive: branch.is_active,
    viewerRole,
    canSwitch: branch.is_active && viewerRole !== null,
    isCurrent: branch.id === currentRestaurantId,
  };
}

function visibleBranches(ctx: OrganisationContext, actor: ActiveMembershipContext) {
  const roleByBranch = new Map(ctx.viewerMemberships.map((m) => [m.restaurant_id, m.role]));
  const visible = new Set(
    visibleBranchIds({
      organisationOwnerUserId: ctx.organisation.owner_user_id,
      viewerUserId: actor.userId,
      branchIds: ctx.branches.map((b) => b.id),
      memberBranchIds: ctx.viewerMemberships.map((m) => m.restaurant_id),
    })
  );
  return ctx.branches
    .filter((branch) => visible.has(branch.id))
    .map((branch) =>
      toBranchSummary(branch, roleByBranch.get(branch.id) ?? null, actor.restaurantId)
    );
}

export async function getOrganisationBranches(actor: ActiveMembershipContext) {
  const ctx = await resolveOrganisation(actor);
  return {
    organisation: {
      id: ctx.organisation.id,
      name: ctx.organisation.name,
      slug: ctx.organisation.slug,
      isOwner: ctx.isOrganisationOwner,
    },
    branches: visibleBranches(ctx, actor),
  };
}

function requireOrganisationOwner(ctx: OrganisationContext) {
  if (!ctx.isOrganisationOwner) {
    throw new DomainError('Only the organisation owner can manage branches.', 403);
  }
}

export async function createOrganisationBranch(
  actor: ActiveMembershipContext,
  rawInput: unknown,
  ipAddress?: string | null
) {
  const parsed = createBranchSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new DomainError(parsed.error.issues[0]?.message || 'Invalid branch payload', 400);
  }
  const input = parsed.data;
  const ctx = await resolveOrganisation(actor, ipAddress);
  requireOrganisationOwner(ctx);

  const db = requireSupabaseDb();
  const result = unwrapData<{ branch: DbRestaurantRow }>(
    await db.rpc('rpc_create_organisation_branch', {
      p_organisation_id: ctx.organisation.id,
      p_actor_user_id: actor.userId,
      p_slug: input.slug,
      p_name: input.name,
      p_address: input.address,
      p_phone: input.phone,
      p_email: input.email || '',
      p_currency: input.currency,
      p_timezone: input.timezone,
      p_restaurant_type: input.restaurantType,
      p_opening_hours: { ...DEFAULT_OPENING_HOURS, ...(input.openingHours ?? {}) },
      p_ip_address: ipAddress ?? null,
    }),
    'rpc_create_organisation_branch'
  );

  return { branch: toBranchSummary(result.branch, 'OWNER', actor.restaurantId) };
}

export async function setBranchActive(
  actor: ActiveMembershipContext,
  rawInput: unknown,
  ipAddress?: string | null
) {
  const parsed = setBranchActiveSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new DomainError(parsed.error.issues[0]?.message || 'Invalid branch payload', 400);
  }
  const ctx = await resolveOrganisation(actor, ipAddress);
  requireOrganisationOwner(ctx);

  const db = requireSupabaseDb();
  const branch = unwrapData<DbRestaurantRow>(
    await db.rpc('rpc_set_branch_active', {
      p_organisation_id: ctx.organisation.id,
      p_actor_user_id: actor.userId,
      p_branch_id: parsed.data.branchId,
      p_is_active: parsed.data.isActive,
      p_ip_address: ipAddress ?? null,
    }),
    'rpc_set_branch_active'
  );

  return { branch: toBranchSummary(branch, 'OWNER', actor.restaurantId) };
}

export async function transferOrganisationOwnership(
  actor: ActiveMembershipContext,
  rawInput: unknown,
  ipAddress?: string | null
) {
  const parsed = transferOrganisationOwnershipSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new DomainError(parsed.error.issues[0]?.message || 'Invalid transfer payload', 400);
  }
  const ctx = await resolveOrganisation(actor, ipAddress);
  requireOrganisationOwner(ctx);

  const db = requireSupabaseDb();
  const email = parsed.data.newOwnerEmail.trim().toLowerCase();
  const profiles = unwrapList(
    await db
      .from('profiles')
      .select('id, email')
      .ilike('email', email)
      .returns<Array<{ id: string; email: string | null }>>(),
    'transferNewOwnerProfile'
  );
  const matches = profiles.filter((p) => p.email?.trim().toLowerCase() === email);
  if (matches.length === 0) {
    throw new DomainError(
      'No DineOS account uses that email. They need an account before ownership can move.',
      404
    );
  }
  if (matches.length > 1) {
    throw new DomainError(
      'More than one account uses that email. Ask support to complete this transfer.',
      409
    );
  }

  const organisation = unwrapData<DbOrganisationRow>(
    await db.rpc('rpc_transfer_organisation_ownership', {
      p_organisation_id: ctx.organisation.id,
      p_actor_user_id: actor.userId,
      p_new_owner_user_id: matches[0].id,
      p_ip_address: ipAddress ?? null,
    }),
    'rpc_transfer_organisation_ownership'
  );

  return {
    organisation: {
      id: organisation.id,
      name: organisation.name,
      slug: organisation.slug,
      isOwner: false,
    },
  };
}

/**
 * Consolidated analytics across the branches the viewer is authorised for.
 * Each branch is aggregated with its own restaurant_id scope and timezone,
 * then combined, so no order, payment or inventory row can leak across
 * branches and a staff member only ever contributes their assigned branches.
 */
export async function getOrganisationAnalytics(
  actor: ActiveMembershipContext,
  range: { from: Date; to: Date }
) {
  const ctx = await resolveOrganisation(actor);
  const branches = visibleBranches(ctx, actor);

  const entries: BranchAnalyticsEntry[] = await Promise.all(
    branches.map(async (branch) => {
      const analytics = await getRestaurantAnalytics(branch.id, range);
      return {
        branchId: branch.id,
        branchName: branch.name,
        branchSlug: branch.slug,
        isActive: branch.isActive,
        analytics: {
          verifiedRevenuePaise: analytics.verifiedRevenuePaise,
          totalOrders: analytics.totalOrders,
          validOrdersCount: analytics.validOrdersCount,
          completedOrders: analytics.completedOrders,
          cancelledOrders: analytics.cancelledOrders,
          averageOrderValuePaise: analytics.averageOrderValuePaise,
          pendingOrdersCount: analytics.pendingOrdersCount,
          pendingPaymentsCount: analytics.pendingPaymentsCount,
          pendingPaymentsAmountPaise: analytics.pendingPaymentsAmountPaise,
          lowStockCount: analytics.lowStockCount,
          averageRating: analytics.averageRating,
          feedbackCount: analytics.feedbackCount,
        },
      };
    })
  );

  return {
    organisation: {
      id: ctx.organisation.id,
      name: ctx.organisation.name,
      slug: ctx.organisation.slug,
      isOwner: ctx.isOrganisationOwner,
    },
    consolidated: consolidateBranchAnalytics(entries),
    branches: entries,
  };
}
